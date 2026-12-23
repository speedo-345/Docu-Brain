import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MANUAL_RUBRIC_DIMENSIONS = [
  'accuracy',
  'completeness',
  'grounding',
  'citation_correctness',
  'readability',
];

const CITATION_BRACKET_RE = /\[(S[1-9]\d*(?:\s*,\s*S[1-9]\d*)*)\]/g;
const CITATION_ID_RE = /S[1-9]\d*/g;

export function parseJsonOrJsonl(rawText, label = 'input') {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new Error(`${label} JSON must be an array.`);
    return parsed;
  }
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'))
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        throw new Error(`Invalid JSON on line ${index + 1} of ${label}: ${err.message}`);
      }
    });
}

export function extractCitationIds(texts) {
  const ids = [];
  for (const text of texts) {
    if (typeof text !== 'string' || !text) continue;
    CITATION_BRACKET_RE.lastIndex = 0;
    let groupMatch;
    while ((groupMatch = CITATION_BRACKET_RE.exec(text)) !== null) {
      const inner = groupMatch[1];
      const matches = inner.match(CITATION_ID_RE);
      if (matches) ids.push(...matches);
    }
  }
  return ids;
}

function isPositiveInt(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function mean(values) {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

export function computeLatencyStats(values) {
  const valid = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) {
    return { count: 0, min_ms: null, p50_ms: null, mean_ms: null, p95_ms: null, max_ms: null };
  }
  return {
    count: valid.length,
    min_ms: valid[0],
    p50_ms: percentile(valid, 0.5),
    mean_ms: mean(valid),
    p95_ms: percentile(valid, 0.95),
    max_ms: valid[valid.length - 1],
  };
}

export function evaluateSingleItem(benchmarkItem, resultItem, k = 7) {
  const expectedPages = Array.isArray(benchmarkItem.expected_relevant_pages)
    ? [...new Set(benchmarkItem.expected_relevant_pages.filter(isPositiveInt))]
    : [];
  const expectedSet = new Set(expectedPages);

  // Build ordered unique retrieved pages (preserving first-seen rank).
  const rawSources = Array.isArray(resultItem.retrieved_sources) ? resultItem.retrieved_sources : [];
  const orderedRetrievedPages = [];
  if (Array.isArray(resultItem.retrieved_pages)) {
    for (const page of resultItem.retrieved_pages) {
      if (isPositiveInt(page) && !orderedRetrievedPages.includes(page)) {
        orderedRetrievedPages.push(page);
      }
    }
  } else {
    for (const source of rawSources) {
      const page = source?.pageNumber ?? source?.page;
      if (isPositiveInt(page) && !orderedRetrievedPages.includes(page)) {
        orderedRetrievedPages.push(page);
      }
    }
  }

  const topKPages = orderedRetrievedPages.slice(0, k);
  const hitsInTopK = expectedPages.filter((page) => topKPages.includes(page));
  const recallAtK = expectedPages.length > 0 ? hitsInTopK.length / expectedPages.length : null;

  let mrr = 0;
  let mrrAtK = 0;
  if (expectedSet.size > 0) {
    const fullIndex = orderedRetrievedPages.findIndex((page) => expectedSet.has(page));
    if (fullIndex !== -1) mrr = 1 / (fullIndex + 1);
    const topKIndex = topKPages.findIndex((page) => expectedSet.has(page));
    if (topKIndex !== -1) mrrAtK = 1 / (topKIndex + 1);
  } else {
    mrr = null;
    mrrAtK = null;
  }

  // Citation ID validity — supports both [S1] and grouped [S2, S6] syntax.
  const sourceById = new Map();
  for (const source of rawSources) {
    const id = source?.citationId ?? source?.citation_id;
    const page = source?.pageNumber ?? source?.page;
    if (typeof id === 'string' && /^S[1-9]\d*$/.test(id) && isPositiveInt(page) && !sourceById.has(id)) {
      sourceById.set(id, page);
    }
  }

  const answerTexts = [
    resultItem.answer,
    resultItem.debate?.advocate,
    resultItem.debate?.critic,
    resultItem.debate?.verdict,
  ];
  const citedIds = extractCitationIds(answerTexts);
  const validCitedIds = [];
  const invalidCitedIds = [];
  const citedPages = [];

  for (const id of citedIds) {
    if (sourceById.has(id)) {
      validCitedIds.push(id);
      citedPages.push(sourceById.get(id));
    } else {
      invalidCitedIds.push(id);
    }
  }

  const uniqueValidCitedPages = [...new Set(citedPages)];
  const relevantCitedPages = expectedSet.size > 0
    ? uniqueValidCitedPages.filter((page) => expectedSet.has(page))
    : [];

  const citationValidityRate = citedIds.length > 0 ? validCitedIds.length / citedIds.length : null;
  const citedPagePrecision = expectedSet.size > 0 && uniqueValidCitedPages.length > 0
    ? relevantCitedPages.length / uniqueValidCitedPages.length
    : null;

  // Validate manual scores strictly on 0..2 scale; never invent missing scores.
  const manualScores = {};
  if (resultItem.manual_scores && typeof resultItem.manual_scores === 'object') {
    for (const dim of MANUAL_RUBRIC_DIMENSIONS) {
      const value = resultItem.manual_scores[dim];
      if (value === undefined || value === null) {
        manualScores[dim] = null;
      } else if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2) {
        manualScores[dim] = value;
      } else {
        throw new Error(`Invalid manual score for "${benchmarkItem.id}.${dim}": expected integer 0, 1, or 2.`);
      }
    }
  } else {
    for (const dim of MANUAL_RUBRIC_DIMENSIONS) {
      manualScores[dim] = null;
    }
  }

  const behaviorIssues = [];
  if (benchmarkItem.expect_debate === false && resultItem.used_debate === true) {
    behaviorIssues.push('Unexpected adversarial debate on a factual question.');
  }
  if (benchmarkItem.expected_behavior === 'partial_refusal' && resultItem.partial_refusal_acknowledged === false) {
    behaviorIssues.push('Expected partial refusal was not acknowledged.');
  }

  const latencyMs = typeof resultItem.latency_ms === 'number' && Number.isFinite(resultItem.latency_ms) && resultItem.latency_ms >= 0
    ? resultItem.latency_ms
    : null;

  return {
    id: benchmarkItem.id,
    question: benchmarkItem.question,
    expected_relevant_pages: expectedPages,
    retrieved_pages_top_k: topKPages,
    recall_at_k: recallAtK,
    mrr,
    mrr_at_k: mrrAtK,
    citations: {
      total_markers: citedIds.length,
      valid_markers: validCitedIds.length,
      invalid_markers: invalidCitedIds.length,
      unknown_ids: [...new Set(invalidCitedIds)],
      validity_rate: citationValidityRate,
      cited_pages: uniqueValidCitedPages,
      cited_page_precision: citedPagePrecision,
    },
    latency_ms: latencyMs,
    manual_scores: manualScores,
    behavior_issues: behaviorIssues,
    synthetic: Boolean(resultItem.synthetic),
  };
}

export function scoreResults(benchmarkItems, resultItems, options = {}) {
  const k = options.k ?? 7;
  if (!isPositiveInt(k)) throw new Error(`Cutoff k must be a positive integer (got ${k}).`);

  const benchmarkById = new Map(benchmarkItems.map((item) => [item.id, item]));
  const resultById = new Map();
  const duplicateResultIds = [];
  const unknownResultIds = [];

  for (const item of resultItems) {
    if (!item || typeof item.id !== 'string') {
      throw new Error('Every result entry must include a string "id".');
    }
    if (resultById.has(item.id)) duplicateResultIds.push(item.id);
    resultById.set(item.id, item);
    if (!benchmarkById.has(item.id)) unknownResultIds.push(item.id);
  }

  const perItem = [];
  const missingBenchmarkIds = [];

  for (const bench of benchmarkItems) {
    const result = resultById.get(bench.id);
    if (!result) {
      missingBenchmarkIds.push(bench.id);
      continue;
    }
    perItem.push(evaluateSingleItem(bench, result, k));
  }

  const recallValues = perItem.map((r) => r.recall_at_k).filter((v) => v !== null);
  const mrrValues = perItem.map((r) => r.mrr).filter((v) => v !== null);
  const mrrAtKValues = perItem.map((r) => r.mrr_at_k).filter((v) => v !== null);
  const totalMarkers = perItem.reduce((s, r) => s + r.citations.total_markers, 0);
  const validMarkers = perItem.reduce((s, r) => s + r.citations.valid_markers, 0);
  const invalidMarkers = perItem.reduce((s, r) => s + r.citations.invalid_markers, 0);
  const precisionValues = perItem.map((r) => r.citations.cited_page_precision).filter((v) => v !== null);

  const manualSummary = {};
  for (const dim of MANUAL_RUBRIC_DIMENSIONS) {
    const values = perItem.map((r) => r.manual_scores[dim]).filter((v) => v !== null);
    manualSummary[dim] = {
      mean: mean(values),
      scored_count: values.length,
      unscored_count: perItem.length - values.length,
    };
  }

  const allSynthetic = perItem.length > 0 && perItem.every((item) => item.synthetic);
  const anySynthetic = perItem.some((item) => item.synthetic);

  return {
    cutoff_k: k,
    data_label: allSynthetic ? 'synthetic' : anySynthetic ? 'mixed' : 'unlabeled',
    benchmark_count: benchmarkItems.length,
    evaluated_count: perItem.length,
    missing_benchmark_ids: missingBenchmarkIds,
    unknown_result_ids: unknownResultIds,
    duplicate_result_ids: duplicateResultIds,
    retrieval: {
      mean_recall_at_k: mean(recallValues),
      mean_mrr: mean(mrrValues),
      mean_mrr_at_k: mean(mrrAtKValues),
    },
    citations: {
      total_markers: totalMarkers,
      valid_markers: validMarkers,
      invalid_markers: invalidMarkers,
      micro_validity_rate: totalMarkers > 0 ? validMarkers / totalMarkers : null,
      mean_cited_page_precision: mean(precisionValues),
    },
    latency: computeLatencyStats(perItem.map((r) => r.latency_ms)),
    manual_rubric: manualSummary,
    behavior_issue_count: perItem.reduce((s, r) => s + r.behavior_issues.length, 0),
    items: perItem,
  };
}

function fmtNum(value, digits = 3) {
  return value === null || value === undefined ? 'N/A' : value.toFixed(digits);
}

export function formatReport(report) {
  const lines = [
    `DocuBrain Offline RAG Evaluation (${report.data_label} results)`,
    `============================================================`,
    `Cutoff k: ${report.cutoff_k} | Evaluated: ${report.evaluated_count}/${report.benchmark_count}`,
  ];
  if (report.missing_benchmark_ids.length) {
    lines.push(`Missing benchmark IDs: ${report.missing_benchmark_ids.join(', ')}`);
  }
  if (report.unknown_result_ids.length) {
    lines.push(`Unknown result IDs: ${report.unknown_result_ids.join(', ')}`);
  }
  if (report.duplicate_result_ids.length) {
    lines.push(`Duplicate result IDs: ${report.duplicate_result_ids.join(', ')}`);
  }
  lines.push(
    '',
    'Retrieval',
    `  Mean Recall@${report.cutoff_k}: ${fmtNum(report.retrieval.mean_recall_at_k)}`,
    `  Mean MRR:      ${fmtNum(report.retrieval.mean_mrr)}`,
    `  Mean MRR@${report.cutoff_k}:    ${fmtNum(report.retrieval.mean_mrr_at_k)}`,
    '',
    'Citations (uncited retrieved passages are not counted as errors)',
    `  Markers:       ${report.citations.valid_markers}/${report.citations.total_markers} valid (${report.citations.invalid_markers} invalid)`,
    `  Validity rate: ${fmtNum(report.citations.micro_validity_rate)}`,
    `  Page precision:${report.citations.mean_cited_page_precision === null ? ' N/A' : ` ${fmtNum(report.citations.mean_cited_page_precision)}`}`,
    '',
    'Latency (ms)',
    `  Count: ${report.latency.count} | Min: ${fmtNum(report.latency.min_ms, 0)} | P50: ${fmtNum(report.latency.p50_ms, 0)} | Mean: ${fmtNum(report.latency.mean_ms, 0)} | P95: ${fmtNum(report.latency.p95_ms, 0)} | Max: ${fmtNum(report.latency.max_ms, 0)}`,
    '',
    'Manual Rubric (0-2 scale; missing scores remain N/A)',
  );
  for (const dim of MANUAL_RUBRIC_DIMENSIONS) {
    const entry = report.manual_rubric[dim];
    lines.push(`  ${dim.padEnd(21)} ${fmtNum(entry.mean, 2)} (${entry.scored_count} scored, ${entry.unscored_count} unscored)`);
  }
  lines.push('', `Behavior issues: ${report.behavior_issue_count}`);
  for (const item of report.items) {
    const flags = [];
    if (item.citations.unknown_ids.length) flags.push(`unknown citations: ${item.citations.unknown_ids.join(', ')}`);
    if (item.behavior_issues.length) flags.push(...item.behavior_issues);
    lines.push(
      `  - ${item.id}: Recall@${report.cutoff_k}=${fmtNum(item.recall_at_k)} MRR=${fmtNum(item.mrr)} cites=${item.citations.valid_markers}/${item.citations.total_markers}${flags.length ? ` [${flags.join('; ')}]` : ''}`
    );
  }
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const args = {
    benchmark: path.resolve('evaluation/benchmarks/cryptography_v1.jsonl'),
    results: null,
    k: 7,
    out: null,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--benchmark') args.benchmark = path.resolve(argv[++i]);
    else if (arg === '--results') args.results = path.resolve(argv[++i]);
    else if (arg === '--k') args.k = Number.parseInt(argv[++i], 10);
    else if (arg === '--out') args.out = path.resolve(argv[++i]);
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return args;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.help || !args.results) {
      console.log('Usage: node evaluation/score.mjs --results <results.jsonl> [--benchmark <benchmark.jsonl>] [--k 7] [--out <report.json>] [--json]');
      process.exitCode = args.help ? 0 : 1;
    } else {
      const benchmarkItems = parseJsonOrJsonl(fs.readFileSync(args.benchmark, 'utf8'), args.benchmark);
      const resultItems = parseJsonOrJsonl(fs.readFileSync(args.results, 'utf8'), args.results);
      const report = scoreResults(benchmarkItems, resultItems, { k: args.k });
      if (args.out) {
        fs.mkdirSync(path.dirname(args.out), { recursive: true });
        fs.writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      }
      console.log(args.json ? JSON.stringify(report, null, 2) : formatReport(report));
    }
  } catch (err) {
    console.error(`Evaluation failed: ${err.message}`);
    process.exitCode = 1;
  }
}

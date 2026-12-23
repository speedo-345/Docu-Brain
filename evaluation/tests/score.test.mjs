import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  computeLatencyStats,
  extractCitationIds,
  parseJsonOrJsonl,
  scoreResults,
} from '../score.mjs';

const benchmarkPath = path.resolve('evaluation/benchmarks/cryptography_v1.jsonl');
const passFixturePath = path.resolve('evaluation/fixtures/synthetic_results_pass.jsonl');
const regressionFixturePath = path.resolve('evaluation/fixtures/synthetic_results_regressions.jsonl');

test('cryptography benchmark fixture contains all 8 questions with valid 1-based pages', () => {
  const items = parseJsonOrJsonl(fs.readFileSync(benchmarkPath, 'utf8'), benchmarkPath);
  assert.equal(items.length, 8);
  for (const item of items) {
    assert.ok(item.id.startsWith('crypto-'));
    assert.equal(item.document, 'Cryptography and Network Security_2.pdf');
    assert.equal(item.document_pages, 53);
    assert.ok(item.expected_relevant_pages.length > 0);
    for (const page of item.expected_relevant_pages) {
      assert.ok(Number.isInteger(page) && page >= 1 && page <= 53);
    }
  }
});

test('extractCitationIds supports single and grouped citation markers', () => {
  const ids = extractCitationIds([
    'Single [S1] and grouped [S2, S6] and spaced [S10 , S3]. Ignore [S0] and [notes].',
  ]);
  assert.deepEqual(ids, ['S1', 'S2', 'S6', 'S10', 'S3']);
});

test('scoreResults computes Recall@k, MRR, citation validity, and ignores uncited retrieved passages', () => {
  const benchmark = [
    { id: 'q1', question: 'Q1', expected_relevant_pages: [29, 30], expect_debate: false },
  ];
  const results = [
    {
      id: 'q1',
      synthetic: true,
      answer: 'Supported claim [S2, S4] and duplicate [S2].',
      retrieved_sources: [
        { citationId: 'S1', pageNumber: 10 }, // uncited and irrelevant: not a citation error
        { citationId: 'S2', pageNumber: 30 }, // rank 2 hit
        { citationId: 'S3', pageNumber: 29 }, // rank 3 hit (outside k=2!)
        { citationId: 'S4', pageNumber: 99 }, // cited, valid ID, but not expected page
      ],
      latency_ms: 1000,
    },
  ];

  const report = scoreResults(benchmark, results, { k: 2 });
  assert.equal(report.retrieval.mean_recall_at_k, 0.5);
  assert.equal(report.retrieval.mean_mrr, 0.5);
  assert.equal(report.retrieval.mean_mrr_at_k, 0.5);
  assert.equal(report.citations.total_markers, 3);
  assert.equal(report.citations.valid_markers, 3);
  assert.equal(report.citations.invalid_markers, 0);
  assert.equal(report.citations.micro_validity_rate, 1);
  assert.equal(report.citations.mean_cited_page_precision, 0.5);
  // Missing manual scores remain null, never invented zeroes
  assert.equal(report.manual_rubric.accuracy.mean, null);
  assert.equal(report.manual_rubric.accuracy.scored_count, 0);
  assert.equal(report.manual_rubric.accuracy.unscored_count, 1);
});

test('regression fixture catches unknown citations, missing items, unexpected debate, and partial refusal issues', () => {
  const benchmark = parseJsonOrJsonl(fs.readFileSync(benchmarkPath, 'utf8'));
  const results = parseJsonOrJsonl(fs.readFileSync(regressionFixturePath, 'utf8'));
  const report = scoreResults(benchmark, results, { k: 7 });

  assert.equal(report.data_label, 'synthetic');
  assert.equal(report.evaluated_count, 3);
  assert.equal(report.missing_benchmark_ids.length, 5);
  assert.equal(report.citations.total_markers, 4);
  assert.equal(report.citations.valid_markers, 2);
  assert.equal(report.citations.invalid_markers, 2);
  assert.equal(report.citations.micro_validity_rate, 0.5);
  assert.equal(report.behavior_issue_count, 2);
  // Verify real zero manual score is preserved while unscored items stay excluded
  assert.equal(report.manual_rubric.grounding.mean, 0);
  assert.equal(report.manual_rubric.grounding.scored_count, 1);
  assert.equal(report.manual_rubric.grounding.unscored_count, 2);
});

test('computeLatencyStats computes percentiles and skips missing values', () => {
  const stats = computeLatencyStats([null, 100, 300, 200, undefined, 400]);
  assert.equal(stats.count, 4);
  assert.equal(stats.min_ms, 100);
  assert.equal(stats.p50_ms, 250);
  assert.equal(stats.mean_ms, 250);
  assert.equal(stats.max_ms, 400);
  assert.equal(computeLatencyStats([null, undefined]).mean_ms, null);
});

test('CLI runs cleanly on synthetic passing fixture and outputs JSON', () => {
  const raw = execFileSync(
    process.execPath,
    ['evaluation/score.mjs', '--benchmark', benchmarkPath, '--results', passFixturePath, '--json'],
    { encoding: 'utf8' }
  );
  const report = JSON.parse(raw);
  assert.equal(report.data_label, 'synthetic');
  assert.equal(report.evaluated_count, 8);
  assert.equal(report.missing_benchmark_ids.length, 0);
  assert.equal(report.retrieval.mean_recall_at_k, 1);
  assert.equal(report.citations.micro_validity_rate, 1);
  assert.equal(report.behavior_issue_count, 0);
});

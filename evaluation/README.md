# DocuBrain Offline Evaluation Tooling

This directory provides dependency-light offline evaluation tooling based on [RAG_EVALUATION.md](../RAG_EVALUATION.md) for **Cryptography and Network Security_2.pdf** (53 pages, 1-based viewer page numbering).

> **Important:** This directory contains **no real baseline or post-change scores**. The files under `fixtures/` are strictly synthetic test fixtures (`"synthetic": true`) used to verify the scorer itself.

## Layout

- `benchmarks/cryptography_v1.jsonl` — 8 benchmark questions from `RAG_EVALUATION.md` with expected relevant pages, required answer aspects, expected behavior (`answer`, `follow_up_answer`, `partial_refusal`), and `expect_debate`.
- `score.mjs` — Zero-dependency Node.js offline scorer supporting JSON or JSONL inputs. Calculates:
  - `Recall@k`, `MRR`, and `MRR@k`
  - Citation-ID validity (supports single `[S1]` and grouped `[S2, S6]` markers; retrieved-but-uncited passages are **not** counted as errors)
  - Cited page precision (share of cited source pages falling in `expected_relevant_pages`)
  - Latency summary (`min`, `p50`, `mean`, `p95`, `max`)
  - Manual rubric aggregation (`0–2` scale for `accuracy`, `completeness`, `grounding`, `citation_correctness`, `readability`; missing scores remain `null` / unscored)
  - Behavior flags (unexpected adversarial debate on factual questions, unacknowledged partial refusal)
- `fixtures/synthetic_results_pass.jsonl` — Synthetic fixture exercising happy-path retrieval, grouped citations, and partial refusal.
- `fixtures/synthetic_results_regressions.jsonl` — Synthetic fixture exercising unknown citation IDs, missing items, unexpected debate, partial refusal failure, and partial manual scoring.
- `tests/score.test.mjs` — Regression tests run with `node --test`.

## Commands

Run the scorer tests from the repository root:

```bash
node --test evaluation/tests/score.test.mjs
```

Score a real or synthetic results JSONL file:

```bash
node evaluation/score.mjs --results evaluation/fixtures/synthetic_results_pass.jsonl --k 7
```

Write a structured JSON report:

```bash
node evaluation/score.mjs \
  --benchmark evaluation/benchmarks/cryptography_v1.jsonl \
  --results path/to/real_run_results.jsonl \
  --k 7 \
  --out path/to/report.json
```

## Expected Result JSONL Schema

Each line in `--results` should be a JSON object with:

```json
{
  "id": "crypto-01",
  "answer": "Answer text with [S1] or [S1, S2] citations.",
  "retrieved_sources": [{ "citationId": "S1", "pageNumber": 29 }],
  "latency_ms": 1450,
  "used_debate": false,
  "partial_refusal_acknowledged": true,
  "manual_scores": {
    "accuracy": 2,
    "completeness": 2,
    "grounding": 2,
    "citation_correctness": 2,
    "readability": 2
  }
}
```

Optional fields: `retrieved_pages` (explicit ordered page array overriding `retrieved_sources`), `debate` (`{ advocate, critic, verdict }`), `latency_ms`, `used_debate`, `partial_refusal_acknowledged`, `manual_scores`, and `synthetic`.

## Limitations

- **Offline only:** Does not call Gemini, Pinecone, MongoDB, or any DocuBrain server.
- **No automated semantic grading:** The script checks retrieval overlap, citation-ID validity, latency, and structural behavior flags. Semantic accuracy, completeness, groundedness, citation correctness, and readability still require manual `0–2` scoring per `RAG_EVALUATION.md`.
- **Single-document benchmark:** All 8 benchmark questions assume the viewer's 1-based page numbers for `Cryptography and Network Security_2.pdf`.
- **Citation-ID validity ≠ factual support:** A valid `[S1]` chip confirms the marker matches a retrieved source ID with a valid page number, not that the cited excerpt semantically entails the claim.
- **Grouped citations:** `score.mjs` parses both `[S1]` and `[S2, S6]`; live client/backend support for grouped citations requires Codex's integration and deployment verification.
- **Do not claim gains prematurely:** Record real before/after results separately under identical questions, model, and cutoff `k`.

## Minimal live comparison (Docker, PowerShell)

Run from the project root. Use your existing local Docker images; rebuild only
the changed Node/Next containers. The AI source bind mount avoids reinstalling
large Python dependencies.

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --no-deps --no-build --force-recreate ai-engine
docker compose up -d --no-deps --build server client
docker compose ps
```

Wait for healthy containers, then upload a fresh copy of the cryptography PDF.
Use the new filename from its viewer URL query parameter `file` and your owner
ID shown in the AI-engine status log (not the document ID). Do not use the old
filename unless it has been re-indexed. Never paste provider keys.

```powershell
$file = 'NEW_FILE_UUID.pdf'
$owner = 'YOUR_USER_ID'
$ids = 'crypto-01,crypto-05,crypto-06,crypto-08'
New-Item -ItemType Directory -Force .temp/evaluation | Out-Null
docker compose cp evaluation/run_live.py ai-engine:/tmp/run_live.py
docker compose cp evaluation/benchmarks/cryptography_v1.jsonl ai-engine:/tmp/cryptography.jsonl
docker compose exec -T ai-engine python /tmp/run_live.py --benchmark /tmp/cryptography.jsonl --filename $file --user-id $owner --mode hybrid --ids $ids | Set-Content -Encoding utf8NoBOM .temp/evaluation/hybrid.jsonl
```

For a fair dense-only retrieval baseline (same generation model, citation
audit and questions) recreate **only** the AI container with both flags off.
The lexical index and uploads remain in named volumes. Copy the scripts into
the new container again and wait for it to be healthy before collection.

```powershell
$env:RAG_HYBRID_ENABLED = 'false'
$env:RAG_DECOMPOSITION_ENABLED = 'false'
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --no-deps --no-build --force-recreate ai-engine
docker compose ps
# Wait until the AI container is healthy.
docker compose cp evaluation/run_live.py ai-engine:/tmp/run_live.py
docker compose cp evaluation/benchmarks/cryptography_v1.jsonl ai-engine:/tmp/cryptography.jsonl
docker compose exec -T ai-engine python /tmp/run_live.py --benchmark /tmp/cryptography.jsonl --filename $file --user-id $owner --mode baseline --ids $ids | Set-Content -Encoding utf8NoBOM .temp/evaluation/baseline.jsonl
# Always restore the upgraded retrieval system after the comparison.
$env:RAG_HYBRID_ENABLED = 'true'
$env:RAG_DECOMPOSITION_ENABLED = 'true'
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --no-deps --no-build --force-recreate ai-engine
```

Use a matching four-question fixture for the limited smoke comparison; the
full scorer otherwise reports the other four as missing (not a failure).
For a full benchmark, omit `--ids` on both runs and score against the original
fixture. Inspect any `completed: false` row as a failure, not a quality score.
Add manual rubric scores and the partial-refusal acknowledgement only after
reading the actual answers/PDF. Keep private results in the ignored `.temp/`
directory; do not commit raw user conversations. The runner calls the internal
AI engine, so it does not substitute for browser, auth, room or debate QA.

Score the smoke runs with the same four-question subset:

```powershell
Get-Content evaluation/benchmarks/cryptography_v1.jsonl | Where-Object { $ids.Split(',') -contains (ConvertFrom-Json $_).id } | Set-Content -Encoding utf8NoBOM .temp/evaluation/smoke-benchmark.jsonl
node evaluation/score.mjs --benchmark .temp/evaluation/smoke-benchmark.jsonl --results .temp/evaluation/hybrid.jsonl --k 7 --out .temp/evaluation/hybrid-report.json
node evaluation/score.mjs --benchmark .temp/evaluation/smoke-benchmark.jsonl --results .temp/evaluation/baseline.jsonl --k 7 --out .temp/evaluation/baseline-report.json
```

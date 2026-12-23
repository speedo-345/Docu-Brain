# DocuBrain

DocuBrain lets signed-in users upload a text-based PDF, read it in the browser, and ask questions with streamed answers. The viewer displays source pages, and the app saves completed answers and their sources in the document's chat history.

Next.js provides the UI, Express handles authentication and document access, and FastAPI extracts PDF text with PyMuPDF. MiniLM embeds smaller chunks that carry parent context for retrieval in Pinecone. Gemini generates answers. MongoDB stores accounts, document records, and chat history. Standalone chat searches the open PDF and reports when it lacks enough evidence.

## Run the demo locally

1. Start Docker with Compose v2. Provision a MongoDB database, a Pinecone API key with access to a 384-dimensional cosine index, and a Gemini API key. The AI service can create the Pinecone index when the key has permission.
2. Copy `.env.example` to `.env`. Set `MONGO_URI`, `PINECONE_API_KEY`, `GEMINI_API_KEY`, and a strong random `JWT_SECRET`. Set `GEMINI_MODEL` to a supported model available to your key if needed. Keep `.env` private.
3. Run `docker compose up --build -d`. Check `docker compose ps` and `docker compose logs --tail=100 server ai-engine` if startup stalls. The AI engine downloads its embedding model on a fresh start.
4. Open `http://localhost`, register, and upload a text-based PDF of at most 10 MB. After indexing, ask a question whose answer appears in the PDF, select a source page, and reload the viewer to check the saved answer.

If Windows reserves ports 80 or 443, use `HTTP_PORT=8080` and `HTTPS_PORT=8443` in `.env` (or set `$env:HTTP_PORT='8080'; $env:HTTPS_PORT='8443'` in PowerShell before running Compose). Open `http://localhost:8080` instead. Leave the original ports for a standard public HTTPS deployment.

To test changes to Python prompts or retrieval locally without reinstalling dependencies, after building the AI image once run `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --no-deps --no-build --force-recreate ai-engine`. This mounts only the AI application source read-only. Restart that service after further source edits. Use the base Compose file and a fully rebuilt image for deployment or dependency changes.

Run OCR on image-only scans before uploading them. DocuBrain extracts existing text layers, including OCR text added by another tool. It skips image-only pages in mixed PDFs and reports an indexing error if there is no selectable text anywhere in the file. Use sample documents for the demo. Uploaded PDFs stay on the host's upload volume, while extracted text is stored in Pinecone and retrieved context and questions are sent to Gemini.

The single AI worker indexes one PDF at a time, with up to three additional PDFs waiting. Each PDF is limited to 10 MB, 500 pages, one million extracted characters, and 4,000 chunks. If the queue is full, retry once another PDF finishes. If a PDF exceeds the processing limits, split it into smaller PDFs before uploading.

## Document rooms

Use **Rooms → Create room** and upload related PDFs together. Open a PDF from the room to ask questions. DocuBrain gives the open PDF priority, checks relevant excerpts from other indexed PDFs in that room, and uses recent saved replies from those conversations as leads to verify against the excerpts. Citations identify the source PDF and page. Existing PDFs stay in the library and keep their single-document chat behavior.

## Retrieval architecture

PyMuPDF extracts text and physical PDF page numbers. MiniLM embeds small child chunks in batches; Pinecone retrieves them with their larger parent text. A persistent SQLite FTS5 BM25 index independently retrieves keywords for newly indexed PDFs. Searches are restricted to the authenticated owner's open PDF and permitted room peers. Document-aware typo recovery, title-page evidence, bounded multi-query decomposition and reciprocal rank fusion improve evidence coverage. Gemini checks evidence before streaming the answer, and a separate citation assessment checks the relationship between claims and cited passages. This assessment is not proof.

If initial evidence is insufficient, the engine tries a wider retrieval once; it does not repeatedly call the provider when the passages are unchanged. General concepts may receive a clearly labelled general explanation that is not verified against the PDF; unavailable document-specific facts are not guessed. Existing PDFs with no lexical index must be re-indexed to use keyword retrieval. RAPTOR summary trees and cross-encoder reranking are not used.

### Optional Neo4j relationship search

Provide `NEO4J_URI`, `NEO4J_USERNAME`, and `NEO4J_PASSWORD` in `.env` for a reachable Neo4j instance. Compose passes these credentials to the AI service. Use a database dedicated to DocuBrain. Neo4j can index entity lookups with `CREATE INDEX docubrain_entity_user IF NOT EXISTS FOR (e:DocuBrainEntity) ON (e.user_id)`.

New room PDFs are indexed in Pinecone first. A background Gemini call extracts relationships from up to ten distinct passages and stores the excerpts and page numbers in Neo4j. Upload existing room PDFs again if you want them indexed there. Room chat searches up to two relationships from an entity named in the question, with every relationship restricted to the user's indexed PDFs in that room. It can add up to two cited excerpts alongside the Pinecone matches. The graph lookup runs in parallel with Pinecone with a one-second timeout. Room chat falls back to Pinecone if Neo4j has no matching passages, times out, or is unreachable. Document deletion cleans up both stores when Neo4j is configured. Keep Neo4j configured while deleting PDFs that have been indexed there.

## Share a PDF and chat

Open a PDF and choose **Share → Create new link**. Copy the link to give someone read-only access to that PDF, its conversation, and the date and time of each message. The link shows the current saved history when opened. It expires after seven days and can be revoked or replaced from the Share dialog. The deployment's reviewer IP allowlist also applies to shared links.

## Deploy for reviewers

On a single Docker host, point a DNS name at the host and allow inbound TCP 80 and 443. Set `SITE_ADDRESS` to the DNS name, `BIND_ADDRESS=0.0.0.0`, and `REVIEWER_NETWORKS` to the invited reviewers' source IPs or CIDRs separated by spaces. Run `docker compose up --build -d`. Caddy serves HTTPS and routes API requests on the same origin, including chat streams. Verify access from an invited and an uninvited source IP. Use a direct connection to Caddy so it sees the reviewers' IPs. Only the gateway publishes ports.

Preserve the Compose `uploads`, `lexical-index`, `caddy-data`, and `caddy-config` volumes when redeploying. Back up uploads, the lexical index and MongoDB together. For an existing installation, copy its saved PDFs into the uploads volume with their existing filenames before switching over. Run one Express instance and one FastAPI worker for this Compose deployment. After an interrupted indexing request, reopen the PDF. If the AI engine retained the job, its status is recovered automatically. If the engine lost the job, select Retry to rebuild the vectors from the original PDF. Indexing reports completion after verifying the expected vectors and saving the lexical index.

For a public demo, set `PUBLIC_DEMO_MODE=true` **before exposing the gateway**. The configurable MongoDB-backed budgets in `.env.example` bound daily global and per-account chat/upload attempts, registration attempts, and lifetime upload/registration attempts. Daily quotas reset at midnight UTC; lifetime counters remain until the operator deliberately changes the demo budget. Requests may consume quota even if they fail, are invalid, or replay a saved answer. These limits are conservative demo safeguards, not exact provider-token or billing meters. Keep providers on their free plans and verify their separate quotas. Do not expose the AI engine or Express ports directly.

## Regression tests

With Node.js 24 and npm installed, run `npm ci --prefix server` and `npm test --prefix server` for HTTP ownership, streaming, restart recovery, and deletion tests. Run `npm ci --prefix client`, `npm run lint --prefix client`, and `npm run build --prefix client` to check the UI. Run `node --test client/test/*.test.cjs` from the repository root. From `ai-engine` with Python 3.12 and its requirements installed, run `python -m unittest discover -s tests` for PDF extraction, Gemini streaming, and document-scoped retrieval and cleanup.

The AI Docker image uses `requirements.lock.txt` to constrain the resolved packages for Python 3.12 on Linux x86-64. When updating Python dependencies, regenerate those constraints from `requirements.txt` for the deployment platform and audit the resulting versions before rebuilding. Local installations on other platforms can resolve `requirements.txt` for their own environment.

The Express API returns an `X-Request-ID` for each request and writes structured request logs, including duration, status, and whether the connection completed or was aborted. Use that ID to correlate API errors in `docker compose logs server`. Request bodies, query parameters, credentials, and raw upstream error messages are excluded from these structured logs. The ID currently traces requests within Express, not across every external provider.

For a release smoke test, complete the local demo flow using real service credentials. Sign in as a second test account and verify it cannot access the first account's PDF, processing status, retry endpoint, or chat history.

## Free public cloud demo

See [Render + Vercel deployment](deploy/README.md) for the separate cloud profile, data isolation, free-tier limits and release smoke test.

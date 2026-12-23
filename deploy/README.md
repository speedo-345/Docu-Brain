# Free cloud demo (Render + Vercel)

The cloud image is separate from Docker Compose. It runs Express and FastAPI
in one Render Free Docker web service (only Express is public). Vercel hosts
the Next.js client and proxies /api to Render. PDFs, lexical data, application
records and quotas persist in MongoDB Atlas; Pinecone holds the dense vectors.
Gemini provides both embeddings and generation. No local PyTorch model is installed.

## Before deploying

- Use a separate Atlas database (e.g. docubrain_cloud), not your local data.
- Create a separate Pinecone serverless cosine index, 768 dimensions, named
  docubrain-cloud (AWS us-east-1). Never reuse a local 384-dimensional index.
  If your Pinecone free account has no index capacity, use another eligible
  free project or stop; do not delete an existing index.
- Obtain free-tier Gemini credentials, verify access to gemini-embedding-001
  and your generation model, and do not enable billing for the demo.
- Do not upload private or confidential documents to this free demo.
- Use only a free Render web service and Vercel Hobby (noncommercial use).
  Free quotas/availability and provider eligibility can change.

## 1. Render

New > Web Service > connect the GitHub repository > Docker runtime.
Use the repository root, Dockerfile path ./Dockerfile.render, Free plan.
Set health check path /ready. Leave the Docker command at the default.

Set environment variables in the Render dashboard (not in Git):

| Variable | Value |
|---|---|
| MONGO_URI | Atlas URI with /docubrain_cloud database and a scoped database user |
| JWT_SECRET | Fresh cryptographically random secret, at least 32 bytes |
| PINECONE_API_KEY | Free project secret |
| PINECONE_INDEX_NAME | docubrain-cloud |
| GEMINI_API_KEY | Free project secret |
| GEMINI_MODEL | gemini-3.5-flash-lite (or a verified available generation model) |
| EMBEDDING_MODEL | gemini-embedding-001 |
| PUBLIC_DEMO_MODE | true |

FILE_STORAGE=mongo, LEXICAL_STORAGE=mongo, EMBEDDING_PROVIDER=gemini,
PYTHON_URI=http://127.0.0.1:8000 and PORT are handled by the image.
Optional Neo4j is disabled unless configured.
In Atlas Network Access, allow the outbound IP ranges listed for the Render
service, not the public inbound URL. Use a database user restricted to the
cloud database. The service should return HTTP 200 from its /ready URL.

## 2. Vercel

Import the same GitHub repository, select Next.js, Root Directory client,
and leave the build/install commands at their defaults.
Set these environment variables before deployment:

- API_BACKEND_URL=https://YOUR-RENDER-SERVICE.onrender.com
- NEXT_PUBLIC_CLOUD_DEMO=true

Deploy and open the Vercel URL. The browser uses same-origin /api routes.

## 3. Release smoke test

1. Wait for Render /ready to return 200. Free instances can take a minute to wake.
2. Register a new account; attempt the same username again with a different
   email. Expect HTTP 409 and a clear error. Sign in with the original account.
3. Upload a small public, text-selectable PDF, wait for Ready, ask one question
   and check the answer and source page. Ask a mixed or out-of-document question.
4. Test a second document in a room and a debate/compare question if the daily
   allowance permits. Test a read-only share and its revocation.
5. Redeploy or let Render sleep, then confirm the same account can open its
   PDF, old chat, and obtain a fresh answer. Test that a different account
   cannot open the document. Verify deletion of a test document.
6. Inspect Render memory usage, provider quotas and logs. Stop if memory limits,
   API quotas or billing requirements make the free profile infeasible.

## Limits

Cloud PDFs (including converted files): 4 MiB, 200 pages, 250,000 extracted
characters and 1,000 child chunks. Text-only ingestion; no OCR. A free Render
instance sleeps after inactivity, so cold starts and interrupted requests are
possible. The Vercel external rewrite is subject to proxy limits. Refresh/retry
after the backend wakes. No uptime or answer-quality guarantee.

Persistent demo quotas default to 4 chat attempts per account and 12 globally
per UTC day; 2 upload attempts per account and 4 globally per day; 8 registration
attempts globally per day. Lifetime upload and registration attempt caps are
30 and 100. A chat can involve multiple model calls; app limits cannot
guarantee provider quotas or costs. Keep billing disabled. Do not raise caps
without measuring usage and monitoring available provider quota. The cloud
embedding model and Mongo lexical implementation must be evaluated with the
live benchmark before claiming parity with the local RAG.

Cloud migration is intentionally not automatic: create fresh accounts and
re-upload sample PDFs; existing local sessions/vectors are not compatible.

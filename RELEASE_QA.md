# DocuBrain Frontend Release QA Report

**Date:** 2026-12-23
**Scope:** Frontend-only final release-quality pass (`client/app/`, `client/components/`, `RELEASE_QA.md`).
**Boundaries respected:** No edits to `server/`, `ai-engine/`, `client/services/`, `client/lib/`, Docker configuration, or Caddy configuration. No credentials accessed or exposed. No Git reset, revert, commit, or push.

---

## 1. Tests Executed & Actual Results

### Automated Checks (Mocked / Local)

| Check | Command | Result | Notes |
|---|---|---|---|
| **Client regression tests (baseline)** | `cd client; node --test test/*.test.cjs` | **Pass (24/24)** | Unit/mock tests covering charts, chat history merge/retry, status polling (incl. 404 stop), PDF render window & canvas bounds, search stream abort/401, debate deltas, session auth, and upload error mapping. |
| **Client regression tests (post-edit)** | `cd client; node --test test/*.test.cjs` | **Pass (24/24)** | Re-verified after all UI/theme/a11y edits. |
| **Client ESLint (baseline)** | `cd client; npm.cmd run lint` | **Pass (0 errors, 0 warnings)** | Next.js 16 flat config (`eslint-config-next`). |
| **Client ESLint (post-edit)** | `cd client; npm.cmd run lint` | **Pass (0 errors, 0 warnings)** | Zero regressions after UI/theme/a11y edits. |
| **Client production build** | `cd client; npm.cmd run build` | **Pass** | Next.js 16.4.6 (Turbopack) compiled and generated all 9 routes (`/`, `/_not-found`, `/register`, `/rooms`, `/shared`, `/upload`, `/viewer`). |
| **Client TypeScript type check** | `cd client; npx.cmd tsc --noEmit` | **Pass (0 errors)** | Zero TypeScript errors across the entire client. |
| **Dev server HTTP smoke check (mocked API)** | `Invoke-WebRequest` against `next dev` + synthetic mock API (`127.0.0.1:5000`) | **Pass** | `/`, `/register`, `/upload`, `/viewer`, `/rooms`, `/shared` all returned HTTP `200`; `/api/login` proxied through `next.config.mjs` and returned `200`. Zero Next.js compile/runtime errors in dev server logs. |

### Interactive Browser Walkthrough (Blocked)

| Journey | Status | Details |
|---|---|---|
| Login, registration, upload, indexing status, PDF rendering/scrolling/citation jumps, streaming chat, debate tabs, rooms, read-only share links, responsive mobile (`390x844`), runtime console inspection | **Blocked — Not Executed** | Chrome DevTools MCP could not connect because Chrome remote debugging was not active (`ENOENT: C:\Users\mukhe\AppData\Local\Google\Chrome\User Data\DevToolsActivePort`). A synthetic mock API (`mock-api.mjs`) and `next dev` were started and smoke-tested over HTTP, then cleanly shut down. |

### Live Integration Tests (Not Run)

- Docker Compose stack, live MongoDB, Pinecone, Gemini, optional Neo4j, Caddy HTTPS + reviewer IP allowlist, container-restart persistence, and live cross-account isolation were **not executed** in this frontend-only session (Codex owns backend/deployment).

---

## 2. Bugs Found & Fixed (Frontend)

1. **Inaccurate upload format copy & file filter** (`client/app/upload/page.tsx`, `client/app/viewer/page.tsx`)
   - **Bug:** Both `/upload` and `/viewer` allowed `accept=".pdf,.docx,.txt"` and `/upload` advertised *"PDF, DOCX, TXT"* and *"Multi-Format Support — PDF, Word, Text, and image documents"*, even though the app accepts only text-based PDFs up to 10 MB / 500 pages and rejects non-PDF files server-side.
   - **Fix:** Updated both file inputs to `accept=".pdf,application/pdf"` and aligned `/upload` helper text and info cards with documented PDF limits.

2. **Upload toast displayed UUID filename & dropped original name on link** (`client/app/viewer/page.tsx`)
   - **Bug:** Background upload overwrote `uploadState.filename` with the server UUID filename and omitted `name` from the `"Open Document"` link.
   - **Fix:** Added `displayName` to `uploadState` so the toast title and `"Open Document"` link preserve the original filename.

3. **Broken `/viewer` empty state when no `docId` is present** (`client/app/viewer/page.tsx`)
   - **Bug:** Visiting `/viewer` without `docId` (e.g., after deleting the active document or clicking *"Open library"* from `/rooms`) still mounted `<ChatSidebar docId={docId as string} />` with `null`.
   - **Fix:** Added a clean empty state (*"Select a document"*) with **Upload PDF** and **Rooms** actions when `!docId`.

4. **Misleading library storage footer** (`client/components/InfoPanel.tsx`)
   - **Bug:** Footer displayed `DocuBrain Storage: {documents.length} / 50 MB`, conflating document count with megabytes.
   - **Fix:** Replaced with `{documents.length} document(s) saved`.

5. **Collapsed sidebar button overlapped PDF viewer header** (`client/app/viewer/page.tsx`)
   - **Bug:** The `fixed top-4 left-4` reopen-sidebar button overlapped the PDF viewer title/icon when collapsed.
   - **Fix:** Repositioned to `fixed bottom-5 left-4` with a rounded dark pill button and `aria-label="Open chat sidebar"`.

6. **Accessibility & semantic gaps**
   - Added `aria-label` on icon-only controls: password visibility toggles (`page.tsx`, `register/page.tsx`), remove file button (`upload/page.tsx`), dismiss status banner & reopen sidebar (`viewer/page.tsx`), download & close viewer buttons (`DocumentViewer.tsx`), collapse/expand sidebar, textarea, voice input/stop, and send button (`ChatSidebar.tsx`), and per-document delete button (`InfoPanel.tsx`).
   - Added `role="alert"` on login, register, and PDF viewer error states, and `role="status"` on loading/typing indicators (`ChatSidebar.tsx`, `DocumentViewer.tsx`, `InfoPanel.tsx`, `DebatePanel.tsx`).
   - Converted `DebatePanel.tsx` tabs to semantic `role="tablist"`, `role="tab"`, `aria-selected`, and `role="tabpanel"`.
   - Made `InfoPanel.tsx` library rows keyboard-accessible (`role="button"`, `tabIndex={0}`, `Enter`/`Space`) and made delete buttons visible on keyboard focus (`focus-visible:opacity-100`).
   - Added `aria-expanded` on the collapsible Library section toggle.

7. **Centered PDF error state & balanced upload header**
   - Centered the PDF viewer error container (`m-auto p-6`) in `DocumentViewer.tsx` instead of flushing left under `items-start`.
   - Removed the redundant empty `<div className="w-20" />` spacer in `upload/page.tsx`.

8. **ChatGPT-inspired neutral dark charcoal interface & color palette**
   - Updated `client/app/globals.css`, `client/app/layout.tsx`, `page.tsx`, `register/page.tsx`, `upload/page.tsx`, `viewer/page.tsx`, `ChatSidebar.tsx`, `DebatePanel.tsx`, `ChatChart.tsx`, `DocumentViewer.tsx`, and `InfoPanel.tsx` to use a flat neutral dark charcoal palette (`#212121` main canvas, `#171717` sidebars/chrome, `#2f2f2f` composer/bubbles/cards, `#ececec` primary text, `#b4b4b4` secondary text, `#10a37f` subtle accent).
   - Replaced cramped glassmorphic chat bubbles with right-aligned `#2f2f2f` user pills, unboxed full-width assistant prose, and a rounded-3xl pill composer with embedded circular send button.

---

## 3. Remaining Issues & Hand-off Items

| Severity | Area | Issue / Reproduction Steps | Owner |
|---|---|---|---|
| **Medium** | Browser QA | **Interactive Chrome DevTools walkthrough not run.** Enable remote debugging via `chrome://inspect/#remote-debugging` in Chrome so `DevToolsActivePort` is written, then manually verify all journeys (especially PDF canvas rendering, scroll anchoring on 50+ page PDFs, debate streaming, mobile drawer behavior, and contrast). | QA / Reviewer |
| **Medium** | `DocumentViewer.tsx` | **No PDF zoom controls (+/- / fit-width).** High-DPI canvas sizing is bounded cleanly in `pdfViewport.ts` (unit-tested), and browser zoom works, but explicit in-app zoom controls do not exist yet (omitted per *"do not introduce new features"* scope). | Product / Follow-up |
| **Low** | `client/app/page.tsx` & `register/page.tsx` | **Non-functional "Remember me" checkbox** on `/` has no state or auth-session effect. Report to Codex if session lifetime control is intended, or remove in a later cleanup. | Codex / Product |
| **Low** | `client/app/page.tsx` | **Unused `"or"` divider** left below the login form after Demo Mode was commented out (minor visual clutter). | Follow-up |
| **Low** | `client/app/rooms/page.tsx` | **Minor styling consistency check.** Rooms page inherits the new `#212121` / `#2a2a2a` tokens automatically, but was not visually inspected in Chrome during this session. | QA |
| **Low** | `client/package.json` | **Node warning during tests:** `MODULE_TYPELESS_PACKAGE_JSON` emitted when `node --test` parses `client/lib/sessionAuth.ts` (harmless; all 24 tests pass). | Codex (since `client/lib/` & package config are out of scope) |
| **Info** | `client/components/InfoPanel.tsx` | Uses native `confirm()` for delete confirmation. Works functionally, though a styled dialog could be considered post-release. | Post-release |
| **Info** | Live deployment | Docker Compose, HTTPS/Caddy `403` reviewer allowlist, live MongoDB/Pinecone/Gemini, optional Neo4j, restart persistence, and live cross-account isolation must be verified on the deployment host. | Codex / Release owner |

---

## 4. Files Modified / Created (This Pass)

- **Created:** [RELEASE_QA.md](file:///d:/projects/Docu-Brain/RELEASE_QA.md)
- **Modified:**
  - [client/app/globals.css](file:///d:/projects/Docu-Brain/client/app/globals.css)
  - [client/app/layout.tsx](file:///d:/projects/Docu-Brain/client/app/layout.tsx)
  - [client/app/page.tsx](file:///d:/projects/Docu-Brain/client/app/page.tsx)
  - [client/app/register/page.tsx](file:///d:/projects/Docu-Brain/client/app/register/page.tsx)
  - [client/app/upload/page.tsx](file:///d:/projects/Docu-Brain/client/app/upload/page.tsx)
  - [client/app/viewer/page.tsx](file:///d:/projects/Docu-Brain/client/app/viewer/page.tsx)
  - [client/components/ChatSidebar.tsx](file:///d:/projects/Docu-Brain/client/components/ChatSidebar.tsx)
  - [client/components/DebatePanel.tsx](file:///d:/projects/Docu-Brain/client/components/DebatePanel.tsx)
  - [client/components/ChatChart.tsx](file:///d:/projects/Docu-Brain/client/components/ChatChart.tsx)
  - [client/components/DocumentViewer.tsx](file:///d:/projects/Docu-Brain/client/components/DocumentViewer.tsx)
  - [client/components/InfoPanel.tsx](file:///d:/projects/Docu-Brain/client/components/InfoPanel.tsx)

---

## 5. Concise Release & Demo Checklist

- [ ] On the Docker host with `.env` configured, run `docker compose up --build -d` and confirm all services are healthy.
- [ ] Verify HTTPS via Caddy: invited IP succeeds on UI and `/api/*`; uninvited IP gets `403` on both.
- [ ] Register / sign in as Account A; upload a text-based PDF (≤ 10 MB, ≤ 500 pages); wait for indexing status to reach `ready`.
- [ ] Ask a grounded question, verify streaming completes, click a cited page link to jump inside the PDF, and reload to confirm answer + citations persist.
- [ ] Ask an evaluative question to confirm Advocate / Critic / Verdict tabs stream and persist after reload without a stuck *"Analyzing…"* status.
- [ ] Ask a chart question (if demoing charts) and confirm missing values are omitted while real `0` values render as `0`.
- [ ] Create a Document Room, upload 2 related PDFs, and verify cross-document citations open the referenced PDF at the cited page.
- [ ] Generate a read-only Share link, open it in a private window, verify PDF/chat display read-only, then revoke and confirm `404`.
- [ ] Confirm in a live browser that the new dark charcoal layout renders cleanly on desktop (`1440×900`) and mobile (`390×844`) with zero console errors.
- [ ] Sign in as Account B and verify Account A's PDFs, status, retry, share management, and chat history are inaccessible.
- [ ] Restart containers and verify uploaded PDFs and saved chats survive.

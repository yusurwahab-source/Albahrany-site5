# ALBAHRANY AI HQ (`_hq/`): guide for any session

The company brain of Al Bahrany Group: a separate Cloudflare Worker (`albahrany-hq`) with its own D1 and R2. It lives in the website repository at the owner's request but shares no code or data with the website Worker, and nothing here is published.

Start of every session: read `docs/COORDINATION.md`, `docs/PROJECT_STATUS.md`, `docs/MASTER_EXECUTION_PLAN.md`, `docs/WORKSTREAMS.md`, then check the real code and run the tests. Continue the first unfinished executable task of your stream. Do not re-plan and do not ask the owner to explain the project again.

- Plain JavaScript modules, no framework. Tests: `cd _hq && npm test` (Node 22; built-in SQLite stands in for D1).
- `src/lib/*` holds every rule; `src/index.js` only routes. Every read and write goes through `requirePermission`; every change writes an event (append-only). Memory is corrected by superseding.
- Models are called only through `runModel` (data policy, budgets, cost log). Providers and models are rows, not code.
- Philosophy (D-024): powerful intelligence behind a simple experience; conversation is the main control; no feature without real value. The 3D virtual office with digital employees is a required deliverable (D-035).
- Schema changes are new files in `migrations/` in your stream's number range.
- Staging and production are separate resources (`wrangler.jsonc`). Production deploys need the owner's approval.
- No company documents, prices, client names or secrets in the repository or its tests.

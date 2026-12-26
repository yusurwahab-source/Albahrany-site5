# Stream D: Execution (T-019; skills: see skills.md)

Maturity: **Tested** with the mock runtime (unit tests, and one run on Cloudflare's local D1/R2). Not integrated, not deployed. The Claude Managed Agents runtime is **Implemented** and tested against a fake API only; **no real call has ever been made**.

## Interface (`src/lib/exec/index.js`)
- `startJob(env, user, { goal, files, budgetUsd, maxMinutes, network, tier, skills, identity, projectId, taskRef, visibility })` -> job. `identity`: see skills.md.
  - `files`: `{ versionId }` (a stored document version, checked against what the user may read) or `{ name, bytes, mime }`. A storage key is refused on purpose. Up to 50 files, 50 MB each.
  - `network`: `'none'` (default), `{ hosts: ['example.com', '*.example.org'] }`, or `'open'`.
  - `tier`: `plan.tier` from `planWork`; default `balanced`. Defaults: `budgetUsd` = `budget.task_usd`, `maxMinutes` = `limit.max_minutes`.
- `jobStatus(env, user, id)` brings the job up to date and returns it with `progress` and `artifacts`; `listJobs(env, user, { activeOnly })`; `cancelJob(env, user, id)` keeps partial files; `getArtifact(env, user, artifactId)` -> `{ name, mime, bytes }`.
- `advanceJobs(env)` for the scheduler. **Without it, limits are only checked when somebody asks for the status.**
- Status: `queued, running, stopping, done, failed, stopped, refused`. `stopReason`: `budget, time, cancelled, switched_off`.
- Events (subject kind `job`): `job.started`, `job.progress {lines, usd}`, `job.cancel_requested`, `job.finished {status, reason, usd, costKnown}`, `job.failed` (could not start). They carry no goal or progress text, because the event log does not apply the job's visibility. At the end one `notice.pending {userId, kind: 'job_finished', jobId, status, reason}` goes to the person who started it.

## Rules enforced here, whichever runtime runs
- Money: a job reserves its whole budget before it starts, and running jobs' unspent reservations count against the month, project and task limits. At its budget it is stopped. No cost figure from the runtime means the full budget is booked and `costKnown` is false.
- Time: stopped at the deadline, even if the runtime cannot be reached; closed 5 minutes later if the runtime never confirms.
- Off switches: `feature.heavy_tasks` off or `work.background_paused` on refuses new jobs and stops running ones, keeping their files.
- Network: refused when `feature.internet_research` is off, when a job with restricted or private content asks for an open network, or when the runtime cannot enforce the rule.
- Data: the runtime gets the goal, the listed files and only the secrets it declares; never the database, the bucket or other secrets. A job is as private as its most private file. `exec_job_files` records what was sent (name, version, hash).
- Runtimes start disabled in `exec_runtimes`; `mock` is refused in production.

## Accuracy of the limits
Limits are checked at each pass (every minute with the scheduler), so a job can run up to about a minute past its time, and spend a little past its budget. Managed Agents also gets the budget as its own hard cap (checked before each model request, so at most one request over).

## Runtimes
**Claude Managed Agents** (`managed-agents.js`; official docs read 2026-12-26; beta). One reusable agent and one environment per network rule are created on first use and remembered in `exec_refs`. Tool calls that ask for approval are denied, since nobody is watching. After our copies are safe, its session, inputs and outputs are deleted; uploads also expire after 24 hours. If files could not be collected, the session is kept (`cleanup = 'kept'`).
- The sandbox already has Python 3.11 with openpyxl, python-docx, python-pptx, pypdf, pandas and Matplotlib, plus LibreOffice, Poppler, qpdf, pandoc and Chromium; up to 8 GB memory, 10 GB disk. That covers the tools T-020 needs with the network closed. Its OCR has English data only, so **Arabic scans need another route**.
- Price: model tokens at list price, USD 0.08 per session-hour, USD 10 per 1,000 web searches.
- Data: not eligible for zero data retention; transcripts stay until deleted (we delete them), and Claude Opus 5.6 requires 30-day retention.

**Cloudflare Containers** (`containers.js`): stub. To build it: a container image with the same tools, an agent loop using the model layer, an egress proxy that enforces the host list, and a Durable Object or Workflow to hold the job. It needs the five functions described in `runtimes.js`, nothing else changes.

**Mock** (`mock.js`): scripted steps, for tests.

## Needed from the planning thread
1. `index.js` `scheduled`: call `advanceJobs(env)`, with a cron every minute in `wrangler.jsonc`.
2. Routes are ready in `src/api/execution.js`: `streamRoutes.push(...routes())`. `POST /api/jobs`, `GET /api/jobs[?active=1]`, `GET /api/jobs/:id`, `POST /api/jobs/:id/cancel`, `GET /api/jobs/files/:artifactId` (download only). Over HTTP a file is always a `versionId`.
3. `runModel` / `checkBudget` do not know about job reservations, so chat calls can use money a running job has reserved. The month can then end over its limit by up to that reservation. Suggested: `checkBudget` adds `SUM(MAX(budget_usd - usd, 0))` of active `exec_jobs`; then drop the same sum here.
4. Brain (stream B): pass `plan.tier`, and `network: 'none'` when `plan.tools.internet` is false.

## Blocked on the owner
First real run: `ANTHROPIC_API_KEY` in Cloudflare secrets, a monthly budget above 0, approval to send files to Managed Agents, then `UPDATE exec_runtimes SET enabled = 1 WHERE name = 'claude_managed_agents'`. The three users see the same company jobs (D-038). Partners may start jobs and staff may not, because jobs cost money; the owner has not been asked about this yet (KG-01).

## Dependencies
None added. Uses `@anthropic-ai/sdk` (MIT), already in `package.json`. The wire-format test runs only when the SDK is installed (`npm ci`) and is skipped otherwise.

## Resume point
After approval: one small real job (synthetic file in, Excel file out), compare its cost with the booked figure, check that a closed network really blocks a request, check the clean-up in the Console, then mark T-019 verified and start T-020 on this interface.

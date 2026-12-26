# Workstreams (parallel build)

State of the core on the integration branch: data model, identity, permissions, audit log, memory (keyword search), tasks and follow-ups, settings, model layer with resource manager and budgets. 16 unit tests pass. Task IDs refer to `MASTER_EXECUTION_PLAN.md`.

Interfaces every stream can rely on (all in `_hq/src/lib/`):
- `requirePermission(db, user, action)`, `visibilityWhere(scope, user)`; `logEvent(db, {actor, type, subjectKind, subjectId, data})`.
- `saveMemory / searchMemory / correctMemory / approveMemory(db, user, ...)`.
- `createTask / addTaskUpdate / listTasks / runFollowUps / createReminder / dueReminders`.
- `getSetting / setSetting`; `planWork(db, text, scope)`; `runModel(env, user, {plan, system, messages, ...})` (the only way to call a model: applies data policy, budgets and cost logging).
- Roles (digital employees): `startRole(db, name, {taskRef, summary})` before a role works (throws when the owner switched it off), `finishRole`, `listRoles`, `setRoleEnabled`, `rolesActivity` (live state from real events).
- Visibility (D-038): partner and staff now hold scope `all`; keep using `visibilityWhere`, never assume a scope.
- Bindings: `env.HQ_DB` (D1), `env.HQ_FILES` (R2).

## A. Documents (T-007, T-009; prepares T-008)
- Owns: `_hq/src/lib/documents/`, `_hq/src/api/documents.js`, `_hq/test/unit/documents*.test.mjs`, `_hq/scripts/`, migrations 0100-0199, `docs/streams/documents.md`.
- Builds: store a file in R2 with hash and source path; text extraction for text PDFs, Excel, Word (research a Workers-compatible library first; scans are marked `needs_ocr`); chunking into `document_chunks`; classification of kind (supplier offer, our quotation, draft contract, signed contract, BOQ, spec, drawing, report) with a stated confidence; linking to project, client, supplier, brand entities; duplicate and version grouping by hash, name and dates; the document-control answer "which is the latest of ours and why".
- Exposes: `ingestFile(env, user, {bytes, fileName, sourcePath, projectHint})`, `searchDocuments(db, user, query, {projectId, kind})` returning chunks with document, version, page; `currentVersion(db, user, {projectId, kind})` with its evidence; `getFile(env, user, versionId)`.
- Acceptance: synthetic fixtures reproduce the Test 1 situation (supplier offer and two revisions of our quotation for one project) and the right one is named with evidence; unknown project returns nothing.

## B. Brain (T-011 with natural-language control, T-018)
- Owns: `_hq/src/lib/brain/`, `_hq/src/api/chat.js`, `_hq/test/unit/brain*.test.mjs`, migrations 0200-0299, `docs/streams/brain.md`.
- Builds: the conversation loop with tools over memory, tasks, settings, documents (stub the documents interface above until stream A merges); control instructions turned into settings and actions ("register only", "no internet", "economy", "pause heavy work", "what are you working on", "how much did we spend") without a model call where a rule suffices; work levels; refusal to invent; knowledge-gap register asking one multiple-choice question at a suitable moment; conversations and messages stored.
- Exposes the chat contract used by the workspace and Telegram:
  `POST /api/chat {conversationId?, text, attachments?: [{r2Key, name, mime}]}` -> `{conversationId, reply, sources: [{kind, id, title}], files: [{versionId, name}], pending: [{kind, id, title}], cost: {usd}}`; library form `handleMessage(env, user, {conversationId, channel, text, attachments})`.
- Acceptance: Tests 3, 4, 5, 8 pass through `handleMessage` with the mock provider; T15, T17, T24, T29 pass.

## C. Channels (T-015, delivery part of T-010, then T-017)
- Owns: `_hq/src/lib/channels/`, `_hq/src/api/telegram.js`, `_hq/test/unit/channels*.test.mjs`, migrations 0300-0399, `docs/streams/channels.md`.
- Builds: Telegram webhook (secret-token check, user allowlist by Telegram id, private and group chats), message envelope (sender, message id, chat id, reply-to, timestamp), attachments stored once in R2, de-duplication, loop guard, delivery status; outbound sender; delivery of the `notice.pending` events (reminders, follow-ups) to Telegram and a notices API for the workspace; optional email archive copy behind a flag that can fail without affecting Telegram. No AI, memory or business logic in this stream: it calls `handleMessage` and sends the reply.
- Acceptance: with a fake Telegram API, each update is processed exactly once, unknown senders are dropped and logged, files arrive with identity, replies and reminders go out, an email failure changes nothing.

## D. Execution (T-019, prepares T-020)
- Owns: `_hq/src/lib/exec/`, `_hq/test/unit/exec*.test.mjs`, migrations 0400-0499, `docs/streams/execution.md`.
- Builds: one provider-neutral interface for heavy tasks, `startJob(env, user, {goal, files, budgetUsd, maxMinutes, network})`, `jobStatus`, `cancelJob`, with progress events and artifacts returned to R2; adapters: `mock` (tests) and Claude Managed Agents (read the current official documentation first; no real call without a key and the owner's budget); Cloudflare Containers adapter left as a documented stub; budget, time and network limits enforced by the interface, not by the adapter.
- Acceptance: with the mock adapter a job runs, reports progress, returns a file, stops at its budget or time limit and keeps partial results; nothing from production data is reachable unless passed in.

## E. Workspace UI (T-012, T-014, small additions only) - starts after B's chat contract is merged
- Owns (website code, under the website's own rules in the root `CLAUDE.md`): `workspace/hq-*`, `_worker/src/api/workspace-hq.js`, its tests, migrations 0500-0599 if any, `docs/streams/workspace-ui.md`.
- Builds: a chat with the brain inside the existing workspace (text, files, images, voice reuse), outputs and files, work and task summary, approvals waiting for the owner, long-task status, one simple settings panel (quality mode, monthly budget, cost this month, heavy tasks, automations, pause). Arabic, mobile first, existing design tokens. No page per agent or skill. The 3D office (T-037) comes later behind a Standard / 3D switch.
- Pull request only; merging to `main` is a production deploy and needs the owner.

## Planning thread
T-001/T-002 (repository, staging deploy path), T-005 (done at library level), T-024 (roles registry), T-038 (sessions), integration, plan, owner questions, loading the first document set when stream A is merged (T-008).

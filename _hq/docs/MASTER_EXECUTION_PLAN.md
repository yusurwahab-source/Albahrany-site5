# MASTER EXECUTION PLAN: ALBAHRANY AI HQ

One continuous, sequential plan (D-016). No phases. Order follows technical dependencies, then business value, priority and risk.
Status: `[ ]` Pending · `[~]` In progress · `[x]` Completed · `[!]` Blocked.

Plan status: APPROVED by the owner on 2026-12-26 (D-023). Execution started the same evening. Loop: Build, Test, Verify, Document, Continue.

Maturity words used in Results: Designed, Implemented, Tested, Integrated, Deployed, Verified in production. A task is `[x]` only when verified against its acceptance criteria.

## Parallel build (owner, 2026-12-26)
The owner asked for parallel sessions: planning on Fable, building on Opus. Streams A-D started 2026-12-26 (WORKSTREAMS.md); E starts on B's chat contract. The sequence below still defines dependencies and acceptance; streams run the independent parts at the same time.

## Revision after the owner's final approval (2026-12-26)
Simplification under D-024 (the full vision stays in ARCHITECTURE.md):
- T-005 now also covers the model abstraction layer (D-029), the resource manager (D-030), work levels and feature switches (D-031) and budgets (D-032).
- T-011 includes natural-language control (D-026): the orchestrator turns instructions such as 'register only', 'no internet', 'economy', 'pause heavy work', 'how much did we spend' into settings and actions.
- T-012, T-014 and T-031 are one stream of small additions inside the existing workspace pages (chat with files and voice, outputs, work summary, approvals, long-task status, one simple settings panel with cost this month). No page per agent or skill.
- T-015 delivers Telegram directly into the brain; T-016 shrinks to an optional archive copy by email and intake of real external mail, and never blocks T-015 (D-027).
- T-019 uses Claude Managed Agents first behind a provider-neutral execution interface, Containers as fallback (D-028).
- T-033 gains a light periodic scan for new skills and tools (D-022).
- T-037 (3D virtual office with digital employees) is a REQUIRED deliverable (D-035), built once its operational dependencies (events, roles registry, tasks, approvals, costs) are live; the event log it reads exists from T-003.
- New task T-038: scheduled development sessions and session lock (D-033).

Execution rules after approval: take the first executable task; build it fully; test; fix; check the acceptance criteria; record results here and in TEST_RESULTS.md; update PROJECT_STATUS.md; go straight to the next task. A blocked task is marked `[!]` with the reason and skipped. The first usable point (MVP) is T-012 with T-009 and T-010; work continues past it without stopping.
Standing limits: production deploys of the website repo, new paid resources, new repositories, uploads of company files, secrets, and anything irreversible need the owner's approval; secrets are entered by the owner in Cloudflare, never in chat.

## T-001 Create the code home
- Status: `[x]`
- Dependencies: -
- Implementation: Private GitHub repository for the HQ Worker (name proposed: albahrany-ai-hq) with CLAUDE.md, wrangler config, test runner, CI guard; branch workflow as in the other company repos.
- Acceptance criteria: Repo exists, is private, a trivial Worker builds and unit tests run locally.
- Tests: Build + unit test run.
- Results: Integrated: by the owner's instruction the code lives in the workspace repository (Albahrany-site5) under `_hq/`, integration branch `claude/project-thread-kmj409`, draft PR #38 (not to be merged without the owner). Website build check clean; `_hq` excluded from publishing.

## T-002 Provision separate HQ resources on Cloudflare
- Status: `[x]`
- Dependencies: T-001
- Implementation: New Worker (staging + production names), new D1 database, R2 bucket, Vectorize index, Queue, AI Gateway. No change to the website Worker or its data.
- Acceptance criteria: Staging Worker answers a health check; resources listed; website untouched.
- Tests: Health check; listing compare before/after.
- Results: Deployed and verified on staging 2026-12-26: D1 and R2 for production and staging; Worker `albahrany-hq-staging` deployed by a Cloudflare Workers Builds trigger on the integration branch (root `_hq`, runs the tests, applies migrations, deploys); `/health` returns ok (checked in a browser); migrations 0001 and 0002 recorded in the staging database. Website resources untouched. Vectorize index, Queue and AI Gateway are created by the task that first needs them. Production Worker not deployed.

## T-003 Data model v1 and migrations
- Status: `[x]`
- Dependencies: T-002
- Implementation: Tables: users, roles, permissions, entities, relations, documents, document_versions, memory_records, tasks, reminders, decisions, approvals, conversations, events, costs, skills, skill_versions, roles_registry, knowledge_gaps, lessons.
- Acceptance criteria: Migrations apply on a fresh database; schema documented.
- Tests: Migration test on a local database.
- Results: Deployed: migrations 0001 and 0002 applied to the staging D1 (37 tables counting search and internal tables); tested in unit tests.

## T-004 Identity, permissions and audit core
- Status: `[~]`
- Dependencies: T-003
- Implementation: Gateway that resolves the caller (Cloudflare Access email or Telegram id) to a user and role; permission check helper used by every read and write; append-only events table; trust label on every inbound item.
- Acceptance criteria: Unknown caller rejected; every request leaves an event; permission tests pass.
- Tests: Unit + integration tests (basis of Test 9).
- Results: Tested: identity by Access e-mail or Telegram id, permission matrix as data, refusals logged, unknown HTTP callers get 401. Matrix per D-038: the three users see the same company information, private notes stay personal, approvals and settings stay with the owner (migration 0004). Not yet integrated with a real Access application or real users on staging.

## T-005 Model access through AI Gateway with routing and cost logging
- Status: `[~]`
- Dependencies: T-002
- Implementation: One model client; routing rule small/mid/strong; prompt caching of the stable prefix; cost written per request; monthly cap and per-task budget.
- Acceptance criteria: A test call is logged with tokens and cost; cap stops calls when reached.
- Tests: Integration test with a tiny budget.
- Results: Tested at library level with the mock provider: providers and models as data, model pick by tier and data policy, rule-based work plan (register only, lightweight, standard, advanced), feature switches per system/project/task, monthly/project/task budgets with hard stop, cost log. Acceptance tests T15-T24 pass at library level. Not yet: a real provider call (needs the API key secret and a monthly budget set by the owner), AI Gateway, prompt caching.

## T-006 Company memory service
- Status: `[~]`
- Dependencies: T-003,T-004,T-005
- Implementation: Save / recall / correct / supersede records with type, source, date, author, approver, visibility, confidence; hybrid search (keyword + Vectorize); read approved records of Workspace V2 through an authenticated API.
- Acceptance criteria: Decision saved then recalled with source and date; corrected fact no longer returned as current; unknown question answered 'not known'.
- Tests: Tests 3, 5, 8.
- Results: Tested (keyword part): save, recall with source/author/date, approve, correct by superseding, history, 'not known' on no match; Arabic full-text search. Tests 3, 5, 8 pass at library level. Not yet: semantic search (Vectorize), Workspace V2 memory bridge.

## T-007 Document ingestion pipeline
- Status: `[~]` Tested with invented fixtures and integrated (PR 41); not yet tried on the company's real files (T-008)
- Dependencies: T-003,T-005
- Implementation: Upload to R2; text extraction (text PDFs, Excel, Word; OCR for scans); chunk + embed; classify kind (supplier offer / our quotation / draft contract / signed contract / BOQ / spec / drawing / report); link to project, client, supplier, brand; detect versions and duplicates by content hash and naming.
- Acceptance criteria: All text-readable files of the first set are indexed with kind and project; scanned ones listed for OCR.
- Tests: Counts match the inventory; spot checks.
- Results: none yet

## T-008 Load the first document set (Desktop\ALBAHRANY CO)
- Status: `[~]` Loaded into production HQ on 2026-12-26 by stream A from the owner's computer (owner approved each step on cards in that thread). Counts reported by stream A after reclassify and the large files, 23:06 UTC: 130 places, 127 distinct files, 116 documents, 11 projects; text extracted from 76, 22 need OCR, 29 stored unread (CAD, ZIP, over 30 MB), 28 of unknown kind; reclassify changed 42 of 111 (8 price requests no longer our quotations). The 616 MB DXF stays out (its ZIP is loaded). Open: OCR (T-013 lane), unknown kinds, one bill of quantities misfiled as a specification (fixed in PR 53, needs the next production release and one more reclassify)
- Dependencies: T-007
- Implementation: Copy the 131 files into the HQ R2 bucket (originals untouched) and ingest them.
- Acceptance criteria: Index complete; duplicates and versions grouped.
- Tests: Compare with 04-knowledge-base inventory.
- Results: Owner approved loading into production HQ (D-043 card, 22:20 UTC). Not yet compared line by line with the 04-knowledge-base inventory.

## T-009 Document-control skill and file answers
- Status: `[~]` Tested with invented fixtures and integrated (PR 41); not yet tried on the company's real files (T-008)
- Dependencies: T-006,T-008
- Implementation: Custom skill: which version is current, supplier offer vs our quotation, signed vs draft; answers cite file and page and can return the file.
- Acceptance criteria: Test 1 passes on the Zakho folder.
- Tests: Test 1.
- Results: none yet

## T-010 Tasks, reminders and follow-up engine
- Status: `[~]`
- Dependencies: T-003,T-004
- Implementation: Create / assign / due / status; reminders by Cron; escalation back to the requester when there is no update; commitments extracted from messages.
- Acceptance criteria: Task for Mahmoud created, reminded, escalated when silent.
- Tests: Test 4.
- Results: Tested: tasks, updates, reminders, follow-up with one escalation per missed follow-up (Test 4 passes at library level). Not yet: delivery to workspace/Telegram, extraction of commitments from messages, Cron wiring on staging.

## T-011 Orchestrator v1 (fast lane)
- Status: `[~]` Tested with the mock model and integrated (PR 42); real Arabic answers unverified until a budget and model key exist `!`
- Dependencies: T-005,T-006,T-010
- Implementation: The brain loop with tools: memory, documents, tasks, decisions, knowledge gaps; dynamic skill loading; role definitions loaded on demand; every step logged.
- Acceptance criteria: A free-form request uses the right tools; refuses to invent; logs plan and result.
- Tests: Tests 3, 4, 8 through the chat API.
- Results: none yet

## T-012 Workspace V2: AI chat page with the orchestrator
- Status: `[~]` Tested locally and integrated on the branch (PR 48: brain chat, attachments, dictation, work summary, approvals, simple settings inside the workspace); not yet seen on the website's staging Worker, on a phone or with a real model
- Dependencies: T-011
- Implementation: New page in the existing workspace app that talks to the HQ Worker (text, file upload, voice recording reuse); shows sources and files. Website repo change through its own rules (build check, PR, owner-approved deploy).
- Acceptance criteria: Owner can chat with the brain from the workspace on phone and desktop.
- Tests: Playwright e2e + manual check.
- Results: FIRST USABLE POINT (MVP) is reached here with T-009 and T-010.

## T-013 Voice notes in Iraqi Arabic
- Status: `[!]` Set aside by the owner on 2026-12-27 (D-049); not to be worked on until she raises it again
- Dependencies: T-011
- Implementation: Transcription (reuse Workers AI Whisper path), then extraction of several tasks/owners/dates from one note; show the transcript for correction.
- Acceptance criteria: Test 2 passes on real recordings; error figures recorded.
- Tests: Test 2; reuse the workspace STT evaluation kit.
- Results: none yet

## T-014 Workspace pages: tasks, decisions, approvals, activity timeline
- Status: `[~]` Summary of work, approvals and long-task status delivered with T-012 (PR 48); decisions and activity timeline pages not started
- Dependencies: T-012
- Implementation: Lists and detail views over HQ data; approve / reject buttons; change priority; correct a memory record.
- Acceptance criteria: Each page works with real data; approval changes state and is logged.
- Tests: e2e tests.
- Results: none yet

## T-015 Telegram bridge (transport only)
- Status: `[~]` Tested with a fake Telegram and integrated (PR 39); a real bot needs the owner's token `!`
- Dependencies: T-004
- Implementation: Minimal bot Worker: webhook verification, user allowlist, envelope (sender, message id, chat id, reply-to, timestamp), attachments to R2 once, de-duplication, loop guard, delivery status; group + private chats; outbound notifications.
- Acceptance criteria: Text, voice, image and file arrive in the brain exactly once with identity; replies and reminders are delivered; unknown senders dropped.
- Tests: Integration tests with a test bot; duplicate and loop tests.
- Results: Blocked: needs a bot token created by the owner in Telegram and stored as a secret; depends on the email-hop decision and KG-03.

## T-016 Brain mailbox and email intake
- Status: `!`
- Dependencies: T-004
- Implementation: Set up the brain address on the company domain per the existing mail setup; inbound mail classified: signed bridge mail = internal; everything else = external, stored and summarised, never executed.
- Acceptance criteria: Internal and external mail are separated; a spoofed 'command' email is not executed.
- Tests: Spoofing test; attachment test.
- Results: Blocked: mail setup unknown (KG-02).

## T-017 Daily intelligence
- Status: `[ ]`
- Dependencies: T-010,T-011
- Implementation: Personal morning brief and end-of-day summary per user (workspace + Telegram), built from tasks, commitments, agenda, quotations, changes.
- Acceptance criteria: Each user receives a correct personal brief respecting permissions.
- Tests: Test 7.
- Results: none yet

## T-018 Conflict detection and knowledge-gap register in use
- Status: `[~]` Tested with the mock model and integrated (PR 42); real Arabic answers unverified until a budget and model key exist `!`
- Dependencies: T-006,T-007
- Implementation: Contradiction checks between documents and memory; clarification requests; gap register drives one well-timed multiple-choice question; answers saved after confirmation.
- Acceptance criteria: A planted contradiction is found; a gap question is asked once and never repeated.
- Tests: Test 6.
- Results: none yet

## T-019 Heavy lane v1: isolated execution environment
- Status: `[~]` Tested with the mock runtime and integrated (PR 40); Managed Agents tested against a fake API only, no real run until a budget and key exist `!`
- Dependencies: T-005,T-011
- Implementation: Per-task sandbox with Python, LibreOffice and document tools; only task files copied in; budget, time limit, network allowlist; artifacts returned to R2; progress events.
- Acceptance criteria: A sandbox task produces a file and cannot reach production data or secrets.
- Tests: Isolation tests; budget stop test.
- Results: Depends on the execution-environment decision (asked).

## T-020 Import and test document skills (pdf, xlsx, docx, pptx, skill-creator)
- Status: `[~]` Four document skills adapted and packed, dynamic loading tested (PR 46); none has run in the real sandbox, so none is integrated or approved `!` (budget, model key, letterhead)
- Dependencies: T-019
- Implementation: Pin commits, record licences in the registry, run each skill's test cases in our runtime; Al Bahrany letterhead and templates.
- Acceptance criteria: Each skill passes its tests in our environment and is marked Approved in SKILLS_REGISTRY.md.
- Tests: Test 14.
- Results: none yet

## T-021 Background tasks with saved progress and recovery
- Status: `[ ]`
- Dependencies: T-019
- Implementation: Workflows + queue: long task survives restarts, resumes from the last step, reports progress in the workspace.
- Acceptance criteria: A 20-minute task with an injected failure finishes and reports.
- Tests: Test 12.
- Results: none yet

## T-022 Research capability
- Status: `[ ]`
- Dependencies: T-019
- Implementation: Web search/fetch + browser; source list with dates; facts vs inference vs assumptions; research centre page in the workspace.
- Acceptance criteria: A research question returns a sourced report; sources open and support the claims.
- Tests: Sample research checks.
- Results: none yet

## T-023 Deep research deliverables
- Status: `[ ]`
- Dependencies: T-020,T-022
- Implementation: Report + competitor and supplier comparison + financial model (Excel) + presentation, checked by the QA role.
- Acceptance criteria: Test 10 passes on the AHU manufacturing study.
- Tests: Test 10.
- Results: none yet

## T-024 Role definitions: executive and administration
- Status: `[~]`
- Dependencies: T-011
- Implementation: Executive Orchestrator, Executive Assistant, Knowledge Manager, Document Controller, Project Manager, Operations Manager, Chief Coordination Officer as registry records with skills, tools, permissions, metrics, escalation.
- Acceptance criteria: Roles appear in the workspace 'digital employees' page with their history.
- Tests: Role selection tests.
- Results: Tested at library level: 35 roles in 6 departments as data (migration 0003), owner can switch a role off and on, a disabled role cannot be started (T18), role activity is derived only from real events (feeds the workspace and the 3D office). Not yet: skills and tools attached per role, use by the orchestrator (stream B), workspace page.

## T-025 Coordination engine
- Status: `[ ]`
- Dependencies: T-007,T-010,T-024
- Implementation: Dependency links; change events flag dependents and create tasks; receipt tracking; scheduled internal review; loop and budget guards.
- Acceptance criteria: Test 13 passes (changed approved spec flags all affected items).
- Tests: Test 13.
- Results: none yet

## T-026 Commercial roles and skills
- Status: `[ ]`
- Dependencies: T-020,T-024
- Implementation: Quotation Specialist, Procurement, Supplier Relations, Sales, Cost Estimator, Contract Review Assistant; adapted skills (proposal-strategy, sales-enablement, competitor-profiling, pricing); supplier offer -> draft quotation with margin rule and approval.
- Acceptance criteria: A draft quotation is produced from a real supplier offer and waits for approval.
- Tests: Part of Test 11.
- Results: Needs KG-09 (margin rules).

## T-027 Engineering roles and skills
- Status: `[ ]`
- Dependencies: T-024
- Implementation: HVAC, Fire, Elevator, BMS engineers, Quantity Surveyor, Technical Research, Engineering Quality Reviewer, built from the company's own quotations, BOQs and specs; every output marked draft until the responsible engineer approves.
- Acceptance criteria: Similar-project lookup and a preliminary equipment list for a described project, with sources.
- Tests: Part of Test 11.
- Results: none yet

## T-028 Complete engineering workflow
- Status: `[ ]`
- Dependencies: T-026,T-027,T-025
- Implementation: Voice request -> tasks -> similar projects -> price comparison -> draft quotation -> follow-up task -> unified summary.
- Acceptance criteria: Test 11 passes.
- Tests: Test 11.
- Results: none yet

## T-029 Finance and accounting roles
- Status: `[ ]`
- Dependencies: T-020,T-024
- Implementation: Financial Analyst, Accounting Assistant: receivables, payment milestones, unusual costs, margin checks with evidence rules.
- Acceptance criteria: Margin-review suggestion on the Zakho pair with the scope/currency/terms checks listed.
- Tests: Scenario tests.
- Results: Needs KG-07.

## T-030 Proactive scans
- Status: `[ ]`
- Dependencies: T-010,T-018,T-025
- Implementation: Forgotten tasks, unmet commitments, quotations to follow up, stalled projects, unreflected changes, contradictions, unusual costs; priority and 'needs the owner' rules.
- Acceptance criteria: Planted cases are detected and routed correctly.
- Tests: Scenario tests.
- Results: none yet

## T-031 Workspace pages: digital employees, skills library, artifacts, reports, system health, AI usage and costs, executive dashboard
- Status: `[ ]`
- Dependencies: T-014,T-024
- Implementation: Pages over the registry, events and costs tables.
- Acceptance criteria: Owner sees who did what, what it cost, and system state.
- Tests: e2e tests.
- Results: none yet

## T-032 Self-evaluation and improvement loop
- Status: `[ ]`
- Dependencies: T-011,T-031
- Implementation: Outcome, correction and failure logging; improvement proposals (skills, instructions, workflows, tools, roles); test against previous performance; versioning and rollback; nothing sensitive changes without approval.
- Acceptance criteria: A proposed skill change is evaluated against the old version and applied only after approval; rollback works.
- Tests: Evaluation run.
- Results: none yet

## T-033 Remaining roles
- Status: `[ ]`
- Dependencies: T-024
- Implementation: Research and development (Deep Research, Business Development, Market Intelligence, Automation Engineer, Software Development, Skills Development), creative (Marketing, Content, Graphic Design, Presentation) linked to the media-automation agent, quality and governance (QA, Risk Analyst, Information Security Reviewer).
- Acceptance criteria: Each role has a definition, at least one tested skill and metrics.
- Tests: Role tests.
- Results: none yet

## T-034 Integrations with existing systems
- Status: `[ ]`
- Dependencies: T-011
- Implementation: Website request form -> opportunity + task; Workspace agenda and corporate memory both ways through approval; Engineering Studio outputs as documents; local connector for named folders when needed.
- Acceptance criteria: A website request becomes a tracked opportunity.
- Tests: Integration tests.
- Results: none yet

## T-035 Backup, recovery and retention
- Status: `[ ]`
- Dependencies: T-003
- Implementation: Nightly D1 export and R2 inventory to a backup bucket; restore drill; retention rules; export of everything in open formats.
- Acceptance criteria: A restore from backup reproduces the data on staging.
- Tests: Restore drill.
- Results: none yet

## T-036 Security review
- Status: `[ ]`
- Dependencies: T-015,T-019
- Implementation: Prompt-injection tests on documents, web pages and email; permission tests for all three users; secrets audit; sandbox escape checks.
- Acceptance criteria: No test leaks data across permissions or executes an injected instruction.
- Tests: Test 9 + injection suite.
- Results: none yet

## T-039 Document identity templates (letterhead from existing files)
- Status: `[~]` Deployed: letterhead chosen (D-050) and stored in production HQ; the company_docs skill stays experimental until a first real sandbox run and the owner's yes to publish
- Dependencies: T-020
- Implementation: Find the logos and letterheads in the owner's two local folders (read-only); show her a short visual preview of the really different options with a recommendation and the source name; after her single choice, extract header, footer, margins, heading and table styles and empty signature places as reusable templates, separate from project content; keep client-specific variants apart and a neutral version; nothing inherited from examples (D-048).
- Acceptance criteria: Owner chose once; Arabic, English, mixed numbers and units and page breaks checked by eye on rendered pages; no example data in any template.
- Tests: Render each template with invented content in both languages and inspect the pictures.
- Results: 2026-12-27 (stream D): owner chose the three-logo header once; previews rendered and checked by eye in LibreOffice, not in Word. The approved header is stored and approved in production HQ as identity "albahrany", version 1 (02:02 UTC, read back from database and storage; hash matches). No job can use it yet: budget was 0, no model key, no approval to send files.

## T-040 Correspondence register and real-case tests
- Status: `[~]` Assigned to streams A and B on 2026-12-26
- Dependencies: T-008, T-009
- Implementation: A small register (kept in HQ, not in the repo) matching files of the second local folder with their counterparts in HQ by checksum, project, version and reading state, without duplicate records for several paths; unread kept apart from unknown kind; documents that change a decision or a price first. Local tests with invented fixtures that mirror the owner's real cases: two same-named requests that differ in one scope line; an offer and its separate installation annex; one request in two languages; one offer with two alternatives; offer versus contract versus archive copy; "change the price only"; "register only".
- Acceptance criteria: The real cases answer correctly on production HQ, checked by reading (no model, budget 0); the eight former misfiled requests never appear as our offers.
- Tests: Unit tests with invented files; a read-only check list against production recorded in TEST_RESULTS.md.
- Results: 2026-12-26 read-only check on production (stream A): 130 places, 127 distinct files, 116 documents, 11 projects; 76 extracted, 22 need OCR, 29 stored unread (7 over 30 MB); 28 documents of unknown kind, overlapping the reading states (11 readable, 13 need OCR, 4 unreadable). The freezing-rooms case is filed on the correct sides (our offer and the supplier total); none of the eight former requests appears as our offer. Two documents stay misfiled in production until the release after PR 59 and one reclassify. Register of the second folder: pending the OCR read on the owner's computer.

## T-041 Document direction and state (draft, sent, approved)
- Status: `[~]` Implemented and tested (PR 59, merged 4fcf533, migration 0102); released to production at 5c3aa04 on 2026-12-27 (with PRs 63, 66, 67, 68); reclassify run once on production and checked in D1 by stream A (120 documents checked, 4 changed: both chiller offers on the right sides, two annexes filed as annexes). Production then: 132 versions, 120 documents, 11 projects; 83 versions readable, 19 need OCR, 30 stored unread; 27 documents of unknown kind. Three one-page lift PDFs give no text (fonts do not map to letters) and need a clean copy. Sent and approved states stay unknown until a person confirms them
- Dependencies: T-007
- Implementation: Classification by sender, receiver and scope; separate notions of latest draft, last sent version and last approved version, each needing its own evidence (a draft is never proof of sending).
- Acceptance criteria: `currentVersion` can answer each of the three and says "not known" where no evidence exists.
- Tests: Unit tests.
- Results: 249 unit tests, 244 pass, 0 fail, 5 skipped. New kinds annex and comparison; direction outgoing/incoming/unknown; sent and approved need a person's confirmation, so both are unknown for every stored file today.

## T-037 3D virtual office with digital employees (required, D-035)
- Status: `[ ]`
- Dependencies: T-024, T-031 (events log already exists from T-003)
- Implementation: Interactive 3D headquarters (Three.js) inside the existing Workspace, reached by one switch: Standard view / 3D Virtual Office view. Departments and individual workspaces; each digital employee has identity, specialization, visual representation, skills, responsibilities and real operational status from the roles registry and the event stream; live activity, task progress, approvals centre, team health, cost board; click an employee to see tasks, results and problems and to talk to the brain in that role. Loads only when the 3D view is opened; works on phone and desktop; Arabic labels.
- Acceptance criteria: Every state shown comes from real events and tasks (no staged animation); switching views keeps context; the standard view is not made heavier.
- Tests: Event replay test (states match the log); e2e switch test; performance check on a mid-range phone.
- Results: none yet. Foundation in place: append-only events table (T-003), roles_registry table.

## T-038 Scheduled development sessions and session lock
- Status: `[~]`
- Dependencies: -
- Implementation: A scheduled task wakes the development session every 3 hours; routine and resume point in DEVELOPMENT_SESSIONS.md; one session only, so no two sessions edit the same files; pauses itself when everything left is blocked.
- Acceptance criteria: A scheduled run continues from the last resume point without re-planning and without duplicate work.
- Tests: First scheduled run observed.
- Results: Created 2026-12-26: 'ALBAHRANY AI HQ development session', every 3 hours, next run 2026-12-27 00:57 UTC; it is the planning and integration session (see COORDINATION.md). Not yet verified by a real run.

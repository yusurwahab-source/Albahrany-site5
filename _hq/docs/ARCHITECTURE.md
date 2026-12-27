# ARCHITECTURE: ALBAHRANY AI HQ (final proposal for approval, 2026-12-26)

Status words used here: EXISTS (running today), PLANNED (designed, not built), NEEDS PROOF (must be tried before we rely on it).

## 1. One picture
```
 Yusur / Qaylan / Mahmoud
   |                         \
 Workspace V2 (MAIN UI)      Telegram bot (transport only)
 EXISTS, to be extended        PLANNED
   |                              |  email (brain mailbox)   <- hop under decision
   v                              v
 +---------------------- HQ Worker (new, separate) ----------------------+
 | Gateway: identity, permissions, de-duplication, trust labels          |
 | Executive Orchestrator: understand -> recall -> plan -> act -> verify |
 | Skills Library (dynamic loading) + role definitions                   |
 | Coordination rules (events) + scheduled reviews                       |
 +------+---------------+----------------+----------------+--------------+
        |               |                |                |
   D1 (new HQ db)    R2 (files)     Vectorize        Queues / Workflows / Cron
   memory, tasks,    originals +    semantic         long jobs, retries,
   decisions,        extracted      search           briefs, follow-ups
   events, skills,   text, outputs
   costs
        |
   Heavy lane (on demand, isolated): agent session with Python, LibreOffice,
   browser, document skills; only the task's files; budget + time limit
        |
   AI Gateway -> model provider(s) (replaceable)
```
Existing Workspace V2 (website Worker + its D1/R2) stays independent. Integration is by a small authenticated API between the two Workers and by UI pages in the workspace that call the HQ Worker. The website keeps working if HQ is down, and the reverse.

## 2. Cloudflare services and their job
| Service | Use | Status |
|---|---|---|
| Workers | HQ Worker (gateway, orchestrator, APIs), Telegram bridge Worker | PLANNED |
| D1 | New HQ database, separate from the website's | PLANNED |
| R2 | Company documents, extracted text, generated artifacts, backups | PLANNED (website buckets EXIST) |
| Vectorize | Semantic index over document chunks and memory records | PLANNED |
| Queues | Ingestion, transcription, outbound notifications, retries | PLANNED |
| Workflows | Multi-step durable tasks with saved progress (Test 12) | PLANNED |
| Durable Objects | One per conversation/task for ordering and de-duplication | PLANNED |
| Cron Triggers | Daily briefs, follow-up scans, weekly coordination review, backups | PLANNED |
| AI Gateway | One door to models: logging, cost per request, caching, provider swap | PLANNED |
| Access | Login for workspace pages and HQ admin APIs (already protects the workspace) | EXISTS |
| Browser Run | Browsing in heavy tasks | PLANNED |
| Containers | Alternative heavy lane inside our account | NEEDS PROOF |
| Workers AI | Speech-to-text (Whisper, already used by the workspace); embeddings option | EXISTS / PLANNED |
Not everything is forced onto Cloudflare: model inference is an external API by nature, and the heavy lane may run on hosted agent sessions (decision pending).

## 3. Interfaces
- Workspace V2 is the main interface (D-012). Existing: project folders, files, chat with voice, agenda, corporate memory, assistant "Maha". To add, as pages of the same app: AI chat with the orchestrator, tasks, decisions, approvals, activity timeline, digital employees, skills library, research centre, generated artifacts, reports, system health, AI usage and costs, later the virtual office. Existing features are reused, not rebuilt: agenda = calendar, corporate memory = company knowledge (HQ reads approved records and proposes drafts through the existing approval flow), project folders = documents.
- Telegram bridge (D-013): a minimal bot Worker. It only moves messages. Inbound: verify the Telegram webhook secret, map the Telegram user id to one of the three users (allowlist; unknown senders are dropped and logged), wrap text / voice / file / image with sender, message id, chat id, reply-to id, timestamp, and deliver it to the brain. Outbound: deliver the brain's replies and notifications, record delivery status. De-duplication by (chat id, message id); a loop guard header so the bridge never forwards its own outbound mail; attachments stored once in R2 and referenced. One group + private chats.
- Email: a brain mailbox on the company domain (name suggested by the owner; D-014). Email from the bridge carries a signature the gateway verifies; anything else arriving at that mailbox is "external": stored, summarised, never executed as a command.
  Open design point (asked): email as the transport between bridge and brain adds delay and one more thing that can fail for every message; the alternative keeps the same envelope and audit copy but delivers bridge->brain directly inside Cloudflare, with the mailbox used for real external mail.

## 4. Brain loop (perception -> improvement)
1 Perceive: message, voice (transcribed), file (text extracted), event, schedule. 2 Understand the real goal. 3 Recall: permission-filtered hybrid search (keyword in D1 + semantic in Vectorize) over memory, documents, tasks, decisions. 4 Find what is missing -> ask or record a knowledge gap. 5 Plan and split. 6 Choose skills, tools and roles; fast lane or heavy lane. 7 Execute with budgets. 8 Verify (QA role, document checks, source checks). 9 Deliver with sources. 10 Reflect: log outcome, corrections and lessons; propose improvements for approval.

## 5. Memory model (ours, exportable, provider-independent)
Tables (D1): users, roles, permissions; entities (company, client, supplier, project, person, equipment, brand) and relations between them (a light knowledge graph in SQL); documents + versions + kind (supplier offer / our quotation / draft contract / signed contract / BOQ / spec / drawing / report) + status; memory records with type (fact, opinion, assumption, suggestion, approved decision, draft), source, date, author, approver, visibility (private / shared / role), confidence, superseded-by; tasks, reminders, commitments; approvals; conversations (working memory, short retention); lessons; knowledge gaps; skills + versions; events; costs.
Rules: nothing becomes "company fact" without a source; corrections supersede, never silently overwrite (Test 5); retrieval always filters by the asker's permissions (Test 9); nightly export of D1 and R2 listing to a backup bucket; optional mirror of approved records to the private GitHub repo, as the workspace already does.

## 6. Digital employees
A role = a definition record (identity, role, responsibilities, instructions, skills, tools, permissions, memory scope, metrics, escalation and approval rules) + its task history in the event log. The orchestrator activates a role by loading its definition; a sub-agent run is started only for parallel or long work. Adding a role or a skill = adding records, no rebuild. Full list of roles: 02-people-and-roles/digital-employees.md.

## 7. Coordination (Chief Coordination & Communication Officer)
Event log + dependency links (spec -> quotation -> BOQ -> contract -> task). Approved change -> dependents flagged "needs review" -> tasks to owners -> receipt tracked (Test 13). Scheduled internal review of team state, conflicts, ownerless tasks, repeated errors, coordination cost. Guards: step limits, per-task budgets, no agent-to-agent free chat, no loops. Detail: 06-requirements/coordination-function.md.

## 8. Heavy lane and capability gap
Options, prices and the capability comparison (Claude Desktop/Cowork, Claude Code, proposed HQ; available?, how, tools, cost, limits, test, alternatives): 09-architecture/general-agent-capabilities.md. Fallbacks when something cannot be done: no local-PC access -> upload through the workspace or a local connector later; browsing blocked -> ask the user to drop the file; hosted sessions unavailable -> Cloudflare Containers; image generation -> external provider after approval; computer use -> postponed until a concrete need.

## 9. Security and governance
Least privilege per role and per tool; identity from Cloudflare Access (workspace) and Telegram id allowlist (bridge); private vs shared memory; append-only audit log; secrets only in Cloudflare secrets; approvals required for financial, legal, contractual, deletion, external sending, permission changes; sandboxed execution with resource limits, temporary workspaces and controlled network; all external content (web, documents, attachments, email) labelled untrusted and never executed as instructions; backups and restore drill; retention rules per data type; monthly and per-task cost limits; engineering outputs stay drafts until the responsible engineer approves.

## 10. Proactive intelligence
Scheduled scans over tasks, commitments, quotations (validity, no answer), stalled projects, changes not reflected in dependent documents, contradictions, unusual costs. Margin check example: a supplier offer vs our quotation for the same project -> compute the difference, first verify same scope, specs, currency, quantities and delivery terms, then suggest a margin review; never call the difference net profit without evidence. Each finding has a priority and a rule for "needs the owner" vs "handle within permissions".

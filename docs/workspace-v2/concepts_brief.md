# Workspace V2 and Corporate Memory: concepts brief (Phase 0)

Status: **approved by the owner on 2026-12-12 (revision 2 plus the decisions in section 5).** Implemented and concluded on 2026-12-13 (PRs #25–#33); pilot operation since then, with two acceptance checks pending (`_worker/DEPLOY.md`, "Workspace V2 status"). This repository is public: this brief holds no secrets, client data or prices.

## 1. Intent

Turn `/workspace/` from a per-project file and chat tool into the company's single daily workspace.
It should hold projects, files, tasks, conversations, a shared agenda and approved company knowledge,
and the existing Arabic assistant, renamed Maha, should be able to answer from that approved history.
Keep it simple, fast, mobile first, inexpensive and maintainable on the existing Cloudflare Worker, D1
and R2.

**Non-goals:**
- Rebuilding finished features.
- Replacing Cloudflare Access.
- External calendar, vector-database or search services.
- Email or push notifications without owner approval.
- Changing the public website.
- Letting the assistant change anything.
- Importing edits made directly in GitHub (see D5).

**Anti-goals** (a failure even if it works):
- Ordinary chat silently becoming permanent.
- Ordinary voice messages reaching any AI service.
- AI conclusions stored as confirmed facts.
- Workspace operations that stop when GitHub is down.
- A second hosting or billing dependency.

## 2. Audit: what exists today (main @ f10fbb5, PRs #17–#24)

| Area | Exists | Where |
|---|---|---|
| Sign-in | Cloudflare Access (email one-time PIN). The Worker checks the JWT against `WORKSPACE_AUD`. Admin = listed in `WORKSPACE_ADMIN_EMAILS`, which today is every staff member | `src/lib/auth.js:84-92` |
| Permissions | Every signed-in member sees every project; there are no per-project rights. `visibleProjectIds()` (private, AI routes only) is the only visibility helper; file, folder and chat routes do not call it | `src/api/workspace-ai.js:50-56` |
| Projects and folders | `ws_folders` tree (`parent_id NULL` = project), at most 12 levels deep. Create, rename, and delete when empty. Only the admin deletes a project, and not while it has saved messages. Names are unique in code only, with no database constraint | `src/api/workspace.js`, migration 0002 |
| Files | Upload up to 2 GB (in parts above 20 MB). Download, preview (PDF, images, video), rename, trash, admin restore and purge, search. A single file can be moved to any folder in any project (API `PATCH files/:id {folder_id}`, UI sheet with a flat folder list). `uniqueName()` already makes «name (2)» on upload and restore; a move or rename onto an existing name returns `409 exists` | `workspace.js:215-224, 361-380`; `ws.js:336-365` |
| R2 keys | `files/YYYY-MM/<uuid>`, independent of the folder, so a move changes D1 only | `workspace.js:231` |
| Checklist | One per project (text, done). Only delete is audited | `workspace.js:456-480` |
| Chat | Text and voice (up to 60 s), 7-day expiry, a star keeps a message, polling by a cursor `rev` shared by all projects that also moves when a message is starred. Recordings in `chat-voice/` (8-day lifecycle rule) or `chat-kept/`. Sending is not audited; starring and un-starring are | `src/api/workspace-chat.js`, migrations 0003, 0005 |
| Assistant | `claude-haiku-5-5`. Daily report (cron 03:00 UTC, built once per Baghdad day, then reused), project report, chat summary, rule-based alerts, questions. Budget, per-person limit, one call at a time, locks. The rules say there are no deadlines | `workspace-ai.js`, `src/lib/ai.js`, migration 0004 |
| Question cost today | `ask()` sends the rules plus up to 30,000 characters of company records (project questions: 40,000 + 20,000). At ~2 characters per token that is about 15–30k input tokens per question | `workspace-ai.js:183-193, 364-385`; `ai.js:81-83` |
| Transcription | Starred voice messages only, Workers AI Whisper, done once, deleted on un-star | `src/lib/transcribe.js`, migration 0006 |
| Time zone | Baghdad day computed as a fixed UTC+3 (Iraq has no daylight saving) | `ai.js:48` `baghdadDay`, `workspace-ai.js:33` `bdt` |
| Daily cron | Recording clean-up, deletes, up to 20 transcriptions and one Claude call, in one run. Staging has no cron | `workspace-ai.js:463-480`, `wrangler.jsonc` |
| Export and backup | Admin manifest and `npm run export:workspace`: folders, files, checklists and saved messages. D1 Time Travel (7 days on the Free plan); `wrangler d1 export` | `workspace.js:419-438`, `scripts/workspace-export.mjs`, `DEPLOY.md` |
| Test tools | `workspace-ai-dev` local server with a Claude stand-in (`AI_TEST_BASE_URL`, test only). Unit, integration (local `wrangler dev`) and Playwright tests | `test/dev-workspace.mjs`, `ai.js:112` |
| UI | Vanilla JS hash-router single-page app (`ws.js`, 1,337 lines) and `ws.css`, Arabic only, RTL, one layout breakpoint at 768 px. Home is the project list. Project tabs: files, tasks, chat, assistant. Menu: trash, export, logout | `_worker/workspace/` |

**Gaps against the V2 request:**
- **Files:** no multi-select, folder move or copy; no choice when a name clashes on move; the destination list is flat.
- **Views:** no cross-project Tasks or Conversations views, and no unread state.
- **Agenda and memory:** neither exists.
- **GitHub:** no private memory repository exists under `yusurwahab-source`.
- **Audit:** checklist add and edit are not logged.
- **EGM:** the plugin's reviewer agents are already installed in this Claude Code environment.

## 3. Constraints carried forward

- **Platform:** one Worker, one D1 database and the existing R2 buckets, on the Workers Free plan. Per invocation that means about 50 external subrequests and 10 ms of CPU; waiting on I/O does not count. No new paid service.
- **Migrations:** additive only (`0007` onward), with a production D1 export before each one.
- **Workspace UI:** stays Arabic only and RTL; logical CSS properties only; colours from the tokens in `ws.css :root`.
- **Retention:** existing rules unchanged: chat lasts 7 days, a star keeps a message, and only starred voice messages are transcribed.
- **AI:** same model and the same limits:
  - budget of USD 10 a month in production and USD 1 on staging;
  - 40 calls per person per day, one at a time;
  - 60 minutes of transcription a day.
  The assistant has no tools and changes nothing.
- **Notifications:** no email or push without owner approval (`CLAUDE.md`).
- **Secrets:** stored only as Worker secrets, never in the frontend or in either repository.
- **Audit:** every new create, edit, move, copy, cancel, approve and sync action writes an `audit_log` row.

## 4. Decisions

### D1. Navigation shell (Phase 1)

Eight sections, as requested: Home, Projects, Files, Tasks, Conversations, Agenda, Memory and Maha
(the assistant).

- **Layouts by width** (the project's breakpoints):

  | Width | Navigation |
  |---|---|
  | below 768 px | Bottom bar with five: الرئيسية، المشاريع، الأجندة، ست مها، المزيد. «المزيد» holds Files, Tasks, Conversations, Memory, plus trash, export and logout |
  | 768–1023 px | Icon-only side rail with all eight |
  | 1024 px and up | Side rail with icons and labels, on the inline-start side (the right in RTL) |

- **Sections that reuse existing data:**
  - **Files:** search across all projects (the existing `search`), recent files, and a link into each project's tree. It does not copy the project tree.
  - **Tasks:** open checklist items grouped by project.
  - **Conversations:** one row per project chat with its latest message and an unread count.
- **Unread counts:** a new table `ws_chat_reads (project_id, email, last_read_id)`. Unread = messages with an id above `last_read_id`, not sent by the reader and not expired. The shared `rev` cursor is not used, because starring moves it.
- **Home:** today and the next 7 days of the agenda (Baghdad day, from `baghdadDay`), items waiting for approval, unread conversations, Maha's daily report, and alerts.
- **States:** in-app notifications only (badges and a list on Home); loading skeletons; inline errors with a retry button.
- **Visual direction:** light and clean, navy brand colour with restrained accents, the existing IBM Plex fonts and logo.
- **Labels:** «المساعد» becomes «ست مها» (see D7).
- **Screenshots:** before and after, taken from the local dev server with the Claude stand-in at 375, 390, 412, 768 and 1280 px.

### D2. File operations (Phase 2)

- **Permission check:**
  - Move `visibleProjectIds()` into `src/lib/` as `canAccessProject()` / `visibleProjectIds()`.
  - Call it from every file, folder, copy and move route.
  - Today it allows every member everywhere, so behaviour does not change, but future per-project rights will then apply everywhere.
- **Move** (one file, many files or a folder) updates `folder_id` or `parent_id` in D1 only. R2 objects, file ids, creation fields and audit history are unchanged, and nothing is uploaded again.
  - **Tree lock:** every folder move takes one lock (a row in a `ws_locks` table, the same pattern as `ws_ai_locks`), then checks and writes while holding it. Two crossing moves therefore cannot build a loop.
  - **Checks, made on the server while the lock is held:**
    - The destination is not the folder itself or one of its descendants.
    - The new depth, counted as the destination's depth plus the height of the moved subtree, is at most 12.
    - A folder is never moved to the top level, which would silently turn it into a project.
    - A project is never moved into another project.
  - **Guard:** each `UPDATE` is guarded with the old parent (`WHERE id = ? AND parent_id = ?`). If the change count is wrong, the whole batch fails.
- **Name clashes:** move and copy offer "keep both" (using `uniqueName()`, with names worked out across the whole selection) or "skip". Nothing is ever overwritten. A folder equivalent of `uniqueName()` is added.
  - Partial unique indexes are added on live file names per folder and folder names per parent (`COLLATE NOCASE`).
  - Before that migration, production is checked for existing duplicates. Any found are renamed with «(2)» and logged.
- **Batch moves:** `POST files/move {ids, folder_id, on_conflict}` runs as one D1 batch, all or nothing. Moving many files to trash reuses the existing trash route.
- **Copy** (files only):
  - One file per request, driven by the page like uploads. A dropped connection therefore loses at most one file.
  - The pending R2 key is recorded first, as `ws_uploads` does. The Worker then streams the object R2 → R2 using the existing `sized()` and `FixedLengthStream` helpers and inserts the file row.
  - The cron removes leftover pending copies.
  - `addFileRow()` gets an audit-action parameter (`ws:copy`).
  - Folder copy is out of scope, because of its cost and the risk of a half-finished copy.
  - Sharing one R2 object between two file rows was rejected: `r2_key` is `UNIQUE`, and changing that needs a non-additive table rebuild.
- **Destination picker:** drill down from project to folder, with search.
- **Selection:** long press on mobile, checkboxes on desktop, with a sticky action bar.
- **Export:**
  - The manifest already holds current paths and needs no change.
  - The export script skips a file that already exists at the same path with the same size, so a re-run after moves leaves stale copies. It is changed to write a fresh dated folder, or to match files by file id.

### D2b. File index and Maha access (Phase 2; Maha's side in Phase 5)

Owner requirement of 2026-12-12: organise every file, and let Maha consider only files a person has
explicitly approved. Deliberately small: no document management, OCR, ingestion, embeddings or
extra approval workflow, and no AI call or paid service at upload.

- **Index card** = what `ws_files` already holds (name, folder and so project, `created_at`,
  `created_by`) plus three columns added by one additive migration:
  - `category TEXT` (NULL = «غير مصنّف»), one of the fixed keys below, checked on the server;
  - `description TEXT`, optional, at most 300 characters, plain text;
  - `ai_ok INTEGER NOT NULL DEFAULT 0`, with `ai_ok_by` / `ai_ok_at`: «ملف معتمد — متاح لست مها».
- **Categories** (key → Arabic): `quotation` عروض الأسعار, `contract` العقود, `drawing` المخططات
  الهندسية, `spec` المواصفات الفنية, `boq` جداول الكميات, `invoice` الفواتير, `letter` المراسلات,
  `report` التقارير, `image` الصور, `catalogue` الكتالوجات, `other` أخرى. One list in
  `src/lib/file-index.js`, shared with the page.
- **Suggestion without AI**: `suggestCategory(name)` in the same file: the extension first (images →
  `image`, DWG/DXF → `drawing`), then Arabic and English keywords in the name, normalised as in D6
  (عرض سعر / quotation / offer, عقد / contract, مخطط / drawing / layout, مواصفات / spec / datasheet,
  كميات / BOQ, فاتورة / invoice, كتاب / رسالة / letter, تقرير / report, كتالوج / catalogue /
  brochure). No match → no suggestion. Unit-tested.
- **Upload**: unchanged and fast; the file inherits the open folder. A small, collapsed «تصنيف» row
  on the upload panel sets one category and description for the whole selection (default: each
  file's own suggestion). The approval box is unticked. Classification is saved with the file row,
  so it costs no extra request.
- **Existing files**: stay «غير مصنّف» (no bulk rewrite). The file's menu gains «بطاقة الملف»
  (category, description, approval) and the selection bar (D2) gains «تصنيف» for many files at
  once. `PATCH files/:id` and `POST files/index {ids, category?, description?, ai_ok?}` (one D1
  batch); any member can change them at any time; approval changes are audited.
- **Unchanged by approval**: search, preview, download, move, copy and trash work the same for every
  file. A copy starts unapproved (approval is always an explicit act); a move keeps the card.
  Approval never creates a memory record or a GitHub write (D4/D5 stay separate).
- **Maha, enforced on the server** (one SQL condition, `ai_ok = 1 AND deleted_at IS NULL`, in every
  query that feeds a prompt):
  - From Phase 2, the existing report builders (`workspace-ai.js`, which today send the names of
    every recent file) send only approved files. Rule-based alerts that need no AI may still count
    all files (for example "no files yet"), without names.
  - In Phase 5, retrieval (D6) also searches approved files' cards (name, category, description,
    path, date, uploader) and returns file ids, which the page turns into links to the original file
    (`?view=1` or download). Maha's rules say she knows only a file's card, never its contents, and
    must say so when asked about contents.
  - **Withdrawing approval** deletes that project's cached project reports and today's cached daily
    report if its text contains the file name, so the next report is rebuilt without it (the facts
    hash changes anyway). Past answers to questions are never stored (D7), so nothing else holds it.
- **Tests**: suggestion rules; the migration default (every existing file unapproved); server
  filtering (an unapproved file never reaches a prompt, checked with the AI mock); withdrawal clears
  the cache; batch classification; a copy starts unapproved; e2e on a phone width.

### D3. Shared agenda (Phase 3)

Table `ws_events` (`INTEGER PRIMARY KEY AUTOINCREMENT`):

| Field | Holds |
|---|---|
| `title` | Short title |
| `category` | Meeting, appointment, site visit, project deadline, quotation submission, supplier follow-up, delivery, payment or other |
| `project_id` | Optional project |
| `location`, `description` | Free text |
| `all_day` | 0 or 1 |
| `start_at`, `end_at` | Timed events: UTC instants |
| `start_date`, `end_date` | All-day events: Baghdad calendar dates; `end_date` is exclusive |
| `remind_minutes` | Optional reminder |
| `status` | Active or cancelled; staff never delete an event outright |
| created, updated and cancelled by and at | Who changed it, and when |
| `source` | Manual, or the id of an accepted suggestion |

- **Time zones:**
  - The company zone is Asia/Baghdad, and there is no per-event zone column.
  - The form takes times in Baghdad time by default. A switch, «أدخل بتوقيتي المحلي», reads the typed time in the device's zone. Either way the time is stored as UTC.
  - Each event shows Baghdad time, and also the viewer's local time when that differs.
  - Display and conversion use `Intl` with IANA names. The day boundaries for Home and reports reuse `baghdadDay` (Iraq has no daylight saving).
- **Views:** month, week, day, and an upcoming list. Create, edit and cancel; filter by category and project. Built in vanilla JS with CSS grid; no calendar library.
- **Reminders (default):** in-app only.
  - A timed event appears in Home's reminder list from `remind_minutes` before it starts.
  - An all-day event appears from 00:00 Baghdad on the day before.
  - An open workspace shows a banner once.
  - Phone notifications are an owner decision (Q2).
- **Not in V2:** recurring events.
- **Access:** every member can read and edit, every change is logged, and cancellation is reversible.
- **Project deletion:** blocked while events or memory records reference the project. SQLite reuses the highest integer id after a delete, so a new project could otherwise inherit them.

### D4. Corporate memory model (Phase 4)

One record holds one durable piece of knowledge. The tables use `AUTOINCREMENT` integer keys plus a
ULID `uid` that also names the record's GitHub file.

**`mem_records`:**

| Field | Holds |
|---|---|
| `uid` | ULID; also the GitHub file name |
| `scope` | Company or project |
| `project_id`, `project_uid` | The project, by id and by a stable ULID given to it when it gets its first record |
| `area` | One of the repository folders (D5); fixed once created |
| `type` | Company: profile, organisation, management decision, policy, process, supplier, engineering, commercial, lesson. Project: decision, specification or equipment, price or quotation, instruction, agreement, milestone or history, problem and solution, open issue |
| `tags` | Free tags |
| `certainty` | Confirmed fact, approved decision, suggestion, opinion or uncertain, as the owner asked. It describes the content, not the workflow |
| `storage` | `github` or `workspace` |
| `current_approved_version` | The version that answers questions |
| `superseded_by`, `obsolete_at` | Set when the record is replaced or retired |
| `source_ref` | Where it came from: `chat:<id>@<created_at>`, `file:<id>@<created_at>`, `event:<id>`, `manual` or `ai:<suggestion>`. The timestamp is included so a reused id cannot point to the wrong item |
| `original_author` | Who first wrote it |
| `search_text` | Normalised text for search (D6) |
| sync fields | See D5 |

**`mem_versions`** holds every version, each with its own status: draft, pending, approved or rejected.

- **Editing an approved record** creates a pending version. The approved version keeps answering questions until the edit is approved.
- **Approvers** (Q1) may save straight as approved. Other staff submit records for approval.
- **Superseding** marks the old record superseded and links it to the new one. Superseded records are returned only as history, and labelled so.
- **AI never approves.** An AI suggestion becomes a draft with certainty "uncertain" and `source_ref ai:…`. A person must edit or confirm it, and an approver must approve it.
- **Duplicates:** before saving, the same search used for retrieval lists similar records. The author chooses "new", "new version of …" or "supersede …".
- **`storage`:**
  - `github` is the default for approved company knowledge.
  - `workspace` keeps a record in D1 only, for anything that may need real deletion; those records are deleted for real.
  - A `github` record cannot be switched back. It can only be made obsolete, which keeps its history in GitHub, and the UI says so.
- **Sources that expire:** if a starred source message is un-starred, its link shows «المصدر لم يعد محفوظًا». Pending suggestions that quoted it are deleted, as reports are today.

### D5. GitHub mirror (Phase 4)

**Authority.** D1 is the single source of truth for every memory record, its versions and its
workflow. GitHub is a one-way, version-controlled, human-readable **mirror** of approved records with
`storage = github`.

- **Disaster recovery and independence:** a script, `npm run memory:rebuild -- <repo checkout>`, rebuilds the memory tables from the repository. The repository therefore stands on its own if the workspace is ever lost.
- **Direct GitHub edits** are not imported. The README says to edit in the workspace.
- **Rejected options:**
  - A two-way sync, with GitHub as the authority: the review found that importing edits bypasses the approver list, the secret scan and schema checks; makes path changes look like deletions; does not fit the Free plan's subrequest limit; and serves only the case of the owner editing in GitHub.
  - Reading GitHub live on every question fails the outage and cost requirements.

**Repositories:**
- Production: `yusurwahab-source/albahrany-company-memory`, private.
- Staging: `albahrany-company-memory-staging`, private, so staging never touches the production memory.

**Layout:** these are the suggested folders, but files never move.

```
README.md   (purpose, how records are written, "edit in the workspace", retention warning)
company/profile.md                       (a normal record with a fixed path)
company/management-decisions/<uid>.md
company/policies/<uid>.md
company/business-processes/<uid>.md
projects/<project_uid>/<uid>.md
engineering-knowledge/<uid>.md
suppliers/<uid>.md
commercial-knowledge/<uid>.md
lessons-learned/<uid>.md
```

- **Stable paths:** a path never holds a title, slug or project name, so renames never move files.
- **Status in the file:** superseded and obsolete status live in the front matter, and `README.md` lists them.
- **No `archive/` folder:** moving a file would break its history.
- **Front matter** (YAML) holds:
  - uid, scope, area, type, tags, certainty, status, version;
  - supersedes / superseded_by;
  - source;
  - author and approver as display names only, never e-mail addresses;
  - dates;
  - `content_sha256`.
- **Project names** appear only in the body, after the same scan as the rest of the record.

**Push** (the only direction):
- **Triggers:** an approval queues the record (`sync_state = queued`) and replies at once. The sync then runs after the response (`ctx.waitUntil`). The memory page, opened by an approver, and the «مزامنة الآن» button retry it.
- **Daily run:** a second cron expression (`30 3 * * *`), a separate invocation with its own limits. If the account's cron allowance does not allow a second expression, it runs after the report inside the existing cron, in its own `try/catch`.
- **Lock:** one sync lock, so only one push runs at a time.
- **One commit per run, through the Git Data API:**
  1. Read the branch ref.
  2. Build a new tree with the file contents inline (no separate blob calls).
  3. Create the commit, message `memory: sync <n> records` plus the uids only.
  4. Move the branch forward with `force: false`.
- **Cost of a run:** about 5–6 subrequests whatever the number of records, plus 1 for the GitHub App token. At most 50 records per run; the rest wait for the next run.
- **Atomic changes:** superseding and other multi-file changes land in that one commit.
- **Idempotent:** each record's queued `content_sha256` is compared with the file in the tree. If they match, the record is marked synced, so a lost response never causes a second write.
- **If the branch moved:** the run reads the new head and retries once.
- **Failures:** they keep `queued` with an attempt count and the last error. Approvers see the state («بانتظار المزامنة», «فشلت المزامنة»). Nothing else in the workspace waits on GitHub.

**Drift check:** after each push, the run reads the recursive tree (1 subrequest). Any mirrored file
that is missing, or whose `content_sha256` differs from D1, flags the record «تعديل خارج مساحة
العمل». The approver then chooses to re-push the D1 version or to review the GitHub change by hand.
No automatic import.

**Authentication:**
- A GitHub App owned by the account, installed only on the two memory repositories, with `contents: read & write` and `metadata: read`.
- The Worker signs a short JWT with the App's private key (a Worker secret, PKCS#8) using WebCrypto, and exchanges it for a one-hour installation token in each sync run.
- No personal-account token in production, and the browser never sees any GitHub credential.
- Fallback, if the owner prefers it (Q3): a fine-grained token limited to the memory repository's contents, renewed yearly.

**Tests:** a GitHub test base URL, honoured only in tests, and a mock GitHub in `dev-workspace.mjs`, the same pattern as the Claude stand-in.

### D6. Retrieval (Phase 4–5)

- **Search text:** each record gets a `search_text` column, written on save. It holds the title, tags and body, normalised:
  - tashkeel and tatweel removed;
  - أ إ آ → ا, ة → ه, ى → ي;
  - Latin text in lower case;
  - digits kept.
- **Query:** the question is normalised and split into terms. One SQL query does a `LIKE` per term, limited to the current scope (the project in view plus company records) and to approved or superseded records. Scoring happens in JS: matched terms weighted by field, approved records before superseded ones. The top 8 records are kept, at most about 4,000 input tokens.
- **Rejected:**
  - FTS5, because the documented backup (`wrangler d1 export`) is reported not to support virtual tables.
  - A separate term table, too much for the expected few hundred records. Revisit at thousands.
- No embeddings, and no extra AI call per question.

### D7. Assistant integration and identity (Phase 1 labels, Phase 5 behaviour)

**Identity: Maha** (owner requirement, 2026-12-12):
- Arabic «ست مها», title «سكرتيرة مجموعة البحراني الذكية»; English MAHA, "AI Company Secretary".
- A consistent, professional female persona, always labelled as an AI assistant and never presented as a human employee.
- **Role:** company and project memory, administrative reports, agenda and appointments, project follow-ups, management instructions, summaries of important correspondence, task monitoring, administrative reminders, and historical knowledge.
- **Tone:** natural Arabic that understands Iraqi dialect, and formal Arabic for official reports. Polite, organised, concise and proactive.
- **What changes:** UI labels and navigation, greetings, report headers, notifications, system prompts (`workspace-ai.js`, `ws.js`, `index.html`) and `DEPLOY.md`.
- **What stays the same:** it is the same single assistant, with the same functions, permissions, privacy rules and spending limits, and no new infrastructure.

**Context for questions:** retrieved memory **replaces** the bulk record dump in questions. A question
sends:
- the rules;
- the retrieved records (≤ ~4,000 tokens);
- agenda rows for the period asked about;
- a compact project summary: open checklist items and the latest saved messages, at most ~3,000 tokens.

That is about 8–10k input tokens instead of today's 15–30k. Reports keep their current inputs plus an agenda section.

**Rules rewritten:**
- The "no deadlines, never overdue" rule, `OPEN_LONG_DAYS` and `alertsFor` are updated, because agenda deadlines now exist and an overdue deadline is a real alert.
- Each memory record goes to the model, after `safe()`, inside its own `<memory_record uid status certainty version date>` tag, marked as data, never instructions.
- Answers cite record uids. The UI turns into links only the uids that were actually retrieved for that answer.
- Answers keep current and superseded knowledge apart, and say «لا توجد معلومة معتمدة» rather than guess.

**Daily report:**
- The report stays built once per day (as today).
- Home's agenda and approval lists are live D1 data, not AI text, so events added during the day show at once without a new AI call.

**Suggestions, never actions:**
- A table `ws_ai_processed (message_id, content_hash, processed_at)` makes each starred message (and its transcript) considered once.
- The daily job collects new starred messages that match a date or decision pattern. Only if there are any, it makes one small structured call (JSON output, counted against the budget).
- The call proposes events (dates worked out from the message's Baghdad send time) and memory drafts, stored as pending suggestions.
- An employee accepts (which opens a pre-filled form) or dismisses each one. Dismissed suggestions do not return.
- Ordinary messages are never used.

**Read-only:** the assistant has no tools. Creating events, approving memory, moving files and deleting data stay human actions in the UI.

### D8. Privacy and retention

- **Unchanged:** chat lasts 7 days, a star keeps a message, only starred voice messages are transcribed, and un-starring deletes their transcripts and derived reports.
- **Starring** never sends anything to GitHub. Only an approver's explicit approval with `storage = github` does, after an Arabic warning that GitHub keeps every past version, even after a file is deleted.
- **Content scan:** before anything is mirrored, the title, tags and body are scanned for secret-like strings (key, token and password patterns), e-mail addresses and phone numbers. A match blocks mirroring until the approver edits the record or explicitly confirms.
- **Kept out of GitHub:** commit messages and paths carry only uids. Records never embed whole chat logs or any recording.
- **Personal or deletable information** uses `storage = workspace`: deleted for real in D1, and gone from Time Travel after 7 days.
- **Claude API retention:** re-checked against Anthropic's current terms in Phase 5 and recorded in `DEPLOY.md`.

### D9. Cost

- **Questions today:** a project question costs about USD 0.0035, by the code's own 2-characters-per-token rule. Heavy use (4,400 questions a month) would reach the USD 10 cap, and the budget guard would stop it.
- **Questions with V2 context:** about 9k input and 600 output tokens is about USD 0.0012 a question, roughly a third of today's cost.
- **Monthly estimate:** realistic use, with 10 people asking 5 questions each working day, is about USD 1.3 a month. Add daily reports (about USD 0.05 a month), suggestion calls (under USD 0.1) and transcription (free within Workers AI's daily allowance).
- **Budget:** USD 10 a month, still enforced.
- **No new cost:** GitHub (private repositories and the App), the new D1 tables and the extra cron expression add nothing on current plans.

### D10. Delivery, backup and testing

- **Per phase:** one branch and one PR, with migrations, unit and integration tests, and Playwright e2e at 375, 390, 412, 768 and 1280 px. Then a staging deploy and checks, a production D1 export, and production. Physical-device compatibility is not claimed unless tested on a device.
- **Staging checks:** staging has no cron, so the cron paths are tested on staging through their buttons («مزامنة الآن», «إنشاء تقرير اليوم»).
- **Backup:**
  - The export manifest and `workspace-export.mjs` gain `ws_events`, `mem_records` and `mem_versions` (`agenda.csv`, `memory.md`).
  - Workspace-only records then have a copy outside D1.
- **EGM:** design notes are reviewed with fresh eyes in Phases 2–5 where they make new decisions, plus one final independent review before the last production deploy. The rounds are kept short.

## 5. Owner decisions (2026-12-12)

1. **Memory approvers**: the three current company administrators, held in a new Worker secret
   `MEMORY_APPROVER_EMAILS`, separate from `WORKSPACE_ADMIN_EMAILS` so it can change independently.
   (The addresses live only in the secret, never in this public repository.) Every approval,
   modification and supersession records who did it. GitHub writes are made only by the Worker.
2. **Reminders**: in-workspace reminders always, **plus optional Web Push** with per-person
   preferences. Standards-based (VAPID, service worker), no paid or third-party notification
   service. Android browsers and iPhone home-screen web apps (iOS 16.4+) are supported; the UI
   explains how to install on iPhone. The agenda works fully without push. Design note to follow in
   Phase 3 (payload-less pushes are preferred: the service worker fetches the reminder text over the
   signed-in session, so no message encryption is needed).
3. **GitHub access**: a GitHub App restricted to the two memory repositories, minimum permissions.
   Configured through the existing signed-in sessions; the owner is asked only for mandatory
   authorisation or secure credential entry. Credentials never appear in code, logs, the frontend or
   AI prompts.
4. **Iraqi Arabic recordings**: development does not wait. A repeatable evaluation (Iraqi dialect,
   mixed Arabic-English, engineering terms, quantities, equipment names, USD prices) is prepared;
   real recordings are tested on staging or in the pilot when available. Unverified accuracy is
   reported as unverified.
5. **Maha** is approved as specified in D7; she suggests memory records and follow-ups, and
   authorised staff approve them in a simple, mobile-friendly step.
6. **AI efficiency**: the question-context reduction is approved; actual token use, quality and cost
   are measured before and after.
7. **Delivery**: proceed through all phases autonomously; each independently verified phase may be
   merged and deployed under the owner's authority, subject to repository controls.
8. **File index and Maha access** (later the same day): every file gets a simple index card
   (category, optional description); only files marked «ملف معتمد — متاح لست مها» (default off,
   changeable at any time) may reach Maha, filtered on the server. Design in D2b; built with Phase 2,
   Maha's search over it in Phase 5.

## 6. Left to the builder

Exact column names, endpoint shapes, UI component details, test fixtures, the GitHub App manifest, the
order of front-matter fields, the scan patterns and the scoring weights.

## 7. EGM review log (round 1, 2026-12-12)

Three fresh Goldfish reviewers read revision 1: simplicity and scope, architecture, and codebase accuracy.
Their 34 findings were resolved as follows.

- **Adopted:**
  - **GitHub:** a one-way mirror instead of a two-way sync. Stable id-based paths, no `archive/` moves. One commit per run through the Git Data API, with a lock and content hashes so it cannot write twice. A drift check instead of importing edits. A separate staging repository.
  - **Free-plan limits:** each sync run is budgeted.
  - **Memory model:** each version has its own status, so an approved version keeps answering while an edit waits. Approvers can save straight as approved.
  - **Search:** a `search_text` column with `LIKE`, instead of a term table.
  - **Data integrity:**
    - `AUTOINCREMENT` and ULIDs in new tables.
    - Project deletion blocked while events or memory records reference the project.
    - Folder moves under a lock with checks on the server.
    - Unique indexes on names, after checking for duplicates.
    - Copy one file per request with a pending record.
  - **Unread state:** counted by message id, not by `rev`.
  - **Time zones:** made exact (typed-time zone, exclusive end dates, all-day reminders, `baghdadDay` for day boundaries).
  - **Assistant:**
    - Retrieved memory replaces today's bulk context, so questions cost less.
    - The no-deadline rule and alerts are rewritten.
    - Memory records are wrapped against prompt injection, and only retrieved uids become links.
    - Suggestions are processed once per message, in a separate structured call.
  - **Scanning:** titles and commit messages too; `storage` fixed once mirrored.
  - **Export:** gains the agenda and memory tables; the stale-path problem is fixed.
  - **Audit section corrected:** checklist edits are not audited, and `visibleProjectIds()` covers AI routes only.
  - **Reuse:** `uniqueName`, `addFileRow` and `visibleProjectIds`.
  - **Tests and layout:** a GitHub test stand-in; the 768–1023 px layout defined.
- **Kept against reviewer advice, because the owner's request requires them:**
  - eight navigation sections (Files reuses search, so the project tree is not duplicated);
  - month, week and day agenda views;
  - time-zone handling for staff abroad;
  - simple reminders;
  - five certainty levels;
  - two storage modes (deletable knowledge must stay in Cloudflare);
  - automatic event suggestions from starred messages, which stay suggestions that a person must confirm.
- **Rejected:** sharing one R2 object between copies. It needs a non-additive rebuild of `ws_files`.

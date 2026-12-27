# Deploy, DNS and rollback

The Worker `albahrany-website` serves the site on Cloudflare. GitHub Pages (from `main`) stays
configured as the fallback host. Nothing here may touch other projects in the same Cloudflare account.

## Resources (one Cloudflare account, isolated by name)

The account also holds an unrelated D1 database and R2 bucket both named `albahrany-media` (another project,
created 2026-11-27). They are not part of this website: never bind, change or delete them.

| What | Production | Staging |
|---|---|---|
| Worker | `albahrany-website` (custom domains `albahranygroup.com`, `www.albahranygroup.com`; workers.dev off) | `albahrany-website-staging` (workers.dev) |
| D1 | `albahrany-db` | `albahrany-db-staging` |
| R2, public blog images | `albahrany-website-media` | `albahrany-website-media-staging` |
| R2, private attachments | `albahrany-private-files` | `albahrany-private-files-staging` |
| Access app | `/admin`, `/api/admin` on both hostnames | `/admin`, `/api/admin` on the workers.dev host |
| R2, staff workspace files | `albahrany-workspace-files` | `albahrany-workspace-files-staging` |
| Access app, workspace | `/workspace`, `/api/workspace` on both hostnames | same paths on the workers.dev host |
| Turnstile | widget `albahrany-website` (site key in `assets/form-config.js`) | not used (server skips it outside production) |

Secrets (`wrangler secret put NAME [--env staging]`), never in the repo:
`HASH_SALT`, `TURNSTILE_SECRET` (production only), `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`),
`ACCESS_AUD` (the Access application's AUD tag), `ADMIN_EMAILS` (comma-separated),
`WORKSPACE_AUD` (AUD tag of the workspace's Access application; set 2026-12-12 in both environments),
(`ANTHROPIC_API_KEY` on the website Worker belonged to the former assistant and is no longer read; the
company brain has its own key on its own Worker.)

## Live state (went live 2026-12-05)

- Zone `albahranygroup.com`: Free plan, **Active**, nameservers `faye.ns.cloudflare.com` and
  `hasslo.ns.cloudflare.com` (set at Namecheap; registrar, owner, renewal and transfer lock unchanged).
  SSL/TLS **Full (strict)**, **Always Use HTTPS** on, DNSSEC off, Email Routing off.
- D1 ids are in `wrangler.jsonc`. Access apps: "Albahrany admin (production)" (4 destinations:
  `/admin` and `/api/admin` on the apex and `www`) and "Albahrany admin (staging)", both using the
  reusable policy "Albahrany admin (owner)". Login method: the account's existing identity provider.
- Staging URL: `https://albahrany-website-staging.yusur-wahab.workers.dev` (separate data, no Turnstile).
- Check what is live: `npx wrangler deployments list` (production) and `--env staging`.
- All five production secrets are set (`TURNSTILE_SECRET` on 2026-12-05). A live request with a PDF
  (`AB-2026-0001`) was saved, downloaded from the dashboard (`private, no-store`; no public URL) and then
  deleted with its R2 object, so the first real request is `AB-2026-0002`. The audit log keeps the test entries.
- Without a Turnstile token (or without the secret) the server refuses the request (403) and the form shows
  its fallback (send by WhatsApp or email); nothing is saved.
- There is no delete button for requests in the dashboard. To remove one (for example a test), delete its R2
  objects (`npx wrangler r2 object delete albahrany-private-files/<r2_key> --remote`, keys in `request_files`),
  then its rows in `request_notes`, `request_files` and `requests`.

## Release (every future change)

1. Edit on a branch, never on `main`. Pages: edit `_build/`, never the generated `*.html`.
2. Build and test locally:
   ```bash
   npm ci
   npm run build                       # build check + admin bundle; must say "no problems found"
   npm test && npm run test:integration
   ```
   On Windows, `python3` must be a real Python 3 (not the Microsoft Store stub).
3. Database changes: add a new numbered file in `_worker/migrations/` (never edit an applied one), then
   `npx wrangler d1 migrations apply albahrany-db-staging --env staging --remote`.
4. `npm run deploy:staging` and test the staging URL (form, dashboard, blog).
5. Back up production first (see Backup), then
   `npx wrangler d1 migrations apply albahrany-db --remote` if there is a migration. Ensure it is compatible
   with the currently deployed Worker before applying it.
6. With the owner's approval, merge the tested branch into `main`. Since 2026-12-24 the existing production
   Worker is connected to `yusurwahab-source/Albahrany-site5` via Cloudflare Workers Builds: `main` only,
   `npm run build`, then `npx wrangler deploy`, with preview builds disabled. The merge triggers production
   deployment and keeps the GitHub Pages fallback in sync. Do not separately deploy production before the
   merge; the manual `npm run deploy` path is for an approved recovery when the Git build is unavailable.
7. Check the Cloudflare build/deployment result and note its version ID and commit SHA. Check the live site
   (home in 3 languages, `/sitemap.xml`, form, `/admin/`), and roll back if a release regresses production.

### Blog and Google indexing checks

The Worker adds published articles and nonempty blog category archives to `/sitemap.xml` at request time.
Check the Arabic archive and categories on the production hostname, not just the static sitemap file.
Empty language archives/categories intentionally remain `noindex` and are excluded from sitemap and archive
`hreflang` until they have equivalent published content. Do not publish placeholder translations or remove
those protections to inflate indexed counts. In Search Console, submit the sitemap and request inspection
of affected indexable URLs after verifying the live deployment; Google decides when to crawl/index.

Setting a secret: run `npx wrangler secret put NAME [--env staging]` and paste the value at the prompt.
When piping a value, use `printf '%s' "$VALUE" | npx wrangler secret put NAME` in bash: a PowerShell pipe
adds a line ending, which breaks the Access check (`ACCESS_TEAM_DOMAIN` must match exactly).

Seeding the 12 article drafts (idempotent, drafts only):
`npm run seed:sql > /tmp/seed.sql && npx wrangler d1 execute albahrany-db --remote --file /tmp/seed.sql`

## Staff workspace (`/workspace/`, added 2026-12-12)

Temporary internal file space for the staff until the company's own system replaces it: project folders,
files of any type (up to 2 GB each; above 20 MB they are sent in 20 MB parts, so a dropped connection
only repeats one part) and one checklist per project. Arabic, mobile first. Code: `_worker/workspace/`
(UI, packed into the Worker by `scripts/build-admin.mjs`), `_worker/src/api/workspace.js` (API),
migration `0002_workspace.sql`, tests `_worker/test/integration/workspace.test.mjs`.

- **Sign-in**: Access apps "Albahrany workspace (production)" and "(staging)", login method **One-time PIN
  only** (a code sent by email), session 7 days, reusable policy **"Albahrany workspace (staff)"**. The
  Worker verifies the token against `WORKSPACE_AUD`; a valid token for this app is the permission, so the
  policy is the one list of who may enter. Administrator (trash, restore, permanent delete, project
  delete, export) = also in the secret `WORKSPACE_ADMIN_EMAILS` (comma-separated), which is separate from
  the site dashboard's `ADMIN_EMAILS`. Since 2026-12-12 every account in the staff policy is a workspace
  administrator; only the owner is a site dashboard administrator.
  Change the list: `npx wrangler secret put WORKSPACE_ADMIN_EMAILS` (and `--env staging`).
- **Add or remove an employee**: Zero Trust → Access controls → Policies → "Albahrany workspace (staff)"
  → Edit → Include → Emails: add or remove the address → Save. To cut off someone at once, also revoke
  their session (Zero Trust → My Team → Users → the user → Revoke session).
- **Login methods of other apps**: One-time PIN was added to the Zero Trust organisation on 2026-12-12 for
  the workspace only. Every other Access app in the account (both Albahrany admin apps, App Launcher, the
  media platform apps, GIN CASH `admin`) was pinned to its existing "Cloudflare" login, so their sign-in
  is unchanged. A new Access app must choose its login method explicitly.
- **Deleting**: employees move files to the trash; only the administrator restores or deletes them for good
  (menu → سلة المحذوفات). Folders can be deleted only when empty; projects only by the administrator.
- **Project chat** (tab المحادثة, added 2026-12-12, migration `0003_workspace_chat.sql`, code
  `src/api/workspace-chat.js`): text-only group chat per project. The page asks the Worker for changes
  only (`?after=<cursor>`), every 3 s while someone is active, 8 s after a quiet minute, 20 s after five,
  and not at all while the chat tab is closed or the phone/tab is in the background. Ordinary messages
  expire **7 days** after sending (`CHAT_RETENTION_DAYS`): they are hidden at once and deleted from D1
  during the next message sent; no scheduled job. A message marked important (star) has no expiry and
  is kept until someone unmarks it; unmarking gives it a fresh 7 days. A project that still has saved
  messages cannot be deleted. Saved messages are in the export (`important-messages.md` / `.csv`, and
  `important_messages` in the manifest); ordinary ones are not, by design.
- **Voice messages** (added 2026-12-12, migration `0005_workspace_voice.sql`, code `src/api/workspace-chat.js`,
  `src/lib/audio.js`, UI in `workspace/ws.js` section "voice messages"): the microphone button in the chat
  records up to **60 s** (stops by itself; delete or send). The browser's own recorder makes WebM/Opus at
  24 kbit/s mono (about **160 KB per minute**; measured 158 KB for 60 s of speech) on Chrome, Android, Edge,
  Firefox and Safari 18.4+, and MP4/AAC on older iPhones (larger, about 0.7 MB per minute). Stored as sent,
  never converted. The Worker checks the format from the file's own bytes, reads the length from the file
  (WebM blocks, MP4 header or fragments), and refuses over 61.5 s, over 512 KB (WebM) / 1.5 MB (MP4), or
  anything else. A retried upload with the same message id (`cid`) is stored once. A voice message is an
  ordinary chat row (empty text, `audio_*` columns): same 7 days, same star. Recordings are private in the
  `WS` bucket and played through `/api/workspace/chat/<id>/audio` (signed-in staff only, range requests),
  downloaded only when someone presses play (browser's private cache: 1 hour). **Cleanup**: ordinary recordings are
  under `chat-voice/<project>/`; they are deleted when their expired row is removed (next message sent, or
  the daily 06:00 tidy-up), with their project, and in any case by the bucket lifecycle rule **`chat-voice-8-days`** (prefix
  `chat-voice/`, 8 days) on `albahrany-workspace-files` and `-staging`, so they go even if nobody uses the
  chat. Starring moves a recording to `chat-kept/` (no rule), unstarring moves it back (new 8 days). If a
  bucket is ever recreated, add the rule again:
  `npx wrangler r2 bucket lifecycle add albahrany-workspace-files chat-voice-8-days chat-voice/ --expire-days 8`.
  The workspace page is the only one allowed to use the microphone (`Permissions-Policy: microphone=(self)`).
- **File preview** (added 2026-12-12): tapping a PDF opens it in the browser's own PDF viewer in a new tab;
  photos (jpg, png, webp, gif, heic) and videos (mp4, mov, webm) open in a full-screen viewer in the page.
  Both use the same private address with `?view=1`, which the Worker sends inline only for that list of
  types (type taken from the file name, `nosniff`, sandboxed except PDF, kept in the browser's private
  cache for an hour); every other type, and every plain download, stays an attachment. No copies, no
  conversion, no outside viewer. Word, Excel and DWG stay download-only (a browser renderer would mean a
  1 MB+ library or an outside service). Each preview is logged as `ws:view` in `audit_log`.
- **Sections (Workspace V2 Phase 1, added 2026-12-12; design `docs/workspace-v2/concepts_brief.md`)**:
  Home (`#/`, redesigned 2026-12-27: a street with one building per project, whose lit windows are its
  finished checklist items; the brain and its team; counts; alerts; agenda; unread conversations and open
  tasks), Projects (`#/projects`, the same buildings as cards), Files (`#/files`:
  search and the 20 newest files), Tasks (`#/tasks`: open checklist items of every project, tick to
  finish) and Conversations (`#/chats`: latest message and unread count per project). Pictures are drawn
  by `workspace/ws-art.js` from the data; there are no image files.
  Phones: a bottom bar (Home, Projects, Agenda, Conversations, «المزيد» for Files, Tasks, Memory, phone
  notifications, trash, export, logout; for people the brain knows «العقل» takes the place of
  Conversations, which moves to «المزيد»), hidden
  inside a project chat; «المزيد» carries the unread count while Conversations is inside it; 768–1023 px: an icon rail; 1024 px and up: a rail with labels.
  Data: `GET /api/workspace/overview` (one call, read-only) and `GET files/recent`. Unread counts come
  from `ws_chat_reads` (migration `0007_workspace_reads.sql`): per person and project, the last message
  id they have seen (sent by the chat tab while it is visible, at most every 5 s); unread = live
  messages above it that someone else sent. No message content; deleted with the project.
  Memory appears in the navigation when Phase 4 ships.
- **Files: move, copy, index card (Workspace V2 Phase 2, brief D2 and D2b; migration
  `0008_workspace_files_v2.sql`)**:
  - «تحديد ملفات» (or a long press on a phone) selects files; the bar moves, copies, classifies or
    deletes them. A folder's menu has «نقل المجلد». The destination picker lists every project and
    folder, with search.
  - Moves change D1 rows only (`POST files/move`, up to 50 per request, all or nothing;
    `POST folders/:id/move`, one lock in `ws_locks`, never into itself, never to the top level, depth
    limit kept). R2 objects, file ids and upload details stay. Copies stream R2 → R2, one file per
    request (`POST files/:id/copy`); an unfinished copy is recorded in `ws_copies` and removed by the
    daily tidy-up. Name clashes are never overwritten: the page asks «الاحتفاظ بالاثنين» (numbered
    name) or «تخطي». Unique indexes on live file names per folder and folder names per parent back
    this up (production and staging had no duplicates on 2026-12-12).
  - **Index card**: `category` (11 fixed keys, `src/lib/file-index.js`; suggested from the file name
    by simple rules, no AI), optional `description` (300 characters, searchable). `ai_ok` (approval for
    the former assistant) is still stored and accepted by the server, but no screen sets it. Set at
    upload (one optional card per batch, while it uploads), in «بطاقة الملف», or for many files at
    once (`PATCH files/:id`, `POST files/index`). Approval changes are audited (`ws:ai-on` /
    `ws:ai-off`). A copy keeps the card but starts unapproved; a move keeps everything.
  - Files screen: «أحدث الملفات», each category, «غير المصنّفة».
  - Export (`workspace-export.mjs`): the manifest carries the card; a re-run into a folder whose
    files were moved or renamed since stops and asks for a new folder (no stale copies). Since Phase 6
    it also writes `agenda.md` / `.csv` (cancelled events included, Baghdad time) and `memory.md` /
    `.csv` (every record with its current version, workspace-only records included), and the manifest
    (format 2) carries `events`, `memory_records` and `memory_versions`.
- **Agenda (Workspace V2 Phase 3, brief D3; migration `0009_workspace_agenda.sql`)**: «الأجندة»
  (`#/agenda`; upcoming, day, week, month; filter by type and project). Every member adds, edits,
  cancels and restores events; nothing is deleted, every change is audited (`ws:event-*`), and an edit
  made after someone else's is refused (`changed`). Timed events are typed and shown in Baghdad time
  (UTC+3, no daylight saving) and stored in UTC; a device in another zone also shows its own time and
  may type in it; an end time before the start means the next day. All-day events are Baghdad dates
  with an exclusive end. A project with active events cannot be deleted (cancelled ones lose the link
  when it is). The JSON export includes the agenda.
  - **Reminders**: Home lists open reminders (from `remind_minutes` before the start until the event
    ends; all-day events from 00:00 the day before), today's events and the next seven days (Phase 6,
    brief D1), and a bar shows each new
    reminder once per browser. A reminder stays open until the event ends, at most a day after it starts.
  - **Phone notifications (optional, owner decision 2)**: «المزيد» (phones) or the top menu → «تنبيهات الهاتف». Web Push with
    VAPID and the service worker `/workspace/sw.js`; pushes carry no data (no encryption needed): the
    service worker posts `agenda/reminders` with its endpoint over the person's own session (an expired session
    shows a general notice). Only the push services of Chrome/Android, Firefox, Safari/iPhone and Edge
    are accepted. iPhone needs iOS 16.4+ and the workspace added to the home screen
    (`manifest.webmanifest`, fetched with the sign-in cookie). The cron `*/5 * * * *` claims due
    reminders in one statement and sends one empty push per device (each reminder once; a changed time sends again; none
    when more than two hours late); a device the push service reports gone is removed, and one that
    failed five times. Secret `VAPID_PRIVATE_JWK` (an EC P-256 private JWK; separate keys for staging
    and production; without it the sheet says notifications are off).
    Phones get all-day reminders at 08:00 Baghdad the day before (`push_at`), not at midnight. At most
    four devices per person (a fifth replaces the oldest). To make the key:
    `node -e "const k=require('crypto').generateKeyPairSync('ec',{namedCurve:'P-256'}).privateKey.export({format:'jwk'});process.stdout.write(JSON.stringify(k))" | npx wrangler secret put VAPID_PRIVATE_JWK [--env staging]`.
    Changing the key stops every device until people turn notifications on again.
- **Corporate memory (Workspace V2 Phase 4, brief D4–D5, D8; migration `0010_workspace_memory.sql`)**:
  «ذاكرة الشركة» (`#/memory`), `src/api/workspace-memory.js`, `src/lib/memory.js`, `src/lib/memory-sync.js`,
  `src/lib/github.js`.
  - **Records and versions:** one record per piece of company or project knowledge (types, certainty,
    tags); every edit is a new version. Any member proposes; an approver approves, rejects, retires, or
    saves straight as approved. The approved version keeps answering until a newer one is approved. AI
    never approves. Approvers are the secret `MEMORY_APPROVER_EMAILS` (comma separated; separate from
    `WORKSPACE_ADMIN_EMAILS`; empty means nobody can approve). Production since 2026-12-13: the three
    workspace administrators (owner decision; the addresses are only in the secret, never in this public
    repository). Similar records are offered before saving
    («new», «new version of…», «supersede…»). A starred chat message can be saved to memory with its source.
    A project with memory records cannot be deleted.
  - **Storage:** `github` (default) or `workspace` (D1 only, never mirrored, deletable for real by an
    approver: its versions go, its titles are blanked in the activity log, and a record it had replaced
    becomes current again; gone from Time Travel after 7 days). Other people's drafts are not shown in a
    record's history. A record
    that has started mirroring cannot go back to `workspace`; it can only be retired, and its file says so.
  - **Content scan** (title, tags, body): e-mail addresses, phone numbers, password/key/token patterns.
    A match blocks approval with `github` storage until the approver edits or confirms (audited
    `scan-confirmed:<kinds>`); the sync re-checks before writing.
  - **GitHub mirror (one way):** D1 is the authority. Each run takes a lock, reads up to 50 queued
    records, and writes one commit through the Git Data API (ref → commit → recursive tree → new tree
    with inline contents → commit → ref move with `force: false`; one retry if the branch moved). Files
    are compared by git blob id, so a lost answer never writes twice. After a run, mirrored files that
    differ from what was written are flagged «تعديل خارج مساحة العمل» (never imported). Runs right after
    an approval (`waitUntil`), from «مزامنة الآن», and every five minutes after the reminders (skipped
    in a run that sent reminders, to stay inside the Free plan's 50 subrequests). Twelve failed
    attempts mark a record «فشلت المزامنة» until an approver retries. File layout, front matter and
    README: brief D5; commit messages carry uids only. Files carry display names, never e-mail
    addresses: the optional secret `MEMORY_AUTHOR_NAMES` (JSON, `{"address": "name"}`) gives names;
    anyone not listed appears as «موظف-xxxxxx» (a salted hash with `HASH_SALT`, not reversible).
    `MEMORY_AUTHOR_NAMES` is deliberately not set in production or staging: the memory repository keeps
    anonymous identifiers (owner decision 2026-12-13). The
    project name is scanned with the record. The brief's separate daily sync cron is not needed: the
    five-minute run retries, and approvers have «مزامنة الآن». A truncated repository tree (a very
    large repository) skips the drift check for that run.
  - **Settings:** `MEMORY_REPO` (variable, `owner/name`), secrets `GITHUB_APP_ID`,
    `GITHUB_APP_PRIVATE_KEY`, optional `MEMORY_AUTHOR_NAMES`. Without them approved records wait as «بانتظار المزامنة».
  - **GitHub App (one-time setup, owner's GitHub account):**
    1. Create two private repositories, `albahrany-company-memory` and `albahrany-company-memory-staging`,
       each with a first commit on `main` (a README is enough).
    2. Settings → Developer settings → GitHub Apps → New GitHub App: no webhook, no callback URL;
       Repository permissions **Contents: Read and write**, **Metadata: Read-only**, nothing else; "Only
       on this account".
    3. Install it on **only** those two repositories. Note the App ID.
    4. Generate a private key (downloads a `.pem`, PKCS#1). Convert it to PKCS#8 and store it without
       printing it:
       `node -e "const c=require('crypto');process.stdout.write(c.createPrivateKey(require('fs').readFileSync(process.argv[1])).export({type:'pkcs8',format:'pem'}))" <file.pem> | npx wrangler secret put GITHUB_APP_PRIVATE_KEY [--env staging]`,
       then `npx wrangler secret put GITHUB_APP_ID [--env staging]`, then delete the `.pem`.
    5. `MEMORY_REPO` is set in `wrangler.jsonc` (production: `yusurwahab-source/albahrany-company-memory`;
       staging: `…-staging`).
    Each sync asks GitHub for an installation token limited to the one repository and to contents.
  - **Disaster recovery:** `npm run memory:rebuild -- <checkout of the memory repository> > rebuild.sql`
    writes SQL that restores every record's current approved version (`INSERT OR IGNORE`; earlier versions
    are in the repository's git history; authors come back as display names). Review, then
    `npx wrangler d1 execute albahrany-db --remote --file rebuild.sql`. The JSON export includes the
    memory tables.
- **Local preview**: `node _worker/test/dev-workspace.mjs .wrangler/ws-dev-tokens.json` (or the
  `workspace-dev` entry in `.claude/launch.json`), then set the cookie `CF_Authorization` to a token from
  that file (test keys, valid only locally). `workspace-ai-dev` (port 18998, `--demo`) adds demo
  projects with fixed sample content.

## Alerts, tidy-up and speech to text

- **Alerts** (`src/api/workspace-alerts.js`, `GET alerts[?project=<id>]`): database rules only, no AI. No
  activity for 7 days, items open 14+ days, items or saved messages marked as waiting or missing, agenda
  deadlines whose date passed in the last 14 days. Shown on Home and on the project's tasks tab.
- **Daily tidy-up** (`src/api/workspace-tidy.js`, 03:00 UTC = 06:00 Baghdad): expired chat messages and their
  recordings, abandoned copies, old usage rows and locks.
- **Speech to text** (`src/lib/transcribe.js`): Cloudflare Workers AI
  `@cf/openai/whisper-large-v3-turbo` through the Worker's `AI` binding, used only for dictation to the
  company brain, which is off (D-049). Voice messages in chats are never transcribed. The recording and its
  text are not stored. Limits: `STT_DAILY_MINUTES` (60) and `AI_MONTHLY_BUDGET_USD`, counted in
  `ws_ai_usage` (kind `stt`); `AI_ENABLED` "0" stops it. Accuracy on Iraqi speech is unverified
  (`test/stt-eval/`).

## The former assistant «ست مها» (removed 2026-12-27)

The workspace's own AI assistant (daily and project reports, chat summaries, questions, suggestions; added
2026-12-12) was removed on the owner's decision: the company brain replaces her. Old links `#/ai` open Home and
`#/f/<id>/ai` the project's tasks; `/api/workspace/ai…` answers 404.

- **Nothing was deleted from the database.** At removal, production had 8 daily and 3 project reports, no kept
  summaries, no suggestions and no transcripts; 3 files carried `ai_ok`. The tables `ws_ai_reports`,
  `ws_ai_suggestions`, `ws_ai_processed` and `ws_voice_transcripts` stay. Daily reports keep the 90-day
  lifetime they were written with, so the last of them go by the end of March 2027.
- **To bring her back:** the last commit with her is `8cd6a0f`
  (`git show 8cd6a0f:_worker/src/api/workspace-ai.js`, also `workspace-suggest.js`, `lib/retrieve.js`,
  `lib/ai.js`, her screens in `workspace/ws.js`, her tests, her section of this file). Reverting the commit
  "Remove the old assistant and redesign the workspace" also reverts the redesign. She needs the package
  `@anthropic-ai/sdk`, the variables `AI_MODEL` and `AI_USER_DAILY_LIMIT`, and the secret `ANTHROPIC_API_KEY`.
- **Clean-up a person can do:** the website Worker's `ANTHROPIC_API_KEY` is unused. Delete it with
  `npx wrangler secret delete ANTHROPIC_API_KEY` (not on `albahrany-hq`, whose own key the brain needs).

## Workspace V2 status: pilot operation (2026-12-13)

Workspace V2 is concluded: phases 0–6 (PRs #25–#28, #31–#33, hotfixes #29–#30) are live, and staff now
use it in a real pilot. No new phase or feature starts without the owner. Fixes found in the pilot follow
"Release" above. Retention rules, permissions and the AI spending limits (`AI_MONTHLY_BUDGET_USD` 10,
the per-person daily limit, `STT_DAILY_MINUTES`) are unchanged.

### Pending operational acceptance checks

Neither check has been done. No result exists yet; record each one below with the date, device or
readers, and the outcome, as observed (never estimated).

1. **Phone notifications on a physical phone.** Only checked in desktop browsers and automated tests.
   - Android: Chrome, signed in to `/workspace/`. iPhone: iOS 16.4 or later, «مشاركة» → «إضافة إلى
     الشاشة الرئيسية», then open the workspace from the new icon (Safari alone cannot receive pushes).
   - «المزيد» → «تنبيهات الهاتف» → «تفعيل التنبيهات على هذا الجهاز» → allow → «إرسال تنبيه تجريبي».
   - Accepted when: the test notice arrives with the screen locked; tapping it opens the workspace; and
     an agenda event with a reminder about 15 minutes ahead arrives within about 5 minutes of its time
     (the cron runs every 5 minutes). Repeat on one Android phone and one iPhone.
   - Result: _not yet tested._
2. **Iraqi Arabic transcription accuracy.** The kit (`test/stt-eval/`, `scripts/stt-eval.mjs`) was only
   run end to end with two synthetic English clips; that shows the pipeline works, not its accuracy.
   - One or more staff members record the 30 sentences on a phone (`test/stt-eval/README.md`), then run
     `node _worker/scripts/stt-eval.mjs --dir <folder>`; recordings and the report stay off the repository.
   - Accepted when: the owner has seen the key-term and character error figures and decided whether
     transcripts may be relied on. Until then they are aids only: numbers, names and prices are checked
     against the recording.
   - Result: _not yet evaluated._

## Caching

- Static pages: `max-age=300` (browser). Blog pages: re-checked on every visit (`max-age=0`), rendered
  from D1, so publishing or unpublishing shows at once.
- The "related articles" block on service pages is cached in the Workers cache for 5 minutes; any
  article change in the dashboard clears it in the data centre that served the dashboard (others expire
  within 5 minutes). `/sitemap.xml` may be cached by browsers and crawlers for 10 minutes.

## Backup

- **D1 Time Travel** is always on: any minute of the last 7 days (Workers Free plan; 30 on Workers Paid)
  can be restored.
  `npx wrangler d1 time-travel info albahrany-db` shows the current bookmark;
  `npx wrangler d1 time-travel restore albahrany-db --timestamp=<ISO time>` restores (overwrites the
  database, so export first).
- **Export** before every release and monthly, kept outside the repo (it contains client data):
  `npx wrangler d1 export albahrany-db --remote --output albahrany-db-YYYY-MM-DD.sql`.
- **R2**: deploys never delete objects. Attachments are deleted only with their request, never
  automatically. To copy the bucket, use `npx wrangler r2 object get albahrany-private-files/<key>` per
  key (the keys are in the `files` table) or an S3-compatible tool with an R2 API token.
- **Staff workspace**: `npm run export:workspace -- --out <folder outside the repo>` downloads every file
  under its real name into `files/<project>/<folder>/…` (trash in `trash/`), plus `checklists.md`,
  `checklists.csv` (opens in Excel), `important-messages.md` / `.csv` (chat messages marked important;
  their voice recordings in `voice/<project>/<date>-<id>.webm|.m4a`, linked from those lists)
  and `manifest.json` (all folders, files with their R2 keys, checklists and saved messages). Re-running skips files already downloaded. The administrator can also download the
  manifest from the workspace menu (تصدير البيانات). The files are plain objects in the private bucket
  `albahrany-workspace-files`, so any S3-compatible tool (rclone) with an R2 API token can copy them too.
- **Code**: the repository; every production version is listed by `npx wrangler deployments list`.

## DNS (zone `albahranygroup.com` on Cloudflare, Free plan)

Mail stays on Namecheap Private Email. These records must exist, DNS only (grey cloud):
MX `mx1`/`mx2.privateemail.com` (10), TXT SPF `v=spf1 include:spf.privateemail.com ~all`,
TXT `privateemail._domainkey` (DKIM), CNAME `mail`, `autodiscover`, `autoconfig` → `privateemail.com`,
SRV `_autodiscover._tcp` → `0 0 443 privateemail.com`. Email Routing stays off. DNSSEC was off at Namecheap.

## Rollback

- **Site only** (keeps all data): in the Cloudflare zone, remove the Worker custom domains, then add
  A `@` → `185.199.108.153`, `.109`, `.110`, `.111` and CNAME `www` → `yusurwahhab-cyber.github.io`
  (DNS only). GitHub Pages serves `main` again; requests, articles and attachments stay in D1 and R2,
  and the form falls back to WhatsApp or email.
- **Whole DNS**: set the Namecheap nameservers back to Namecheap BasicDNS and restore the records from
  the backup taken before the move (kept outside the repo).
- **Code**: `npx wrangler rollback` returns the Worker to its previous version
  (`npx wrangler rollback <version-id>` for an older one; ids from `npx wrangler deployments list`).
  A rollback does not undo D1 migrations: restore with Time Travel if a migration was the problem.
- **Data**: D1 Time Travel restore (see Backup) or import an export into a fresh database.

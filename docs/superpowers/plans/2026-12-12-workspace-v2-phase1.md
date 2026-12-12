# Workspace V2 Phase 1: navigation, Home and Maha labels. Implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** give the workspace a section-based shell (bottom bar on phones, side rail on wider screens), a real Home dashboard, cross-project Files, Tasks and Conversations views with unread counts, and the «ست مها» identity in every assistant label.

**Architecture:** one small D1 table records how far each person has read each project chat. A new read-only API module serves the Home, Tasks and Conversations data in one call. The existing vanilla-JS hash router gains section routes and a static navigation in `index.html`, styled per breakpoint in `ws.css`. Agenda and Memory get no navigation entry until Phases 3 and 4 ship, so there are no dead ends.

**Tech Stack:**
- Cloudflare Worker (ES modules) with D1.
- Vanilla JS and CSS. No new dependencies.
- `node --test` for unit and integration tests (local `wrangler dev`), Playwright for e2e.

**Spec:** `docs/workspace-v2/concepts_brief.md` (D1, D7 identity, section 5).

## Global Constraints

- The workspace is Arabic only, `dir="rtl"`. Every visible string, `aria-label` and message is in Arabic.
- CSS:
  - Logical properties only (`inline`/`block`). No `left`/`right`.
  - Colours only from the `ws.css :root` tokens. No new hex values outside `:root`, and no inline `style=""`.
- Breakpoints, `max-width` side: 479 / 767 / 1023 / 1279 (`min-width` 768 / 1024 / 1280 on the other side).
- Text is never smaller than 13px. Tap targets are at least `var(--tap)` (48px).
- Typed text goes into the page as text only, never as HTML (the existing `h()` helper).
- Migrations are additive only: `_worker/migrations/0007_workspace_reads.sql`.
- Assistant name:
  - Arabic: «ست مها»; title «سكرتيرة مجموعة البحراني الذكية».
  - She is always labelled as an AI assistant, for example «مساعدة ذكاء اصطناعي».
- Every existing URL keeps working: `#/f/<id>`, `#/f/<id>/(tasks|chat|ai)`, `#/ai`, `#/search/<q>` and `#/trash`.
- Nothing in this phase calls the Claude API. Home reads the cached daily report through `GET ai`.

## Review Focus

1. **Unread counts:** they never count the reader's own messages or expired ones, and starring an old message never makes it unread. Test in Task 1.
2. **Project deletion:** deleting a project also removes its read markers, so a reused project id never inherits them. Test in Task 1.
3. **Old bookmarks:** links to `#/ai` and `#/f/<id>/ai` still open Maha's pages. Test in Task 4.
4. **Navigation by width:**
   - At 390px: the bottom bar shows exactly 5 items, nothing is clipped, and the page does not scroll sideways.
   - At 1280px: the rail shows all items with labels.
   - Test in Task 4.
5. **Chat tab:** while it is open, its unread count drops to 0 on Conversations after a refresh, and the bottom bar does not cover the message box. Test in Task 4.

---

### Task 1: Read markers, overview and recent-files API

**Files:**
- Create: `_worker/migrations/0007_workspace_reads.sql`
- Create: `_worker/src/api/workspace-overview.js`
- Modify:
  - `_worker/src/api/workspace.js`: route `overview`, the recent-files route, and deleting read markers when a project is deleted.
  - `_worker/src/api/workspace-chat.js`: route `projects/:id/chat/read`.
- Test: `_worker/test/integration/workspace-overview.test.mjs`

**Interfaces:**
- Produces:
  - Table `ws_chat_reads (project_id INTEGER NOT NULL, email TEXT NOT NULL, last_read_id INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY (project_id, email))`.
  - `GET /api/workspace/overview` returns:
    ```
    { ok,
      projects: [{id, name, open, items}],
      tasks: [{id, project_id, project, text, created_at}],                      // open items, oldest first, at most 200
      conversations: [{project_id, project, unread, last: {id, author, text, voice, created_at} | null}],  // projects with a message first, newest first
      unread_total }
    ```
  - `GET /api/workspace/files/recent` returns `{ ok, files: [{id, name, size, type, created_at, created_by, folder_id, project_id, project}] }`: the newest 20 files not in the trash.
  - `POST /api/workspace/projects/:id/chat/read {last_id}` returns `{ ok }`. It keeps `MAX(old, last_id)`, and `last_id` is capped at the project's highest message id.
  - `export async function handleOverview(request, env, user, path)` in `workspace-overview.js` returns a `Response` or `null`.

- [ ] **Step 1: Write the failing integration tests**

  Use the helpers from `workspace.test.mjs` (`startWorker`, `token`, `ADMIN`, `STAFF`, `WS_AUD`, and the `wsJson` pattern). Tests:
  - `overview lists open tasks across projects`
    - Setup: two projects, 3 items, 1 marked done.
    - Assert: `tasks.length === 2`, each has its `project` name, and the order is oldest first.
  - `unread counts other people's live messages only`
    - Setup: STAFF sends 2 messages and ADMIN sends 1.
    - Assert, as ADMIN: `unread === 2`, `unread_total === 2`, and `last.text` is the newest message.
    - Assert, as STAFF: `unread === 1`.
  - `marking read clears unread and starring does not bring it back`
    - Setup: ADMIN posts `chat/read {last_id: newest id}`.
    - Assert: `unread === 0`. After ADMIN stars the oldest message, `unread` is still 0.
  - `expired messages are not unread`
    - Setup: send a message with `X-Test-Now` 8 days ago, then read the overview at the real time.
    - Assert: `unread === 0`.
  - `read marker cannot pass the newest message`
    - Setup: post `last_id: 999999`, then a new message arrives.
    - Assert: `unread === 1`.
  - `recent files come newest first with their project`
    - Setup: 2 uploads in a subfolder.
    - Assert: `files[0].name` is the second upload and `files[0].project` is the project name.
  - `deleting a project removes its read markers`
    - Setup: a project with only read markers (messages expired), deleted by ADMIN.
    - Assert: after a new project is created with any id, its `unread` is 0 and `ws_chat_reads` has no row for the old id. Check through the overview: the new project's `unread === 0` after STAFF sends nothing.
  - `overview needs a workspace token`
    - Assert: `GET overview` without a token returns 401.

- [ ] **Step 2: Run it and see it fail**

  Run: `node --test _worker/test/integration/workspace-overview.test.mjs`
  Expected: FAIL (404 `not_found` on `overview`).

- [ ] **Step 3: Implement the migration and the routes**

  - **Migration:** the table above.
  - **Unread SQL, per project:**
    ```sql
    COUNT(*) WHERE project_id = p AND id > IFNULL(last_read_id, 0) AND author != me AND (expires_at IS NULL OR expires_at > now)
    ```
    Do it in one grouped query with a `LEFT JOIN` on `ws_chat_reads`.
  - **Latest message per project:** one query using `MAX(id)` grouped by `project_id` over live messages.
  - **Voice:** `voice` is `audio_key IS NOT NULL`. A voice message has an empty `text`.
  - **Recent files:** reuse `allFolders()` / `rootOf` in `workspace.js` to find each file's project.
  - **Project deletion:** add `DELETE FROM ws_chat_reads WHERE project_id = ?1` to the `deleteFolder` batch.
  - **Read route:** for `projects/:id/chat/read`, check `isProject` and use an upsert:
    ```sql
    INSERT … ON CONFLICT DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)
    ```
  - **Routing:** in `handleWorkspaceApi`, call `handleOverview` before `handleChat`.
  - **Audit:** no `audit_log` row for reads (they change no content).

- [ ] **Step 4: Run the tests and see them pass**

  Run: `node --test _worker/test/integration/workspace-overview.test.mjs` and `npm run test:integration`
  Expected: all pass, including the existing workspace, chat and AI suites.

- [ ] **Step 5: Commit**

  `git commit -m "Workspace V2: chat read markers, overview and recent files API"`, with the files above.

### Task 2: Navigation shell and section routes

**Files:**
- Modify: `_worker/workspace/index.html`
  - The sprite gains icons `home`, `chat`, `files`, `calendar` (unused until Phase 3) and `book` (unused until Phase 4).
  - Add `<nav class="nav" id="nav" aria-label="الأقسام">`.
  - Rename «المساعد» in the menu, if present.
- Modify: `_worker/workspace/ws.js` (router, `navState()`, the «المزيد» sheet)
- Modify: `_worker/workspace/ws.css` (shell layout per breakpoint)

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - **Routes:**
    - `#/` Home
    - `#/projects` the former home: search, new project, project list
    - `#/files`
    - `#/tasks`
    - `#/chats`
    - `#/ai` Maha
  - **Nav items:** `{sec, href, label, icon, primary}`:
    - `home` الرئيسية (primary)
    - `projects` المشاريع (primary)
    - `chats` المحادثات (primary)
    - `ai` ست مها (primary)
    - `files` الملفات
    - `tasks` المهام
  - **Mobile «المزيد»:** a fifth primary button. It opens a sheet holding the non-primary items, plus trash and export (admin only) and logout.
  - **Badge:** `setNavBadge(sec, n)` shows an unread badge on `chats`.

- [ ] **Step 1: Restructure the markup**

  - Add a static `<nav class="nav">` in `index.html` with the six links, each with `data-sec`, an icon `<svg>` and a `<span class="lbl">`, plus a «المزيد» button (`class="nav-more"`).
  - The header's `details.menu` stays for the e-mail address and logout on desktop.

- [ ] **Step 2: Write the router changes**

  - **Routing:** `route()` maps the hashes above. `#/f/...` and `#/search/...` mark `projects` as active, `#/trash` marks none, and `#/f/<id>/ai` marks `projects`.
  - **Active state:** `navState(sec)` sets `aria-current="page"` on the active link.
  - **`showProjects()`** is the old `showHome()` body, renamed.
  - **Links back:** every «العودة إلى المشاريع» link and the breadcrumb's first link point to `#/projects`.

- [ ] **Step 3: Style the shell**

  | Width | Layout |
  |---|---|
  | `max-width: 767px` | Fixed bottom bar (`inset-block-end: 0`), 5 equal cells (4 primary links plus «المزيد»), safe-area padding. `main` gets `padding-block-end` equal to the bar's height. In `.chat-mode`, the chat composer sits above the bar. Non-primary links are hidden in the bar. |
  | `min-width: 768px` and `max-width: 1023px` | Icon-only rail on the inline-start side, 72px wide, labels shown as tooltips (`title`). «المزيد» hidden. |
  | `min-width: 1024px` | 232px rail with icons and labels. The content column has `max-width: 960px` and is centred in the remaining space. |

  Use only `:root` tokens. Add tokens to `:root` if a new colour is needed (for example `--nav-active-bg`).

- [ ] **Step 4: Check by hand on the dev server**

  - Run the `workspace-ai-dev` preview (port 18998, set the `CF_Authorization` cookie from `.wrangler/ws-ai-dev-tokens.json`).
  - Visit every route at 390px and at 1280px.
  - Expected: no console errors, the active item is highlighted, and the back button returns to the previous section.

- [ ] **Step 5: Commit**

  `git commit -m "Workspace V2: section navigation (bottom bar, side rail)"`

### Task 3: Home, Files, Tasks, Conversations and Maha labels

**Files:**
- Modify: `_worker/workspace/ws.js`
- Modify: `_worker/workspace/ws.css`

**Interfaces:**
- Consumes:
  - From Task 1: `GET overview`, `GET files/recent`, `POST projects/:id/chat/read`.
  - Existing: `GET ai` (`{status, today, daily, alerts}`).
- Produces: `showHome()`, `showFiles()`, `showTasks()`, `showChats()`, and the constant `MAHA = { name: 'ست مها', title: 'سكرتيرة مجموعة البحراني الذكية', note: 'مساعدة ذكاء اصطناعي' }`.

- [ ] **Step 1: Home (`#/`)**

  - **Greeting:** «صباح الخير» before 12:00 Baghdad time, «مساء الخير» after, followed by the part of the e-mail address before «@».
  - **Maha card:**
    - Shows `MAHA.name`, `MAHA.title` and `MAHA.note`.
    - Shows the first 3 lines of today's daily report if there is one. Otherwise «لم يُنشأ تقرير اليوم بعد».
    - Links to `#/ai`.
    - Shows the alerts count.
  - **«محادثات غير مقروءة»:** conversations with `unread > 0`, at most 5, each linking to `#/f/<id>/chat`.
  - **«مهام مفتوحة»:** the 5 oldest open tasks, with a link «كل المهام» to `#/tasks`.
  - **«المشاريع»:** compact links to the first 6 projects, plus «كل المشاريع».
  - **Loading and errors:**
    - Each block shows a skeleton while loading.
    - If `overview` fails, the page shows the existing error banner with a retry button.
    - If `GET ai` fails, only the Maha card shows «تعذر تحميل تقرير ست مها».

- [ ] **Step 2: Files (`#/files`)**

  - The search box (reuse `searchBox()`).
  - «أحدث الملفات» from `files/recent`, each row with its project name. Tapping a file opens its folder `#/f/<folder_id>`.
  - Links to every project's files.

- [ ] **Step 3: Tasks (`#/tasks`)**

  - Open items grouped by project, with a heading per project linking to `#/f/<id>/tasks`.
  - Ticking an item calls the existing `PATCH checklist/:id {done: true}` and removes the row, then shows a toast.
  - Empty state: «لا مهام مفتوحة».

- [ ] **Step 4: Conversations (`#/chats`)**

  - One row per project: project name, last message (text, or «رسالة صوتية»), the author's name before «@», a relative time, and an unread badge.
  - The rows link to `#/f/<id>/chat`.
  - `setNavBadge('chats', unread_total)` runs after each overview load.

- [ ] **Step 5: Read markers**

  - When the chat tab renders or the poll adds messages while the page is visible, call `POST projects/:id/chat/read {last_id: newest message id}`.
  - Throttle to at most once every 5 seconds per project.

- [ ] **Step 6: Maha labels**

  - Replace every UI «المساعد» / «المساعد الذكي» in `ws.js` (error texts lines 47–56, the project tab, the ask button, the answer label, the AI page head, `aiNote`) with Maha wording. For example:
    - «اسألي ست مها» → use «اسأل ست مها» (addressed to the employee, in the masculine).
    - «إجابة ست مها (لا تُحفظ)».
    - «ست مها غير مُفعّلة بعد…».
  - The project tab label becomes «ست مها».
  - The AI page head shows `MAHA.name`, with `MAHA.title · MAHA.note` under it.
  - Prompts in `workspace-ai.js` are not changed here (Phase 5).

- [ ] **Step 7: Visual refresh of shared components**

  Only these, keeping the existing class names:
  - cards (`.card`, list rows): 1px line, `--r` radius, surface background, 16px padding;
  - section titles;
  - buttons: primary navy, light outline;
  - badges;
  - skeleton shimmer, which uses `prefers-reduced-motion: reduce` to stay static.

- [ ] **Step 8: Commit**

  `git commit -m "Workspace V2: Home, Files, Tasks and Conversations views; Maha labels"`

### Task 4: End-to-end tests, screenshots and docs

**Files:**
- Create: `_worker/test/e2e/workspace-nav.test.mjs`
- Modify: `_worker/DEPLOY.md` (the workspace section: sections, unread markers, Maha name), `CLAUDE.md` (one line: the assistant is «ست مها»).

- [ ] **Step 1: Write the e2e test**

  Follow the pattern of `workspace-chat.test.mjs`: `startWorker`, phone contexts, screenshots in `.webdev-studio/v2/after/`. Tests:
  - `phone: bottom bar has five items and no sideways scroll`
    - Viewport: 390×844.
    - Assert: `.nav a:visible` + `.nav-more` = 5, and `document.documentElement.scrollWidth <= 390`.
  - `desktop: rail shows labels`
    - Viewport: 1280×800.
    - Assert: `.nav .lbl` is visible for all 6.
  - `old links still open Maha`
    - Assert: `#/ai` shows the text «ست مها», and `#/f/<pid>/ai` shows the tab «ست مها» as current.
  - `unread badge clears after opening the chat`
    - Setup: STAFF sends via the API; ADMIN's Home shows unread 1; ADMIN opens the chat, waits 1s, returns to `#/chats`.
    - Assert: the badge is gone.
  - `chat composer is above the bottom bar`
    - Viewport: 390px, in a chat.
    - Assert: the composer's bottom is at or above the nav's top.
  - `no page errors` on every route.
  - Screenshots: every section at 375, 390, 412, 768 and 1280.

- [ ] **Step 2: Run everything**

  Run: `npm test`, `npm run test:integration` and `node --test _worker/test/e2e/*.test.mjs`
  Expected: all pass.

- [ ] **Step 3: Update docs and commit**

  `git commit -m "Workspace V2 Phase 1: e2e tests and docs"`

### Task 5: Review, staging and production

- [ ] **Step 1:** a Goldfish UX/accessibility review (fresh reviewer) of the after screenshots and the diff. Fix the blocking findings only.
- [ ] **Step 2:** `npm run build`, then apply the migration on staging (`npx wrangler d1 migrations apply albahrany-db-staging --remote --env staging`), then `npm run deploy:staging`. Smoke-test the staging workspace.
- [ ] **Step 3:**
  - Open the PR.
  - Export production D1 (`npx wrangler d1 export albahrany-db --remote --output <outside repo>`).
  - Merge the PR.
  - Apply the migration on production (`npx wrangler d1 migrations apply albahrany-db --remote`).
  - `npm run deploy`.
  - Check `/workspace/` responds and the public site is unchanged.

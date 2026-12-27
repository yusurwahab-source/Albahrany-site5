# Stream E: Workspace UI (T-012, T-014)

The brain inside the existing workspace: one navigation item «العقل» with four tabs (conversation, work, team, settings) and a card on Home. No page per agent or skill. Website files, so the root `CLAUDE.md` applies.

## State (2026-12-27)
The first version is merged (PR 48) and on website staging (D-045). The team page and the last progress of long tasks are new. Implemented and tested locally (unit, `wrangler dev`, Chromium on a phone and a desktop size). Not verified: a real phone, Iraqi speech with the real speech-to-text service, answers of a real model.

| Part | Where |
|---|---|
| Screens | `_worker/workspace/hq-brain.js`, `hq-brain.css`; hooks in `ws.js`, `index.html` |
| Door from the website Worker to the HQ Worker | `_worker/src/api/workspace-hq.js` (a fixed list of requests; nothing else passes) |
| Summary, approval decisions, team, settings panel | `_hq/src/api/workspace-ui.js` |
| Arabic texts of the digital employees (`mission_ar`, `approval_ar`) | `_hq/migrations/0500_role_texts.sql` |
| Dictation: recording -> text for the person to check | `transcribeRecording` in `_worker/src/lib/transcribe.js` |
| Tests | `_hq/test/unit/workspace-ui.test.mjs`, `_worker/test/integration/workspace-hq.test.mjs`, `_worker/test/e2e/workspace-hq.test.mjs`, `_worker/test/hq-stand-in.mjs` (real `_hq` code, scripted conversation) |

## How it works
- The website Worker checks the person's Access token, then passes the same token on; the HQ Worker checks it again and applies its own permissions. No shared secret. Someone who is not in the HQ `users` table sees the workspace exactly as before.
- Each message carries an `externalMessageId`, so sending again after a lost connection never runs a request twice. `inProgress` is asked again every 5 s.
- An answer that arrives while the person is on another page is kept, and they are told.
- Replies, titles and names are written to the page as text only. Files are downloads only.
- Dictation is off and its button hidden (D-049). The code stays; `HQ_DICTATION` = "1" in the website Worker's variables turns it on. It uses the workspace's existing Workers AI speech-to-text, its daily minutes and its monthly budget; the recording and its text are not stored. It starts only when the person records in this conversation; project-chat voice rules are unchanged.
- On phones «العقل» takes the place of «المحادثات» in the bottom bar, only for people the brain knows; the conversations move to «المزيد» with their unread count. «ست مها» was removed on 2026-12-27.

## Team page (T-024)
- Every role by department, all departments open: face, job, state (working now, last work, available, switched off). Home shows the same team in one strip. A tap shows its mission, skills, work done in 30 days and history; the owner can switch it off and on there.
- Working now = an active long job of that role, or a `role.started` without its end that is under 15 minutes old (an older one is a turn that was cut off).
- Nobody is told who asked or what about: history gives the kind and time only, and a private long job is named to its owner only.
- The orchestrator has no switch: the conversation runs through it. Switches for one project stay in the conversation and are not shown.
- A long task that is still active shows its `lastProgress` in the list.

## 3D office (T-037)
- «الفريق» has a switch: «عرض عادي» / «عرض ثلاثي الأبعاد». The choice is remembered on the device. Same data, same refresh (every 20 s while the page is in front), same employee card.
- `_worker/workspace/hq-office.js`: plain WebGL, no library (23 KB), requested only when the 3D view is opened. A room per department, a desk and figure per role (redesigned 2026-12-27). Every employee's job is on a plate at the desk, always visible; a green plate works now, a white one is available, an empty chair with a red lamp is switched off.
- Two rooms side by side from 700 px, one on a phone. Each room turns on its own place, so names stay on the screen. The rooms swing in once (0.7 s, not with reduced motion); after that it draws only when something changes.
- Plates and room names are HTML buttons over the picture: a tap on a plate opens the employee's card, on a room its close view. The canvas is hidden from screen readers.
- The office is several screens long on a phone, so the canvas covers only the part on the screen and 300 px around it, follows the page, and skips the other rooms. While a finger turns the rooms it draws at single density.
- Faces, hair and hats come from `ABArt.look(role)` (`_worker/workspace/ws-art.js`): the same face in the list, on the card and in the office. They are drawings, fixed by the role's name, and say nothing about real people.
- No WebGL, a lost graphics context or a failed download: the page says so and returns to the standard view.
- Look approved by the owner on 2026-12-27 (concept image, simple version). The same day she asked for names without opening, and simple graphics: hence the plates and the figures.

## Research (T-022)
- «الأعمال» lists research with its state (the section is absent when there is none); a tap opens `#/brain/r/<job id>`: answer, statements by section, gaps, sources, and the job's files.
- Marks: «الاقتباس موجود في المصدر» (`quote_found`), «الاقتباس غير موجود في المصدر» (`not_confirmed`, also a warning at the top), «لم نتمكن من فحصه» (`unchecked`), «استنتاج», «افتراض». A foot note says what the check does not prove. An `invalid` record shows no findings.
- Source addresses become links only when they are http(s), opened in a new tab without a referrer.
- «البحث المعمق» (`feature.deep_research`, off by default) is in the advanced settings.

## Interfaces exposed (HQ)
`GET /api/workspace/roles`, `GET /api/workspace/roles/:name`, `POST /api/workspace/roles/:name {enabled}` (needs `roles.write`). The 3D office (T-037) can read the same states.

`GET /api/workspace/summary`, `POST /api/workspace/approvals/:id {decision: approved|rejected, note?}` (`apr_...` or a draft `mem_...`), `GET|POST /api/workspace/settings {key, value}`. A decision is taken once, by the named approver or the owner, writes `approval.approved` / `approval.rejected`, and approves or rejects the memory record. Other subject kinds: the stream that asked reads the event or the row.

## Needed at merge (planning thread)
Nothing beyond releasing the HQ Worker before or together with the website's staging Worker: the page reads `GET /api/research` (stream D) and shows no research section when it fails.

## Known limits
- `feature.automations` currently stops the daily briefs only; other scheduled work must read it as it is added.
- The model is chosen automatically; the panel lists the enabled ones and offers no picker (a person can ask for a model in the conversation).
- Memory sources are shown by title, without a link: HQ memory has no page in the workspace.
- `_worker/test/helpers.mjs` now starts Wrangler with `--local`, so the suites also run without a Cloudflare login.

No dependency added.

## Costs, skills and system state (T-031)
- One page, `#/brain/system`, opened from «الإعدادات». Read only, no model call. Three parts:
  - **System state**: AI, heavy work, Telegram, background work, company files. "Ready" needs everything the part depends on (switch, runtime, secret present, budget). It is read from settings and records; nothing is contacted to test it.
  - **This month's cost**: by purpose (workspace chat, Telegram, heavy work, other), the costliest jobs, then by project, person and model. Needs `costs.read`; the split by person is for the owner and the partners (D-038).
  - **Skills library**: stream D's `GET /api/skills`: used in real work, tested with invented data only, or not tried; approved or not; what was not tested.
- `GET /api/workspace/system` (permission `settings.read`): `{ live, costs | null, parts: [{ key, state: ok|off|problem, why?, last_at?, failed? }] }`. Code: `src/api/workspace-system.js`.
- The employee card now shows stream B's `roleProfiles` (`can`, `cannot`, `waiting`, `ask`), added to each role in `GET /api/workspace/roles`. «جرّب أن تطلب» puts the sample request in the message box; the person sends it.

## Boards and talking to one employee (rest of T-037)
- Below the picture, in the overview: work under way with its last progress, approvals and open tasks, the month's cost. They come from `GET /api/workspace/summary`, the same records as «الأعمال», and each opens its page. An open room shows its people instead.
- «تحدث معه» on an employee's card starts a new conversation. While the strip above the message box names the employee, each message carries `role` (chat contract, stream B); «العودة إلى العقل» ends it. A retry keeps its employee. The choice is not kept after a reload, and then the strip is gone too.
- «أجاب: …» under a reply is the `role` the brain returned, never the one the page asked for.

## Security review (T-036, the workspace's part)
Reviewed 2026-12-27 by reading `_worker/src/api/workspace-hq.js`, its sign-in check, `hq-brain.js`, `hq-office.js` and the helpers they use, and by tests over the brain's real code with hostile data put into the answers. The first two holes, the long names and the link without its site were seen failing before the fix.

| Found | Weight | Now |
|---|---|---|
| The name of a file made in a sandbox, or sent by anybody, could carry direction marks, so that a program reads as a PDF in the list and in the downloaded name | Medium | The marks show as `_`, in the page and in the download name |
| A request without a stated size passed the 25 MB check, and messages and settings had no limit; the brain reads a body whole into memory | Low (signed-in people only) | Refused without a size (411); 25 MB for a file, 1 MB for anything else (413) |
| A research source showed only the title it claims, so a link could name one site and lead to another | Low | The site's real name stands beside each link |
| A very long employee title ran out of the office picture | Low | Cut with an ellipsis; the card has it whole |

Looked at and found in order:
- A person the brain does not know gets `hq_no_access` on all 20 listed requests, files included, and `available: false` from `me`. Nothing is stored for them.
- Only the listed methods and addresses pass; the address is rebuilt, so encoded paths and added parameters do not reach the brain. A change needs the page's own header and the same site.
- The brain gets the person's token and content type only: no cookie, no other header. Redirects from it are not followed.
- Files are always downloads, with `nosniff` and a sandboxed policy.
- Answers, job texts, roles, notes and file names become text nodes; the page has no `innerHTML`. A link to `javascript:` is never made.
- Office: names are HTML text over the picture, and colours come from the page's own department list. A department called `__proto__` lands in «أخرى».

Not covered: a live attack on staging, the Cloudflare Access settings, the older parts of the workspace (projects, chat), and the brain itself (stream B's review).

## Speed of the 3D office
Measured 2026-12-27 with `node _worker/test/measure/office-speed.mjs` (Chromium 159, 390×844 at 2x, 35 employees, 4-core container **without a graphics card**). One run:

| Processor slowed | Open | Turn the office, time per picture: median / p95 | Enter a room | JS memory: list / office / after 10 switches |
|---|---|---|---|---|
| 1x | 248 ms | 17 / 17 ms | 54 ms | 1.7 / 2.1 / 2.4 MB |
| 4x | 508 ms | 17 / 33 ms | 99 ms | 1.7 / 2.1 / 2.4 MB |
| 6x | 690 ms | 33 / 50 ms | 166 ms | 1.7 / 2.1 / 2.4 MB |

- Budget at 4x: open under 1 s, p95 under 50 ms, a room under 150 ms, under 5 MB of JS memory and no steady growth over switches. At 6x: open under 1.5 s, p95 under 100 ms.
- Fallback: when more than half of the last 10 turns take over 120 ms to show, the page says so and returns to the ordinary view. It says it once per visit: a person who opens the office again keeps it. The same return happens without WebGL or when the browser takes it away.
- Not measured: a real phone, its graphics memory and its battery. Slowing the processor does not slow the graphics, so the owner's try on a phone still decides T-037.

## Website requests to the brain (T-034, website side)
- `_worker/src/lib/hq-intake.js` sends each saved request through the binding `HQ_INTAKE` (contract: `brain.md`, "Website requests"), in `ctx.waitUntil` after the answer. It sends the reference, services, name, contact and text (type, title, location, details). Attachments are never sent or named.
- Two tries of 10 seconds at most; a `4xx` is not repeated. A failure is logged with the reference only, and the visitor's answer stays as it was. Without the binding nothing runs. Production and staging each bind their own HQ Worker (a unit test holds this).
- A request missed by both tries stays in the dashboard and does not reach the brain later by itself.
- A source of kind `opportunity` in the chat carries the mark «كلام زائر، غير مؤكد».
- Release order: HQ staging with the entrypoint first, then the website's staging Worker.

## Live website release
A merge into `main` deploys (Cloudflare build: `npm run build`, `wrangler deploy`). Only the Worker and the workspace change: no public page, no database migration. New are the bindings `HQ` and `HQ_INTAKE` to `albahrany-hq`. The version live before it is `b8f16d7b-42e8-454b-861c-803529dc9253` (24 December, same code as `main` at 35b7b4c).

**Checks after release**
1. The build for the merge commit succeeded, and `albahrany-website` has both bindings.
2. The home page in the three languages, `/sitemap.xml`, `/admin/` and `/workspace/` open.
3. The owner signs in to the workspace: «العقل» shows in the menu, a message is answered, a file downloads. On a phone the conversations are now under «المزيد». If the section does not show, first check that the secret `HQ_ACCESS_AUD` of `albahrany-hq` equals the website's `WORKSPACE_AUD`: a mismatch hides the section and breaks nothing else. In a tab opened before a fix, "no" is remembered; open a new tab.
4. A colleague without HQ access sees the workspace as before: no «العقل», no card on Home. `#/brain` typed by hand says the account is not added. Each new tab of theirs writes one `access.denied` event in HQ, which is expected. The partners see the section only after their sign-in e-mails are added to HQ.
5. One real form request (Turnstile needs a person): the visitor gets a reference, the dashboard has it, and HQ has one opportunity and one follow-up task. Mark it as a test and close it.

**Rollback**
- `npx wrangler rollback b8f16d7b-42e8-454b-861c-803529dc9253`: the previous code without the two bindings. No data is lost, since no migration ran. Then revert the merge on `main`, or the next push deploys it again.
- To stop only the brain: remove `services` from the top level of `wrangler.jsonc` and merge. The section hides and requests stay in the dashboard.
- Requests already handed over stay in HQ.

## Resume point
T-037 accepted by the owner on staging (2026-12-27). Next: the checks after the live release.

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
- On phones «العقل» takes the place of «ست مها» in the bottom bar, only for people the brain knows; ست مها moves to «المزيد».

## Team page (T-024)
- Every role by department, with its state: working now, last work, never worked, switched off. A tap shows its mission, skills, work done in 30 days and history; the owner can switch it off and on there.
- Working now = an active long job of that role, or a `role.started` without its end that is under 15 minutes old (an older one is a turn that was cut off).
- Nobody is told who asked or what about: history gives the kind and time only, and a private long job is named to its owner only.
- The orchestrator has no switch: the conversation runs through it. Switches for one project stay in the conversation and are not shown.
- A long task that is still active shows its `lastProgress` in the list.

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

## Resume point
Check on staging and on a real phone (keyboard, file picker). Next in this stream: T-031 additions and the Standard / 3D switch for T-037.

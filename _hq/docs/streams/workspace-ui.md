# Stream E: Workspace UI (T-012, T-014)

The brain inside the existing workspace: one navigation item «العقل» with three tabs (conversation, work, settings) and a card on Home. No page per agent or skill. Website files, so the root `CLAUDE.md` applies.

## State (2026-12-26)
Implemented and tested locally (unit, `wrangler dev`, Chromium on a phone and a desktop size). Not deployed. Not verified: the service binding on Cloudflare, a real phone, Iraqi speech with the real speech-to-text service, answers of a real model.

| Part | Where |
|---|---|
| Screens | `_worker/workspace/hq-brain.js`, `hq-brain.css`; hooks in `ws.js`, `index.html` |
| Door from the website Worker to the HQ Worker | `_worker/src/api/workspace-hq.js` (a fixed list of requests; nothing else passes) |
| Summary, approval decisions, settings panel | `_hq/src/api/workspace-ui.js` |
| Dictation: recording -> text for the person to check | `transcribeRecording` in `_worker/src/lib/transcribe.js` |
| Tests | `_hq/test/unit/workspace-ui.test.mjs`, `_worker/test/integration/workspace-hq.test.mjs`, `_worker/test/e2e/workspace-hq.test.mjs`, `_worker/test/hq-stand-in.mjs` (real `_hq` code, scripted conversation) |

## How it works
- The website Worker checks the person's Access token, then passes the same token on; the HQ Worker checks it again and applies its own permissions. No shared secret. Someone who is not in the HQ `users` table sees the workspace exactly as before.
- Each message carries an `externalMessageId`, so sending again after a lost connection never runs a request twice. `inProgress` is asked again every 5 s.
- An answer that arrives while the person is on another page is kept, and they are told.
- Replies, titles and names are written to the page as text only. Files are downloads only.
- Dictation uses the workspace's existing Workers AI speech-to-text, its daily minutes and its monthly budget; the recording and its text are not stored. It starts only when the person records in this conversation; project-chat voice rules are unchanged.
- On phones «العقل» takes the place of «ست مها» in the bottom bar, only for people the brain knows; ست مها moves to «المزيد».

## Interfaces exposed (HQ)
`GET /api/workspace/summary`, `POST /api/workspace/approvals/:id {decision: approved|rejected, note?}` (`apr_...` or a draft `mem_...`), `GET|POST /api/workspace/settings {key, value}`. A decision is taken once, by the named approver or the owner, writes `approval.approved` / `approval.rejected`, and approves or rejects the memory record. Other subject kinds: the stream that asked reads the event or the row.

## Needed at merge (planning thread)
1. `import { routes as workspaceRoutes } from './api/workspace-ui.js'; streamRoutes.push(...workspaceRoutes);`
2. HQ staging secrets: `ACCESS_TEAM_DOMAIN`, and `HQ_ACCESS_AUD` = the AUD of the Access application "Albahrany workspace (staging)" (the website's staging `WORKSPACE_AUD`); the three users with their sign-in e-mails.
3. Deploy the website's staging Worker (`npm run deploy:staging`): `wrangler.jsonc` binds `HQ` to `albahrany-hq-staging` there only. Production has no binding, so the feature stays hidden after any merge to `main` until the owner approves adding it.
4. `memory.rejected` is written in `workspace-ui.js` because the core has no reject function; move it to `lib/memory.js` if preferred.

## Known limits
- `feature.automations` currently stops the daily briefs only; other scheduled work must read it as it is added.
- The model is chosen automatically; the panel lists the enabled ones and offers no picker (a person can ask for a model in the conversation).
- Memory sources are shown by title, without a link: HQ memory has no page in the workspace.
- `_worker/test/helpers.mjs` now starts Wrangler with `--local`, so the suites also run without a Cloudflare login.

No dependency added.

## Resume point
After the staging deploy: check sign-in through the binding, then a real phone (keyboard, microphone, file picker). Next in this stream: T-031 additions and the Standard / 3D switch for T-037.

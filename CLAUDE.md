# Albahrany Group website

Marketing website for Albahrany Group (مجموعة البحراني), a building-services company in Iraq. Its four main divisions, which the site is built around, are:

1. Central cooling & HVAC (`central-cooling.html`), colour-coded blue.
2. Fire protection & suppression (`fire-protection.html`), colour-coded red.
3. Building management systems, BMS (`building-management.html`), colour-coded green. Call it "Building Management" or "Building Management Systems (BMS)". Never call it "data management".
4. Elevators & escalators (`elevators-escalators.html`), colour-coded bronze (`--elev`). Delivered by «سما الأبراج الهندسي للمصاعد والسلالم», one of the group's companies: its name and original logo (`images/sama-alabraj-logo.jpg`, from the owner's company profile) appear on the elevators page only.

Specialist services: refrigeration, after-sales, TAB, energy efficiency, IAQ and tri-generation. Public domain: `albahranygroup.com` (see `CNAME`).

**Live on Cloudflare since 5 Dec 2026** (PR #13). Release steps, backup and rollback: `_worker/DEPLOY.md`. History of the setup: `docs/LOCAL-SESSION-HANDOVER.md`.

## How the site is built

- Static HTML pages, served by a Cloudflare Worker with static assets (`wrangler.jsonc`, `_worker/`). GitHub Pages (Jekyll, from `main`) stays configured as the fallback host. The public pages use no framework; `package.json` holds dev tools only (Wrangler, esbuild, the admin editor).
- **Pages are generated.** Edit the sources in `_build/`, never the root `*.html` files, then run:
  `python3 _build/build.py --check` (Python 3 standard library only).
  - `_build/layout.html` holds the shared `<head>`, top bar, header and navigation, footer, mobile contact bar and SVG icons.
  - `_build/partials/*.html` holds reusable blocks, inserted with `<!--include:name-->`: `cta`, `partners`, `process`, `projects-table` and `specialist`.
  - `_build/i18n/ku.json` holds the Kurdish (Sorani) translation of every English string.
  - `_build/pages/*.html` has one file per page. Each starts with a JSON header (title/desc in ar+en, crumbs, nav key, schema, CTA text vars), followed by the `<main>` content.
  - `<x-photo name="…" alt-ar alt-en sizes>` expands to a `<picture>` using the existing WebP sizes in `images/`.
  - The build also writes `sitemap.xml`. The `--check` flag reports missing English or Kurdish translations, broken links and anchors, duplicate ids, and images without bilingual alt text. It must show "no problems found".
- `assets/site.css` holds the design tokens (top of file) and all components. `assets/site.js` handles the language switch, navigation, project filter and old-anchor redirects.
- Request form: one form on every page (dialog) and on `contact.html`. `assets/request-form.js` holds the logic, `assets/form-config.js` holds the endpoint and the Turnstile site key, and `_build/services.json` is the one list of services (form, schema, Worker). The build copies it to `assets/services.json` and writes `_worker/src/generated/site.js`.

## Worker, admin and blog (`_worker/`)

- `src/index.js` routes: `POST /api/requests` (saves to D1, attachments to the private R2 bucket), `/admin/` and `/api/admin/*` (Cloudflare Access JWT verified in the Worker, `ADMIN_EMAILS` allowlist, fails closed), `/blog/`, `/en/blog/`, `/ku/blog/` (rendered on the server), `/media/*` (public blog images) and `/sitemap.xml` (static pages plus published posts).
- Workspace V2 (from 2026-12-12) is designed in `docs/workspace-v2/concepts_brief.md` (approved): sections, file moves, agenda, corporate memory mirrored to a private GitHub repository. Follow it. **Concluded on 2026-12-13** (phases 0–6, PRs #25–#33) and now in pilot operation with real staff: fix what the pilot finds, but start no new phase or feature without the owner. Two operational acceptance checks are pending (physical-phone notifications, Iraqi Arabic transcription): `_worker/DEPLOY.md`, "Workspace V2 status".
- `workspace/` + `src/api/workspace.js` is the temporary staff file workspace at `/workspace/` (Arabic, mobile first): project folders, private files (R2 bucket bound as `WS`), one checklist and one chat per project (`src/api/workspace-chat.js`; ordinary messages expire after 7 days, starred ones are kept; voice messages up to 60 s, WebM/Opus 24 kbit/s as recorded by the browser, R2 prefixes `chat-voice/` with an 8-day lifecycle rule and `chat-kept/`), in-browser preview of PDFs, photos and videos (`?view=1`, private, no copies), behind its own Access app (email one-time code). Details, adding employees and export: `_worker/DEPLOY.md`.
- A project has transactions («المعاملات», tab in the project; `src/api/workspace-deals.js`, `src/lib/deals.js`, tables `ws_deals` and `ws_deal_items`; the older `ws_deal_steps` is kept and no longer read): one card for each line of work with a client, with the offer's reference, who is responsible, an optional folder of the project, the next follow-up date and its own list of steps. A new transaction starts from the suggested list (from the client's request to the handover); people rename, add, remove and reorder its steps, name who is responsible for a step and tag it. A step is recorded only by a person, with the date and name they state; nothing is worked out from the files, and an offer is never shown as a contract. A recorded step is not removed until its record is cleared. Staff close a transaction, only the administrator deletes one.
- The workspace has a company-wide supplier register («الموردون», `#/suppliers`; `src/api/workspace-suppliers.js`, `src/lib/suppliers.js`, tables `ws_suppliers` and `ws_supplier_log`): a profile for each supplier (what it supplies, place, contact, a rating, tags, notes without prices) and a log of what was exchanged with it (price request sent, follow-up, reply, offer received, refusal, returned message), each entry tied to a project when it has one. The state beside a supplier («ننتظر رده», «أرسل عرضاً»…) is worked out only from the log entries people wrote, per subject; nothing is read from mail or files. Staff add and edit; only the administrator deletes.
- A file's category (`src/lib/file-index.js`) is its paper type, with a direction for the company where it has one: received («وارد»: client's request, supplier offers, incoming letters), issued («صادر»: price requests to suppliers, Al Bahrany offers, outgoing letters) or internal (studies). A project has a summary («ملخص المشروع», `src/api/workspace-brief.js`, `src/lib/brief.js`, table `ws_project_briefs`): a stage and a short text shown by a button under the project's name. The site never writes it (no AI); it is written from the company's Claude project or by the administrator, and it does not replace the transactions.
- The workspace has a shared company agenda (`src/api/workspace-agenda.js`, `src/lib/agenda.js`; Baghdad time, reminders on Home, optional phone notifications by payload-less Web Push with the secret `VAPID_PRIVATE_JWK` and `workspace/sw.js`, cron every 5 minutes). Details: `_worker/DEPLOY.md`.
- The workspace has a corporate memory («ذاكرة الشركة»; `src/api/workspace-memory.js`, `src/lib/memory*.js`, `src/lib/github.js`): records with versions, approved only by people in the secret `MEMORY_APPROVER_EMAILS` (never by AI), a content scan, and a one-way mirror of approved records to a private GitHub repository through a GitHub App limited to that repository (`MEMORY_REPO`, secrets `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`). D1 is the authority; GitHub edits are flagged, never imported. Records marked «في مساحة العمل فقط» never leave D1. Details: `_worker/DEPLOY.md`.
- «ست مها», the workspace's first AI assistant, was removed on 2026-12-27 (owner decision); the company brain (next line) replaces her. Her tables in D1 (`ws_ai_*`) and `ws_files.ai_ok` are kept and unused, except `ws_ai_usage` (the speech-to-text budget). What stayed: alerts by database rules, no AI (`src/api/workspace-alerts.js`), the daily tidy-up (`src/api/workspace-tidy.js`) and speech to text for dictation (`src/lib/transcribe.js`, off). Bringing her back: `_worker/DEPLOY.md`, "The former assistant".
- `workspace/ws-art.js` draws the workspace's pictures as SVG, from data only: an employee's face by role and department (also the colours of the 3D office figures) and a project's building by its progress. Every employee is shown with name or job without opening anything, in the list and in the 3D office.
- The workspace shows the company brain (ALBAHRANY AI HQ, `_hq/`) to the people it knows: `workspace/hq-brain.js`, `workspace/hq-brain.css` and `src/api/workspace-hq.js`, which passes a fixed list of requests on with the person's own Access token through the service binding `HQ` (production and staging each bind their own HQ Worker; without it the section is hidden). Saved website requests go to it through `HQ_INTAKE` (`src/lib/hq-intake.js`). Dictation there becomes text through Workers AI and is not stored. Details: `_hq/docs/streams/workspace-ui.md`.
- `admin/` is the staff dashboard (Arabic only): Requests & Studies, and Blog Management with a TipTap editor bundled by `scripts/build-admin.mjs`. Pasted HTML is always sanitized on the server (`src/lib/sanitize.js`).
- `migrations/` holds the D1 schema. `seed/drafts.json` holds the 12 initial articles; `npm run seed:sql` turns them into drafts only, never published.
- Secrets live only in Cloudflare (`wrangler secret put`): `TURNSTILE_SECRET`, `HASH_SALT`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ADMIN_EMAILS`, `WORKSPACE_AUD`, `WORKSPACE_ADMIN_EMAILS` (workspace administrators, separate from the dashboard's `ADMIN_EMAILS`), `VAPID_PRIVATE_JWK` (agenda phone notifications), `MEMORY_APPROVER_EMAILS`, `MEMORY_AUTHOR_NAMES`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (corporate memory). Never in the repo.
- Tests: `npm test` (unit), `npm run test:integration` (local `wrangler dev`), `node --test _worker/test/e2e/*.test.mjs` (Playwright). Run `npm run build` before deploying; `npm run deploy:staging` uses separate staging data.
- Attachments are never public. Do not add an email service or notifications without the owner's approval.
- `_config.yml` keeps `CLAUDE.md` out of the published site. Folders starting with `_` or `.` are never published.
- `_hq/` is a separate project that only shares this repository: ALBAHRANY AI HQ, the company brain Worker (`albahrany-hq`, own D1 and R2). It is never published (`.assetsignore`) and has its own rules: read `_hq/CLAUDE.md` and `_hq/docs/COORDINATION.md` before touching it.

## Language

Arabic is the default (`lang="ar" dir="rtl"`) at the original URLs. The build also pre-renders English (`/en/…`, `lang="en"`, LTR) and Kurdish Sorani (`/ku/…`, `lang="ckb"`, RTL), each with canonical and `hreflang` links (ar, en, ku, x-default → Arabic). The language menu links between them. Page sources stay in one file:
- Arabic text lives in the element.
- English lives in `data-en`, with `data-en-label`, `data-en-alt`, `data-en-placeholder` and `data-en-title` for attributes.
- Kurdish lives in `_build/i18n/ku.json`, keyed by the English text. The build adds the matching `data-ku` / `data-ku-*` attributes, so page sources stay bilingual. **If you change an English string, update its key in `ku.json`** (the check reports any English text with no Kurdish). The Kurdish was drafted without native review; have a native Sorani speaker review `ku.json`.
- JavaScript strings (form messages in `assets/request-form.js`, filter and menu labels in `assets/site.js`) carry `ar`, `en` and `ku` versions.
- An element with `data-en` must contain text only, no child tags.
- The visitor's choice is stored in `localStorage` (`ab-lang`: `ar`, `en` or `ku`).

Never edit the generated `en/` and `ku/` folders. Use logical CSS properties. Phone numbers, emails and Latin names in Arabic or Kurdish text get `dir="ltr"`.

## Non-negotiable rules

1. **Company facts come only from this repo.** Do not invent or "improve" services, projects, clients, partners, numbers, years, certifications or contact details. Ask the owner when a fact is missing. Fire protection and BMS have no project list in the repo, so do not add one without owner-supplied facts.
2. **All languages, everywhere.** Every visible string, `aria-label`, `alt` and form message needs Arabic, English and Kurdish.
3. **Keep public URLs.** The 15 public Arabic `.html` URLs (13 original pages, `services.html` and `elevators-escalators.html`) and their `/en/` and `/ku/` copies are in the sitemap. GitHub Pages (the fallback) cannot redirect server-side, so any URL change needs an owner-approved plan. Keep the in-page anchor ids that older links use (`#systems`, `#choose`, `#products`, `#method`, `#faq`, `#process` and others).
4. **The contact form must never claim delivery it did not make.** With no endpoint it only prepares the message, and the visitor sends it by WhatsApp or email.
5. **Read before you design or edit**, and present major design or architecture changes to the owner first.
6. **Commits and pushes to unpublished branches are pre-approved** (owner, 24 Nov 2026): commit and push finished work without asking. **Merging into `main` is a deploy** and still needs the owner's approval each time, as do new dependencies and third-party plugins.
7. **Do not delete** images or content because they look unused. Verify references first. `images/favicon-512.png` is unreferenced but kept.

## Skills (in `.claude/skills/`)

- `albahrany-discovery-ia-ux`: goals, audiences, scope, site map, navigation, journeys, inquiry flows.
- `albahrany-brand-design-system`: visual direction, tokens, components, layouts, responsive behaviour.
- `albahrany-bilingual-content`: Arabic and English copy, RTL/LTR, language switching, claim accuracy.
- `albahrany-frontend-build`: implementation in `_build/`, accessibility, performance, images.
- `albahrany-seo-migration-deploy`: metadata, structured data, sitemap, URLs and redirects, GitHub Pages, rollback.
- `albahrany-qa-review`: visual, responsive, functional, language, accessibility and content review.

The official Anthropic `frontend-design` plugin may be used for visual craft. Where it differs from these rules, the project rules win.

## Redesign working rules (branch `redesign`)

- Local preview: `python3 -m http.server 8000` from the repo root (or `npx serve .`). A local server also serves `_build/` and `CLAUDE.md`; GitHub Pages does not.
- Colours, spacing, type sizes, radii and motion values come only from the `:root` custom properties in `assets/site.css`. No new hard-coded hex values or inline `style=""` (the `--cap` data variable on capacity bars is the one exception).
- Logical CSS properties only (`inline`/`block`, `inset-inline-*`). No `left`/`right`; where a physical value is unavoidable (gradients, transforms), pair it with a `[dir]` rule.
- No React, Tailwind, bundler or framework. The only build is `_build/build.py`.
- Audit reports and screenshots go under `.webdev-studio/` (git-ignored, never published).
- Never push to `main`: GitHub Pages publishes it, so a push is a production deploy.
- Fonts are IBM Plex Sans Arabic (400, 600) and IBM Plex Sans (variable, 400–600), served from `assets/fonts/` and cut down to the Arabic block and Latin. No Google Fonts request and no third weight. Text is never smaller than `--fs-2xs` (13px).
- Breakpoints are `max-width` 479 / 767 / 1023 / 1279 only (`min-width` 768 / 1024 / 1280 for the opposite side).
- Motion: no reveal-on-scroll and no card lift. The capacity bars and the system chain are the only animated moments, and both stop.

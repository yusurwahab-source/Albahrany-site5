# Albahrany Group website — handover to the local Claude Code session

Written 2026-12-05 by the cloud session that built this update. It is the single source of truth for
finishing the project: you should not need the cloud conversation. Read `CLAUDE.md` first (house rules),
then this file, then `_worker/DEPLOY.md`.

The repository is **public**. Nothing in this file is secret. Never add tokens, passwords, cookies,
personal email addresses, client data or raw Search Console exports to the repo.

---

## 0. Update 2026-12-05: live on Cloudflare

The local session finished sections 6–8. The site is live on the Worker `albahrany-website` behind
Cloudflare (zone Active, nameservers moved at Namecheap, mail records kept). Staging and production
were tested end to end; test data was removed. The current state, release steps, backup and rollback
are in `_worker/DEPLOY.md`, which now supersedes sections 1, 6 and 7 below for day-to-day work.
Sections 1–9 are kept as the history of how it was set up.

Open items for the owner:
- No DMARC record yet (suggested separately; not created during the move).
- Access offers only the account's existing login method (no One-time PIN), to avoid changing the
  login options of other projects in the same Zero Trust organisation. *(Update 2026-12-12: One-time PIN
  was added for the staff workspace only; every other app was pinned to its existing login. See
  `_worker/DEPLOY.md`, "Staff workspace".)*
- A native Sorani review of `_build/i18n/ku.json`.

## 1. Status at a glance (as written before the deploy)

| Item | Value |
|---|---|
| Repository | https://github.com/yusurwahab-source/Albahrany-site5 (public; default branch `main`) |
| Working branch | `claude/hopeful-thompson-viq5k0` |
| Pull request | https://github.com/yusurwahab-source/Albahrany-site5/pull/13 (open, draft, mergeable) |
| Last code commit before this handover | `b0cc53d422d0beb2ff13ce3ab76971ebb68a570f` (the handover commit adds only this file and the PR text) |
| Live site now | https://albahranygroup.com on **GitHub Pages**, built from `main` @ `b7981c44db3968836e1ff3f471876782d75ec2a3` (merge of PR #12). DNS still at Namecheap. |
| Cloudflare | **Nothing created yet.** Blocked on API-token permissions (section 6). |
| Namecheap | **Nothing changed.** Nameservers still `dns1/dns2.registrar-servers.com`. |
| Do not touch | PR #5 (do not close, merge or edit). Anything of GIN CASH or other projects in the Cloudflare account. |

**Development is complete and tested locally.** What remains is infrastructure: Cloudflare resources,
staging test, DNS move, production deploy, merge, verification and the final Arabic report.

### Done
- Per-language static pages: Arabic at the original URLs, English under `/en/`, Kurdish under `/ku/`
  (`lang="ckb"`), with canonical, reciprocal hreflang (ar, en, ku, x-default → Arabic) and a 45-URL sitemap.
- Structured data: `HVACBusiness` replaced with `["Organization","LocalBusiness"]` plus `Service` entries.
- New page `elevators-escalators.html` (+ `/en/`, `/ku/`) for Sama Al-Abraj, under specialist services,
  with cards on the home page and `services.html`, and a link from `projects.html`.
- One request form (dialog on every page, inline on `contact.html`) posting to the Worker API.
- Cloudflare Worker: request API, admin dashboard (two sections), server-rendered blog, `/media/`,
  dynamic sitemap, security headers.
- 12 Arabic article drafts (`_worker/seed/drafts.json`), loaded as drafts only.
- Tests: build check, 6 unit, 24 integration and 3 end-to-end tests, all passing. Lighthouse before and after.
- Docs: `CLAUDE.md` (updated), `_worker/DEPLOY.md`, this file.

### Not done
1. Cloudflare: zone, D1, R2, Turnstile widget, Access app, secrets, staging deploy, production deploy.
2. Real Turnstile site key in `assets/form-config.js` (currently empty, see 6.5).
3. Real D1 `database_id`s in `wrangler.jsonc` (currently placeholder zeros).
4. Staging tests against real Cloudflare.
5. DNS move to Cloudflare (Namecheap nameservers), with mail kept working.
6. Merge PR #13, production verification, Search Console follow-up, final Arabic report.

### Blockers
- The saved Cloudflare API token is valid (`/user/tokens/verify` → active) but has **no account or zone
  permissions**: `GET /accounts` and `GET /zones?name=albahranygroup.com` both return empty lists.
- R2 and Zero Trust may need one-time activation in the dashboard (free plans, card already on file).
- The cloud session had no browser login for Cloudflare or Namecheap. The local session can use the browser.

---

## 2. The owner's requirements and decisions (all approved)

### Scope and identity
- Expand the site; **do not redesign**. Keep the Albahrany logo, colours, fonts, layout, home page, menus,
  services, projects, content, URLs and the language system. New parts must look native.
- Allowed: performance, mobile, accessibility, image quality, SEO, security and bug fixes. Not allowed:
  identity changes, removing services or projects, new paid subscriptions, unrequested features,
  broad refactors, unconfirmed claims (agencies, certifications, projects).
- Do not overengineer. Minimise costs. Work independently and batch questions to the owner.

### Elevators & Escalators (Sama Al-Abraj)
- Service name: **المصاعد والسلالم الكهربائية / Elevators & Escalators** (Kurdish in `ku.json`).
- Company: **شركة سما الأبراج الهندسي للمصاعد والسلالم الكهربائية**, «إحدى شركات مجموعة البحراني».
- The Sama name (and logo, when supplied) appears **only on the elevators page**: not in the header or
  footer, no separate site, no separate dashboard. Group contact details; all requests go through the
  unified form; central administration receives everything.
- The English name of Sama and its relation to "LT Lifts" are **unconfirmed**. The page uses the Arabic
  name only. The owner said missing logo or non-essential business details must not block the project.
- Source of facts: the company profile PDF `الرسالة التعريفية 2026.pdf` (owner has it; not in the repo).
- 36 completed jobs listed in `#works` (table with filters: health, government, commercial, residential,
  public). Private homes are described generally, without owners' names.
- Escalators are shown as a **service only**, with no executed escalator projects claimed.
- Brands named neutrally, with no logos and no agency claims: WITTUR/SELECOM, ViTAL, BSB, HAS.
  Alberto Sassi is mentioned in the profile but not shown. Do not show the Shidler College of Business
  logo or unknown logos.
- No "response within 24 hours" promise and no guarantees.

### Photos (7 supplied by the owner in the cloud chat)
| # | Photo | Decision | File |
|---|---|---|---|
| 3 | Car frame in a steel shaft | Used | `images/lift-car-frame*` |
| 6 | Cabin in a brick shaft | Used | `images/lift-cabin-shaft*` |
| 2 | Panoramic cabin in a factory | Used, neutral caption, no location claimed | `images/lift-panoramic-cabin*` |
| 4 | Machines and components | Used, **cropped to remove the Arkel brand**; caption is general ("Lift mechanical components") as the owner decided | `images/lift-machines*` |
| 1 | Looks AI-generated or rendered | Excluded: real photos only | — |
| 5 | 3D catalogue render | Excluded: not a real job photo | — |
| 7 | YOLARE trade-show photo with a large logo | Excluded: third-party branding, not company work | — |

Processed files: `.jpg` 900 px (q80, progressive, EXIF removed) plus WebP 480/900 (machines: 480/615).
The originals stay with the owner. More real photos can be added later with `<x-photo>`.

### Unified request system
- One form for every page. The current page's service is preselected, and several services can be chosen.
  Types: study, project, quote, consultation, inquiry (`_build/request-types.json`). Services come from one
  list, `_build/services.json`.
- Fields: name or company, phone (required), email, location, title, type, services, details (required),
  attachments.
- Server: saved in D1, unique reference `AB-YYYY-NNNN` (year in Baghdad time), date and source page
  recorded, clear confirmation shown.
- WhatsApp and email stay as fallbacks and are **never** reported as saved. **No email notifications,
  no Resend**, and no external form or CRM platforms.

### Dashboard: exactly two sections
1. **Requests & Studies**: statuses New/Under Review/In Progress/Completed/Archived
   (`new/review/progress/done/archived`), unread tracking, search, filters (type, service, status,
   unread), notes, history, secure attachment download.
2. **Blog Management**: WYSIWYG editor (TipTap) that accepts pasted ChatGPT or Claude content, with
   server-side sanitizing. Drafts, preview, publish/unpublish, scheduling, delete with confirmation,
   categories, cover and inline images, translations (ar/en/ku), SEO title and description, slug and alt.

A summary on the dashboard home is allowed, but no third section (no SEO, CRM, finance or staff sections).
Login is **Cloudflare Access**, verified again in the Worker. Hiding the URL is not protection, and
workers.dev and direct links must not bypass Access. The admin UI is Arabic only (staff-facing).

### Blog
- Rendered on the server per language: `/blog/`, `/en/blog/`, `/ku/blog/`, with categories, pagination,
  related posts, related services and the form.
- The sitemap updates automatically, and drafts are never public or indexed.
- **The 12 initial articles stay drafts** until the owner reviews them. Waiting for that review must not
  delay the release.

### SEO
- Independent, indexable URL per language, rolled out with low risk and keeping every old URL.
- Correct canonical, hreflang and sitemap. Fix `HVACBusiness`. Local SEO for Iraq without
  doorway pages per city. No keyword stuffing.
- Clicks to the home page are **36/46 = 78.26%** (not 87%). Do not assume which pages are unindexed.
- Keep the Search Console baseline (section 9) for 30, 60 and 90-day comparison.

### Performance
Keep the Phase 0 baseline (live, Lighthouse mobile lab): home **98**, LCP **2.0 s**; refrigeration
**100**, LCP **1.5 s**; CLS **0**. Do not load dashboard or editor code on public pages.

### Infrastructure, cost and security
- Use the **existing** Cloudflare account (it also hosts GIN CASH and other projects). Do not create
  a new account.
- Isolated resources: `albahrany-website`, `albahrany-db`, `albahrany-website-media`, `albahrany-private-files`,
  with separate staging resources. Separate secrets, a separate Access app and a scoped token.
  **Never modify, delete or reuse GIN CASH or other projects' resources.** No Global API Key.
- Free tiers only; the card already on file may be used to activate free tiers. No new subscriptions,
  upgrades, purchases or new cards without the owner. No KV for attachments. Upload and rate limits set.
- Namecheap: domain `albahranygroup.com` only. Before any change: back up DNS, record the nameservers,
  check mail and verification records, check DNSSEC, test on staging and have a rollback plan. After that,
  the move is pre-approved. Do not transfer the domain or change its owner or renewal settings.
- Email: Namecheap Private Email must keep working (MX, SPF, DKIM, DMARC, verification records). Do not
  enable Cloudflare Email Routing. Do not change the provider or delete mailboxes.
- Keep GitHub Pages as a fallback. A rollback must lose no requests, articles or attachments.
- Never ask for passwords in chat. No secrets or client data in GitHub or reports. No CI that runs
  often or costs much. Do not bypass branch protection.

---

## 3. Architecture

### Before
Static HTML generated by `_build/build.py` (Python standard library), published by GitHub Pages from `main`.
Languages were client-side switches on one URL. The contact form opened WhatsApp or email.

### Now (this branch)
```
Browser ──► Cloudflare (zone albahranygroup.com) ──► Worker "albahrany-website"
                                                     ├─ static assets binding ASSETS (repo root, see .assetsignore)
                                                     ├─ D1 "albahrany-db"            (binding DB)
                                                     ├─ R2 "albahrany-website-media"         (binding MEDIA, public via /media/)
                                                     └─ R2 "albahrany-private-files" (binding FILES, never public)
Cloudflare Access protects /admin* and /api/admin* (and the Worker verifies the Access JWT again).
Turnstile protects POST /api/requests in production.
GitHub Pages keeps serving `main` as a fallback host (form falls back to WhatsApp/email there).
```

`wrangler.jsonc` sets:
- `workers_dev: false` and `preview_urls: false` in production, so there is no bypass host.
- `assets.html_handling: "none"`, so `.html` URLs stay exactly as they are.
- `run_worker_first` sends everything except `/assets/*`, `/images/*`, `/favicon.ico` and `/robots.txt`
  through the Worker.
- Custom domains for the apex and `www`. The Worker redirects `www` to the apex with a 301.
- `env.staging` (`albahrany-website-staging`, workers.dev on) uses `albahrany-db-staging`,
  `albahrany-website-media-staging` and `albahrany-private-files-staging`.

### Technologies
- Python 3 standard library (static build).
- Cloudflare Workers, D1, R2, Access and Turnstile.
- Wrangler 4.171.0.
- esbuild 0.28.2, which bundles TipTap 3.35.1 (MIT) for the admin only.
- Node 22, with `node:test` for tests and Playwright with Chromium for end-to-end tests.

The public site uses no framework. All JavaScript is vanilla.

### Main files
| Path | Purpose |
|---|---|
| `_build/build.py` | Builds all pages in ar/en/ku, `sitemap.xml`, `_headers` (CSP), `assets/services.json`, `_worker/src/generated/site.js` (page shells, UI strings, CTA, CSP for the Worker). `--check` validates. |
| `_build/layout.html`, `_build/partials/*`, `_build/pages/*` | Page sources (never edit root/en/ku HTML). |
| `_build/i18n/ku.json` | Kurdish strings keyed by English. |
| `_build/services.json`, `_build/request-types.json`, `_build/blog-ui.json` | Single sources for services, request types and blog UI strings. |
| `assets/request-form.js`, `assets/form-config.js` | Form logic, and its only settings (endpoint, Turnstile site key, limits, fallbacks). |
| `_worker/src/index.js` | Router. |
| `_worker/src/api/requests.js` | Public request API. |
| `_worker/src/api/admin.js` | Admin API. |
| `_worker/src/blog/render.js` | Blog HTML, related posts and sitemap. |
| `_worker/src/lib/auth.js` | Access JWT verification. |
| `_worker/src/lib/sanitize.js` | HTMLRewriter allowlist sanitizer. |
| `_worker/src/lib/files.js` | Upload checks by magic bytes. |
| `_worker/src/lib/ratelimit.js` | D1 fixed-window rate limits on hashed IPs. |
| `_worker/src/lib/util.js` | Headers, escaping and helpers. |
| `_worker/admin/*` | Dashboard (`index.html`, `admin.css`, `admin.js`, `editor.js`), bundled into `_worker/src/generated/admin-assets.js` by `_worker/scripts/build-admin.mjs`. |
| `_worker/migrations/0001_init.sql` | D1 schema. |
| `_worker/seed/drafts.json`, `_worker/scripts/seed-sql.mjs` | 12 drafts, turned into idempotent SQL that inserts drafts only. |
| `_worker/test/{unit,integration,e2e}` | Tests; `helpers.mjs` starts `wrangler dev` with a throwaway D1 and a test JWKS. |
| `_worker/DEPLOY.md` | Release, DNS and rollback reference. |
| `.assetsignore` | Keeps `_build`, `_worker`, `docs`, `.dev.vars*`, package files, `CLAUDE.md`, `wrangler.jsonc` and `.git` out of public assets (verified 404 locally). |
| `_config.yml` | GitHub Pages exclusions (also `docs/`). |

### Database (D1, `_worker/migrations/0001_init.sql`)
- `counters`: per-year reference counter.
- `requests`:
  - Columns: ref (UNIQUE), idem (UNIQUE), created_at, updated_at, type (CHECK), services (JSON),
    name, phone, email, location, title, details, lang, page, source, status (CHECK), read_at, file_count.
  - `idem` is the browser's idempotency key, so a retried send returns the same reference.
- `request_files`: r2_key in the private bucket, name, type, size.
- `request_notes`.
- `audit_log`: status changes, notes and downloads.
- `rate_limits`.
- `categories`: 5 seeded (central-cooling, refrigeration, fire-protection, building-management, elevators).
- `posts`: category, services JSON, cover_key, review_notes (internal).
- `post_translations`:
  - One row per language. Unique (post_id, lang) and (lang, slug).
  - Status is draft or published. A `published_at` in the future means scheduled.
- `media`: r2_key, size, dimensions and alt text in ar/en/ku.

Apply with `npx wrangler d1 migrations apply <db> --remote [--env staging]`. There is only one migration.
Later schema changes must be **new** migration files, never edits to 0001.

### Public API
`POST /api/requests` (multipart). It runs these checks in order:
1. Same-origin check.
2. Size and content-type checks.
3. Rate limit: 6 per hour and 20 per day per hashed IP.
4. Honeypot field `website`.
5. Field validation, with messages in ar, en or ku.
6. File checks: at most 5 files, 10 MB each and 25 MB in total. Allowed types are pdf, jpg/jpeg, png,
   webp, dwg, dxf, doc/xls and docx/xlsx, and the content must match the file type.
7. Turnstile: required in production; skipped when ENVIRONMENT ≠ production.
8. Idempotency key.

It then stores the files at `requests/REF/uuid.ext` in FILES, inserts the rows, and removes the stored
files if the insert fails.

| Status | Body or meaning |
|---|---|
| 201 | `{ok, ref}` |
| 422 | `{fields}` |
| 429 | Rate limit |
| 403 | Origin or challenge failed |
| 413 | Body too large |
| 415 | Wrong content type |
| 500 | Storage failed |
| 405 | Any method other than POST |

### Admin (all behind Access plus Worker JWT check)
- `/admin/` (UI) and `/admin/preview/:id/:lang` (noindex preview).
- API under `/api/admin/`. Write requests need the header `X-AB-Admin: 1` and a same-site Origin (CSRF).

| Area | Endpoints |
|---|---|
| Overview | `GET me`, `GET summary` |
| Requests | `GET requests` (q, status, type, service, unread, page), `GET requests/:id` (marks it read), `PATCH requests/:id` (status, or `unread: true`), `POST requests/:id/notes` |
| Attachments | `GET files/:id`: attachment download with `no-store`, sandbox CSP, audited |
| Categories | `GET`/`POST`/`PUT`/`DELETE categories` (delete is refused when the category is in use) |
| Posts | `GET`/`POST posts`, `GET`/`PUT posts/:id`, `POST posts/:id/:lang/publish` (optional `{at}` schedules it), `POST posts/:id/:lang/unpublish`, `DELETE posts/:id/:lang`, `DELETE posts/:id?confirm=ID` |
| Media | `GET`/`POST media` (images only, content checked) |
| Sanitizer | `POST sanitize` |

### Authentication and protection
- `verifyAccess` fails closed. It needs `ACCESS_TEAM_DOMAIN` (`*.cloudflareaccess.com`), `ACCESS_AUD` and
  `ADMIN_EMAILS`.
- It reads the JWT from `Cf-Access-Jwt-Assertion` or the `CF_Authorization` cookie.
- Checks: RS256 with keys from the team's `/cdn-cgi/access/certs` (cached 10 minutes), aud, iss,
  exp and nbf (±30 s), and the email in the allowlist (case-insensitive).
- The test JWKS is used only when `ENVIRONMENT=test`.
- Logout link: `/cdn-cgi/access/logout`.

Other protections:
- The sanitizer allowlists tags and attributes, drops dangerous elements together with their content,
  only allows https, mailto, tel or site-relative links, adds `rel="noopener nofollow"` to external links,
  and only accepts images from `/media/`.
- Admin pages and the API are `noindex`. `robots.txt` disallows `/admin/` and `/api/`. The sitemap never
  includes drafts.
- Every response carries security headers and a CSP.

### Staging vs production
| | Staging | Production |
|---|---|---|
| Worker | `albahrany-website-staging` on workers.dev | `albahrany-website` on custom domains only |
| Data | `*-staging` D1 and R2 | Production D1 and R2 |
| Turnstile | Off (server skips it) | Required |
| Access | Own Access app on the workers.dev host (otherwise `/admin` fails closed with 401) | App for apex and www, paths `/admin` and `/api/admin` |

Never copy production data into staging.

---

## 4. Tests and quality (results from 2026-12-05, branch `b0cc53d`)

| Check | Command | Result |
|---|---|---|
| Static build + checks (translations, links, anchors, ids, alt, unfilled `{{placeholders}}`) | `python3 _build/build.py --check` | no problems found (46 pages, 16 per language incl. 404) |
| Admin bundle | `node _worker/scripts/build-admin.mjs` | OK (editor.js 442 KB, admin only) |
| Unit | `npm test` | 6/6 pass |
| Integration (local `wrangler dev`, throwaway D1/R2) | `npm run test:integration` | 24/24 pass |
| End-to-end (Playwright, Chromium) | `node --test _worker/test/e2e/*.test.mjs` | 3/3 pass |

The 24 integration tests cover:
- **Requests**: a valid request with a PDF; idempotency; increasing references; per-field 422; content
  that doesn't match the file type; files outside the allowed list; more than 5 files; another origin;
  the honeypot; POST only; 429 rate limit.
- **Access**: refused without a token; header or cookie login with a case-insensitive email; CSRF.
- **Requests in the admin**: list, search, read, status, notes, files; attachments have no public URL.
- **Articles**: sanitized on save; drafts private and preview admin-only; published pages carry canonical,
  hreflang and JSON-LD; lists, categories, sitemap and related posts; scheduling and unpublishing; unique
  slugs and delete confirmation.
- **Images**: upload checks and serving from `/media/`.
- **Old addresses** keep working.

The 3 end-to-end tests:
1. A visitor sends the form on `/en/elevators-escalators.html` with a PDF and gets a reference.
2. The admin finds the request, changes its status, and adds a note with an XSS payload, which is
   shown as text.
3. The admin pastes formatted HTML into the editor and publishes it; the public page is sanitized and
   has no console errors.

To run the end-to-end tests on a new machine, install Playwright temporarily:
`npm i --no-save playwright && npx playwright install chromium`. It is not a declared dependency, and
adding one needs owner approval.

### Lighthouse (mobile, simulated slow 4G)
- **Baseline:** live GitHub Pages, 2026-12-04. Home 98, LCP 2.0 s, CLS 0, TBT 130 ms. Refrigeration 100,
  LCP 1.5 s.
- **Comparison:** local gzip server, `main` vs branch, median of 3 runs:

| Page | main | branch |
|---|---|---|
| `/` | 98 / 2.3 s / CLS 0 | **99 / 2.2 s / CLS 0** |
| `/refrigeration.html` | 99 / 1.8 s / 0 | **100 / 1.7 s / 0** |
| `/elevators-escalators.html` | — | 100 / 1.7 s / 0 |
| `/en/` | — | 100 / 1.7 s / 0 (after fix) |
| `/ku/` | — | 99 / 2.2 s / 0 |
| `/contact.html` | — | 100 / 1.7 s / 0 |
| `/ku/services.html` | — | 97 / 2.5 s / 0 |

- Accessibility, best practices and SEO scored **100** on every page measured.
- Without compression the CSS looked heavier (+9 KB raw), but compressed it adds only **+1.6 KB**.
- These are lab numbers only. There is no field (CrUX) data.

### Fixes that came out of testing
- `/en/` had CLS 0.028 because the Latin font loaded late. English pages now preload `plex-sans-var.woff2`,
  which brought CLS to 0.
- `--check` now reports unfilled placeholders in published pages.
- Sanitizer: a removed element could come back through `removeAndKeepContent`, so the DROP list moved
  into the single `*` handler.
- Fixes to the test helpers.

### Re-run before deploy, and on staging and production
- The four commands above.
- `curl` checks:
  - `/admin/` and `/api/admin/me` without Access → 401 or the Access login.
  - The workers.dev production host must not exist.
  - `/_worker/…`, `/CLAUDE.md` and `/wrangler.jsonc` → 404.
  - `/sitemap.xml` is valid with 45+ URLs.
  - `robots.txt`.
  - `/en/`, `/ku/` and the hreflang tags.
  - `www` → apex 301.
  - Old extensionless URLs → `.html` 301.
- On staging: one real request with an attachment → it appears in the dashboard → download works → the
  data survives a redeploy.
- A blog post published on staging appears in the list, the sitemap and related posts; unpublishing
  removes it.
- Lighthouse on production home and refrigeration against the baseline.

### Not run yet
- Anything on real Cloudflare: staging, Access, Turnstile, custom domains, SSL.
- Mail delivery tests after the DNS move.
- Search Console after launch.
- A native Kurdish review of `ku.json` (the translation was drafted without one).

---

## 5. SEO and Search Console

### Baseline
From the owner's Google Search Console export of 2026-12-05 (web search, last 3 months). The raw files
are with the owner and were not committed.

- **Period:** 2026-09-08 to 2026-12-02 (86 days).
- **Totals:** 46 clicks, 715 impressions, CTR 6.43%, average position 15.7 (impression-weighted).
- **Home page:** 36 of 46 clicks (**78.26%**), 247 impressions, position 6.85.
- **Mobile:** 37 clicks and 431 impressions (80.4% of clicks), position 11.7.
  **Desktop:** 9 clicks and 284 impressions, position 21.8.
- **Iraq:** 29 clicks and 236 impressions, CTR 12.3%, position 7.45.
- **By month:**

  | Month | Clicks | Impressions | Position |
  |---|---|---|---|
  | Sep | 18 | 74 | 18.9 |
  | Oct | 6 | 178 | 22.5 |
  | Nov | 18 | 402 | 12.8 |
  | Dec 1–2 | 4 | 61 | — |

- **Indexing:** 12 indexed and 3 not indexed (since 2026-11-10). The submitted sitemap had 14 URLs.
- **Coverage:** "Alternate page with proper canonical tag" (1 page, validation **Failed**) and
  "Discovered – currently not indexed" (2 pages, Google systems). The export does **not name the
  affected URLs**, so do not assume which pages they are; check them in Search Console.
- **Pages:**

  | Page | Clicks | Impressions | Position |
  |---|---|---|---|
  | `refrigeration.html` | 2 | 219 | 26.1 |
  | `central-cooling.html` | 2 | 121 | 10.4 |
  | `fire-protection.html` | 2 | 42 | 7.2 |
  | `about.html` | 2 | 28 | — |
  | `after-sales.html` | 1 | 26 | — |
  | `building-management.html` | 1 | 22 | 25.0 |

  `indoor-air-quality.html`, `energy-efficiency.html`, `services.html`, the TAB page and
  `tri-generation.html` had impressions but no clicks. `contact.html` and `projects.html` had no
  impressions.

### Target queries
| Query | Impressions | Position |
|---|---|---|
| **شلرات** | 71 | 12.1 (best opportunity) |
| تبريد صناعي | 43 | 25.4 |
| التبريد والتكييف الصناعي | 41 | 20.2 |
| التبريد الصناعي | 33 | 25.9 |
| التبريد الصناعي والتكييف | 22 | 24.3 |
| حلول جودة الهواء الداخلي | 16 | 26.1 |
| التبريد في العمليات الصناعية | 14 | 13.0 |
| bms iraq | 10 | 45.4 |
| التبريد المركزي | 2 | 10 |

New service terms, which have no Search Console data yet: المصاعد, تركيب المصاعد في العراق, صيانة المصاعد,
السلالم الكهربائية, elevators Iraq.

### SEO work done
- Independent URLs per language.
- Canonical on every page pointing to itself.
- Reciprocal hreflang plus x-default.
- `og:locale` per language.
- Sitemap with `xhtml:link` alternates. The Worker's sitemap adds published posts automatically.
- Structured data:
  - `Organization` + `LocalBusiness` replaces `HVACBusiness`.
  - `Service` entries.
  - `BreadcrumbList`.
  - `BlogPosting` and `Blog` on blog pages.
- The elevators page links from the home page, services, projects and the footer.
- Related posts appear on service pages.
- Bilingual alt text is enforced by the build check.
- The Google verification meta tag is kept in `index.html` (and its `/en/` and `/ku/` copies).
- `robots.txt` disallows `/admin/` and `/api/`.
- Empty blog lists are `noindex`.

### Follow-up after go-live (Search Console access is approved)
1. Confirm the property still verifies after the DNS move. The meta tag is in the page, so it should.
2. Resubmit `https://albahranygroup.com/sitemap.xml`.
3. Use URL Inspection to request indexing for `/elevators-escalators.html` and its `/en/` and `/ku/`
   copies, plus `/en/` and `/ku/`.
4. Open both Coverage reasons and record the actual URLs. Fix only what is technically wrong; some
   exclusions are correct (for example canonical alternates).
5. Compare against the baseline above at +30, +60 and +90 days: clicks, impressions, CTR, position,
   indexed pages, non-brand queries, service pages, blog, elevators, Iraq and mobile.

Promise no rankings or traffic. Do not add an SEO section to the dashboard.

### The 12 drafts
All 12 are status **draft**, in Arabic, and none are published. The `review_notes` field on each lists
what the owner must confirm:
1. `chillers-iraq-guide`
2. `chiller-vs-vrf-commercial`
3. `industrial-refrigeration-factories-iraq`
4. `central-cooling-design-large-buildings`
5. `fire-protection-warehouses-factories`
6. `elevator-installation-stages-iraq`
7. `elevator-cost-factors`
8. `electric-vs-hydraulic-elevators`
9. `bms-iraq-building-management`
10. `cold-rooms-freezer-design`
11. `elevator-maintenance-modernization`
12. `hospital-commercial-elevators-selection`

Open decisions for the owner:
- Drafts #3 and #4 mention two anonymised projects. Should the project names be shown?
- Should the fire article name Civil Defence?
- The EN 81 references in #6 and #11.
- General engineering statements in #6, #7, #8 and #10.
- Wording differs between sources. The page says «السلالم الكهربائية (المتحركة)» and «مصاعد الركاب»;
  the profile and the articles say «السلالم المتحركة» and «مصاعد الأفراد».

Publishing is the owner's choice from the dashboard after review.

---

## 6. Cloudflare: exact plan

### 6.1 Token problem and the fix
The current token has no account or zone permissions. Create (or edit) a **custom API token**:

| Scope | Permissions | Resources |
|---|---|---|
| Account | Account Settings **Read**; Workers Scripts, D1, Workers R2 Storage, Turnstile, Access: Apps and Policies, Access: Organizations, Identity Providers, and Groups — all **Edit** | The owner's account only |
| Zone | Zone, DNS, Workers Routes, Zone Settings, SSL and Certificates — all **Edit** | **Specific zone: `albahranygroup.com` only** |

Add the zone before creating the token, so that zone resources can be limited to it and the token never
reaches GIN CASH zones. Locally, prefer `npx wrangler login` (browser OAuth) for Wrangler, and keep
API calls on the scoped token. Never store either in the repo.

### 6.2 One-time dashboard steps (browser, free plans)
1. **Add a site** `albahranygroup.com` → **Free** plan. Do **not** change the Namecheap nameservers yet.
   Review the imported records against section 7 and add any that are missing, DKIM especially.
2. **R2** → enable (free tier; card already on file). If it asks for a paid plan, stop and ask the owner.
3. **Zero Trust** → create a team (e.g. `albahrany`) → **Free** plan. The team domain becomes
   `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`). Enable the **One-time PIN** login method.
   If a Zero Trust org already exists for GIN CASH, **reuse the org** (there is one per account) and
   add only a new application; do not change other applications or policies.
4. Check for an existing workers.dev subdomain (Workers & Pages → Settings). Use it; do not rename it
   (other projects may depend on it).

### 6.3 Resources, in order (Wrangler from the repo root)
```bash
npx wrangler whoami
npx wrangler d1 create albahrany-db-staging
npx wrangler d1 create albahrany-db
npx wrangler r2 bucket create albahrany-website-media-staging
npx wrangler r2 bucket create albahrany-private-files-staging
npx wrangler r2 bucket create albahrany-website-media
npx wrangler r2 bucket create albahrany-private-files
```
Before creating anything, list what exists and do not touch other names:
`npx wrangler d1 list`, `npx wrangler r2 bucket list`.

Put the two D1 `database_id`s into `wrangler.jsonc`, replacing the placeholders ending in `…000` and
`…001`. IDs are not secrets, so commit them. Then:
```bash
npx wrangler d1 migrations apply albahrany-db-staging --env staging --remote
npx wrangler d1 migrations apply albahrany-db --remote
```

### 6.4 Access applications (Zero Trust → Access → Applications → Self-hosted)
- **Production app** "Albahrany admin":
  - Destinations: `albahranygroup.com/admin`, `albahranygroup.com/api/admin`, `www.albahranygroup.com/admin`,
    `www.albahranygroup.com/api/admin`.
  - Policy: Allow, emails = the admin list.
  - Copy its **AUD tag**.
- **Staging app** "Albahrany admin (staging)":
  - Destinations: `albahrany-website-staging.<subdomain>.workers.dev/admin` and `…/api/admin`.
  - Same policy, with its own AUD.

Admin emails: **ask the owner**. The likely default is the owner's own address. Store it only as the
`ADMIN_EMAILS` secret, never in the repo.

### 6.5 Turnstile
Create a widget "albahrany-website" in Managed mode for `albahranygroup.com` and
`www.albahranygroup.com`. Put the **site key** (public) into `assets/form-config.js`, in the first branch
of `turnstileSiteKey: /(^|\.)albahranygroup\.com$/.test(location.hostname) ? 'SITE_KEY' : ''`.
The **secret** goes only to `TURNSTILE_SECRET` (production).

### 6.6 Secrets (names only)
| Secret | Staging | Production |
|---|---|---|
| `HASH_SALT` | own random value | own random value |
| `ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` | same |
| `ACCESS_AUD` | staging app AUD | production app AUD |
| `ADMIN_EMAILS` | comma-separated | comma-separated |
| `TURNSTILE_SECRET` | — (not set; skipped outside production) | widget secret |

Set each with `npx wrangler secret put NAME --env staging` or `npx wrangler secret put NAME`, and type the
value at the prompt, never on the command line. Plain vars come from `wrangler.jsonc` (`ENVIRONMENT`).

### 6.7 Staging deploy and test
```bash
npm ci
npm run build
npm test
npm run test:integration
npm run deploy:staging
npm run seed:sql > seed.sql   # outside the repo, or delete it after use
npx wrangler d1 execute albahrany-db-staging --env staging --remote --file seed.sql
```
Then on the staging URL:
- The pages load in ar, en and ku.
- Submit the form with an attachment and get a reference.
- Log in to `/admin/` through Access; the request appears; download the attachment.
- Change the status and add a note.
- Create, preview, publish and unpublish a test article; check `/blog/` and `/sitemap.xml`.
- Redeploy and confirm the data is still there.
- `/admin/` without login is refused.

**Delete the test request and test article from staging afterwards.**

### 6.8 Production
1. In the zone, **remove only** the apex A records (185.199.108–111.153) and the `www` CNAME
   (`yusurwahhab-cyber.github.io`), so the Worker custom domains can attach. Leave every mail record.
2. `npm run deploy`. This creates the custom domains `albahranygroup.com` and `www.albahranygroup.com`.
3. Seed the drafts into `albahrany-db` (same seed command, without `--env`).
4. Set SSL/TLS mode to **Full (strict)** and turn on **Always Use HTTPS**. Leave Email Routing **off**.

Until the nameservers move, the public still reaches GitHub Pages, which is safe.

### Isolation checklist
- Touch only resources whose names start with `albahrany`, the zone `albahranygroup.com`, and the two new
  Access apps.
- Do not edit other Workers, D1 databases, buckets, Access apps or policies, secrets or zones.
- Record every resource ID you create in the final report.

---

## 7. Namecheap and DNS

### Current state (backup taken 2026-12-04, re-checked 2026-12-05 via dns.google)
- **Registrar:** Namecheap. **Nameservers:** `dns1.registrar-servers.com`, `dns2.registrar-servers.com`.
- **DNSSEC:** off (no DS record).
- **Website:** `@` has A records 185.199.108.153, .109.153, .110.153 and .111.153 (GitHub Pages), and
  `www` is a CNAME to `yusurwahhab-cyber.github.io`.
- **Mail (Namecheap Private Email):** keep all of these, DNS only (grey cloud):

| Type | Name | Value |
|---|---|---|
| MX | @ | 10 `mx1.privateemail.com` |
| MX | @ | 10 `mx2.privateemail.com` |
| TXT | @ | `v=spf1 include:spf.privateemail.com ~all` |
| TXT | `privateemail._domainkey` | DKIM: `v=DKIM1;k=rsa;p=…` (full value below) |
| CNAME | mail | `privateemail.com` |
| CNAME | autodiscover | `privateemail.com` |
| CNAME | autoconfig | `privateemail.com` |
| SRV | `_autodiscover._tcp` | 0 0 443 `privateemail.com` |

- **DMARC:** none exists (`_dmarc` returned NXDOMAIN). Do not invent one during the move. Suggest it to
  the owner separately.
- **Other TXT:** none. Google verification is a meta tag, not DNS.

The DKIM public key was **missing from the first backup and found later**. Copy the exact value from
Namecheap Advanced DNS, or fetch it again:

```bash
curl -s "https://dns.google/resolve?name=privateemail._domainkey.albahranygroup.com&type=TXT"
```

Its value began with `v=DKIM1;k=rsa;p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3+7YOc2S…` on
2026-12-05. Other selectors may exist that cannot be enumerated from outside, so **compare the full
Namecheap Advanced DNS list** (screenshot or export) with the Cloudflare zone before the move.

### Move plan
1. In Namecheap → Domain List → albahranygroup.com → Advanced DNS, save a full backup (screenshot plus a
   text copy) outside the repo.
2. Confirm that every record in the table above, and every other record Namecheap shows, exists in the
   Cloudflare zone. Mail records must be DNS only.
3. Staging passes (6.7) and production has been deployed (6.8).
4. In Namecheap → Domain → **Nameservers → Custom DNS**, enter the two Cloudflare nameservers shown for the
   zone. Do not touch the owner, renewal or lock settings.
5. Wait for the zone to become **Active** in Cloudflare (minutes to hours), then check:
   - `dig NS albahranygroup.com` (or dns.google) shows the Cloudflare nameservers.
   - `https://albahranygroup.com` and `https://www.albahranygroup.com` (→ 301 to the apex) are served by
     the Worker with a valid certificate.
   - MX, SPF, DKIM, the mail CNAMEs and the SRV resolve to the same values as before.
   - Send a test email to and from a company mailbox (for example the one on the site), with the owner's
     help if a login is needed.
6. DNSSEC: leave it off, as it was. Enabling it later is a separate, optional step.

### Rollback (no data loss: D1 and R2 keep everything)
- **Site only:**
  - In the Cloudflare zone, remove the Worker custom domains.
  - Re-add A `@` → the four 185.199.x.153 addresses and CNAME `www` → `yusurwahhab-cyber.github.io`
    (DNS only).
  - GitHub Pages serves `main` again. The form falls back to WhatsApp or email.
  - Requests and articles already saved stay in D1 and R2. Export them with
    `npx wrangler d1 export albahrany-db --remote --output backup.sql`, kept outside the repo.
- **Whole DNS:** in Namecheap, set the nameservers back to "Namecheap BasicDNS". The old records are still
  stored there because Namecheap keeps them. Check them against the backup.
- **Code:** `npx wrangler rollback`.
- **Backups:** D1 Time Travel (point-in-time restore, 30 days on paid plans, 7 on free), a periodic
  `wrangler d1 export`, and R2 objects that are never deleted by deploys.

---

## 8. Ordered execution checklist (start here)

| # | Step | Needs | Done when |
|---|---|---|---|
| 1 | `git fetch && git checkout claude/hopeful-thompson-viq5k0 && git pull`; confirm HEAD includes `b0cc53d` | GitHub access | `git log -1` shows the handover commit |
| 2 | `npm ci`; run the four test commands (section 4) | Node 22, Python 3 | all pass, "no problems found" |
| 3 | Cloudflare dashboard: add zone (Free), R2 on, Zero Trust (Free, team), One-time PIN | Owner's browser login | zone listed "Pending", R2 page works, team domain known |
| 4 | Scoped token (6.1) and/or `wrangler login` | step 3 | `wrangler whoami` shows the account; `GET /zones?name=albahranygroup.com` returns the zone |
| 5 | Compare zone records with Namecheap (section 7); add missing ones (DKIM!) | steps 3–4 | every mail record present, DNS only |
| 6 | Create D1 + R2 (6.3), commit IDs, apply migrations | step 4 | `wrangler d1 list` / `r2 bucket list` show the 2 + 4 new resources |
| 7 | Turnstile widget; site key into `form-config.js`; commit | step 4 | key in file, `build --check` clean |
| 8 | Ask owner for admin email(s); Access apps (6.4) | step 3 | AUD tags copied |
| 9 | Secrets for staging (6.6); `npm run deploy:staging`; staging tests (6.7); remove test data | 6–8 | every staging check in 6.7 passes |
| 10 | Production secrets; remove apex A + www CNAME in zone; `npm run deploy`; seed drafts; SSL Full (strict) | 9 | custom domains "Active" in the Worker settings |
| 11 | Namecheap nameservers → Cloudflare (7, step 4) | 10, Namecheap login | zone "Active"; NS check OK |
| 12 | Production verification (section 4 list + mail checks) | 11 | all OK; else roll back (section 7) |
| 13 | Push final commits; mark PR #13 ready; **merge PR #13** (approved by the owner) | 12 | `main` = branch; GitHub Pages fallback rebuilt |
| 14 | Search Console follow-up (section 5) | 11 | sitemap submitted, indexing requested |
| 15 | Final report **in Arabic** (owner's list: what was done, links to the elevators page, blog, form and dashboard, how to log in, resource names, DNS changes, mail status, a statement that GIN CASH was untouched, Search Console, SEO, before and after performance, tests, security, commit SHA, deploy status, costs, backup, rollback, open issues) | all | report sent |

Do not skip the staging step. If something threatens data, mail, the domain or other projects, stop and
tell the owner.

---

## 9. Files that exist only in the cloud session (not transferred)

| What | Where it was | How to get it locally |
|---|---|---|
| Company profile PDF `الرسالة التعريفية 2026.pdf` | owner's upload | Owner has the original. Not committed (business document). |
| Search Console exports (`…Performance-on-Search-2026-12-05.zip`, `…Coverage-2026-12-05.zip`) | owner's upload | Owner has the originals; the key numbers are in section 5. Keep them outside the repo (for example `.webdev-studio/`, which is git-ignored). |
| The 7 original elevator photos | owner's upload | Owner has the originals; the processed versions are committed in `images/lift-*`. |
| DNS snapshot and required-records list | `.webdev-studio/dns/` (git-ignored) | All the content is in section 7. Take a fresh Namecheap backup anyway. |
| Lighthouse JSON reports and the Phase 0 baseline | `.webdev-studio/lighthouse/`, `.webdev-studio/phase0/` | Summarised in section 4; re-run with `npx lighthouse@12 <url> --form-factor=mobile` if needed. |
| Screenshots | `.webdev-studio/shots/`, `/tmp` | Not needed; take new ones for the final report. |

Nothing secret was ever stored in the repo. The cloud environment's Cloudflare token stays in that
environment, so create a new scoped token for local use.

---

## 10. Authorization given by the owner for the local session

The owner (message of 2026-12-05) authorises the local Claude Code session, **within the Albahrany Group
project only**, to use:
- the local computer, browser, Computer Use and Claude in Chrome;
- the terminal and PowerShell;
- Cloudflare, Namecheap, GitHub and Google Search Console;
- development, test and deploy tools.

That includes, without asking again:
- adding the zone, creating resources, and setting up Access, Turnstile, secrets, DNS and SSL;
- moving the nameservers after staging passes;
- merging PR #13 and deploying to production after the tests pass.

Conditions:
- Use the existing Cloudflare account.
- Do not affect GIN CASH or other projects.
- Keep official email working.
- Do not change the site's identity.
- No paid subscriptions or financial commitments without approval.
- Never bypass security checks.

Interrupt the owner only for a login or verification code, a missing permission, a billing or terms
acceptance, a business fact that cannot be inferred, or a risk to data, mail or other projects. Never ask
for passwords or secrets in chat.

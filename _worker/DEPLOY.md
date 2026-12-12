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
`WORKSPACE_AUD` (AUD tag of the workspace's Access application; set 2026-12-12 in both environments).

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
   `npx wrangler d1 migrations apply albahrany-db --remote` (if there is a migration) and `npm run deploy`.
6. Check the live site (home in 3 languages, `/sitemap.xml`, form, `/admin/`), then merge the branch into
   `main` so the GitHub Pages fallback matches. Note the version id from the deploy output.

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
- **File preview** (added 2026-12-12): tapping a PDF opens it in the browser's own PDF viewer in a new tab;
  photos (jpg, png, webp, gif, heic) and videos (mp4, mov, webm) open in a full-screen viewer in the page.
  Both use the same private address with `?view=1`, which the Worker sends inline only for that list of
  types (type taken from the file name, `nosniff`, sandboxed except PDF, kept in the browser's private
  cache for an hour); every other type, and every plain download, stays an attachment. No copies, no
  conversion, no outside viewer. Word, Excel and DWG stay download-only (a browser renderer would mean a
  1 MB+ library or an outside service). Each preview is logged as `ws:view` in `audit_log`.
- **Local preview**: `node _worker/test/dev-workspace.mjs .wrangler/ws-dev-tokens.json` (or the
  `workspace-dev` entry in `.claude/launch.json`), then set the cookie `CF_Authorization` to a token from
  that file (test keys, valid only locally).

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
  `checklists.csv` (opens in Excel), `important-messages.md` / `.csv` (chat messages marked important)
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

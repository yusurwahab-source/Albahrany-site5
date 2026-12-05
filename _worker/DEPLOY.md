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
| Turnstile | widget `albahrany-website` (site key in `assets/form-config.js`) | not used (server skips it outside production) |

Secrets (`wrangler secret put NAME [--env staging]`), never in the repo:
`HASH_SALT`, `TURNSTILE_SECRET` (production only), `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`),
`ACCESS_AUD` (the Access application's AUD tag), `ADMIN_EMAILS` (comma-separated).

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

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

## Release

```bash
npm ci
npm run build                       # build check + admin bundle
npm test && npm run test:integration
npx wrangler d1 migrations apply albahrany-db-staging --env staging --remote
npm run deploy:staging              # then test the staging URL
npx wrangler d1 migrations apply albahrany-db --remote
npm run deploy
```

Seeding the 12 article drafts (idempotent, drafts only):
`npm run seed:sql > /tmp/seed.sql && npx wrangler d1 execute albahrany-db --remote --file /tmp/seed.sql`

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
- **Code**: `npx wrangler rollback` returns the Worker to its previous version.

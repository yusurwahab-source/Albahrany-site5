# Backup and restore of HQ (T-035)

Code: `src/lib/brain/backup.js` (cron), `scripts/restore-backup.mjs` (restore), migration 0209, tests `brain-backup.test.mjs`.

## What is copied
- Every day from 01:00 UTC (04:00 in Baghdad), by the cron that already runs: every table of D1, row by row with its rowid, to `backups/<day>/` in the private HQ bucket of the same environment. New tables are included without a change here.
- `<table>-0001.ndjson.gz`: a line with the column names, then one JSON array a row. `manifest.json` is written last: row counts, SHA-256 of each part, the migrations and the triggers. **A folder without a manifest is not a backup.**
- Kept for 30 days (`KEEP_DAYS`). Older days are removed only after a new copy is complete, so the newest one stays however old it is.
- Not included: secrets (they live in Cloudflare only), the bodies of files (they are in the same bucket already), the `backups` table, and the full-text indexes that hold no text of their own (rebuilt).
- The copies hold everything, private notes included. No route of the Worker reads them; whoever can open the bucket can.

## Watching it
- One event a day: `backup.finished` (tables, rows, bytes, files removed) or `backup.failed` (the reason). An error is tried again, five times in all, about five minutes apart.
- The system page has the part `backup`: `ok`; `off` with `no_backup` before the first one; `problem` with `backup_failed`, or `backup_late` when there has been no complete copy for two days, also when nothing reported an error.
- "Pause background work" does not stop it.

## Limits met
- **D1's own export is not used.** It needs an API token with edit rights, and a dump of a database with full-text tables cannot be imported into D1 again ([import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/), [virtual tables](https://developers.cloudflare.com/changelog/post/2026-11-12-d1-export-virtual-tables/)).
- **It is not one instant.** The tables are read one after another, in several runs when they are large. A row written meanwhile can be in one table and not yet in another. Newer tables are read first, so what a row points to is normally there; `check` below counts exceptions.
- D1 takes statements up to 100 KB, so a longer text is restored in pieces.
- The bucket and the database are in the same Cloudflare account. This does not protect against losing the account.

## Restore
**First ask whether Time Travel is enough.** D1 can go back to any minute of the last 30 days (7 on the free plan): `npx wrangler d1 time-travel info albahrany-hq`, then `restore`. It overwrites the live database in place. The daily copy is for a database that is gone, for looking at an old state beside the live one, and for leaving D1.

Restoring production, like every production change, needs the owner's approval. Work in `_hq/`, with `<folder>` outside Git. For a local rehearsal use `--local --persist-to <dir>` in place of `--remote`.

1. Download: `node scripts/restore-backup.mjs fetch albahrany-hq <day> <folder> --remote`
2. Build: `node scripts/restore-backup.mjs build <folder>`. It checks each part and writes `restore.sql`. It refuses when this checkout has other migrations than the backup: check out the commit that has the same ones, and apply newer ones after step 5.
3. Make a **new** database and give it the tables: `npx wrangler d1 create albahrany-hq-restored`, put its name and id in a copy of `wrangler.jsonc` (add `-c <copy>` to the wrangler commands below), then `npx wrangler d1 migrations apply albahrany-hq-restored --remote`.
4. Load: `npx wrangler d1 execute albahrany-hq-restored --remote --file <folder>/restore.sql`. On a database that is in use it stops with "integer overflow" and changes nothing.
5. Check: `node scripts/restore-backup.mjs check <folder> albahrany-hq-restored --remote`. It compares the rows of every table and looks for broken links.
6. Before it goes live, so that messages that were waiting at the time of the copy are not sent or answered a second time:
   ```sql
   UPDATE channel_outbox SET status = 'failed', error = 'restored' WHERE status IN ('pending', 'sending');
   UPDATE telegram_inbox SET status = 'dropped', reason = 'restored' WHERE status IN ('received', 'processing');
   ```
7. Put the new `database_id` in `wrangler.jsonc` and release. The bucket and the secrets stay as they are. Files that arrived after the copy are still in the bucket, but the database does not know them.
8. Delete `<folder>`.

## Tested
- In the suite: a filled database is copied and restored into an empty one, and every table is compared row by row, with rowids, search, foreign keys and the append-only log; a damaged or missing part; a database in use; cut-off, parallel, failed and late runs; retention.
- By hand on 2026-12-27 in local workerd with wrangler, invented data: cron, `fetch`, `build`, `execute`, `check`: 53 tables, 434 rows, a text of 160,000 characters.
- **Not tested:** a restore into a remote D1 database, and the time a run takes on the real data. The plan's acceptance ("reproduces the data on staging") is open until that is done.

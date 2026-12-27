// The daily copy of the database (T-035): every table, row by row, into backups/<day>/ of the private bucket.
// D1's own export cannot be used: it needs an API token, and a dump with full-text tables cannot be imported again.
// Written in parts and resumable, because a run may be cut off at any point; manifest.json is written last, so a
// folder without one is not a backup. The way back: scripts/restore-backup.mjs and docs/streams/backup.md.
import { newId, nowIso } from '../util.js';
import { logEvent } from '../events.js';

export const KEEP_DAYS = 30;
const DAY = 864e5, START_HOUR = 1;                       // from 01:00 UTC, 04:00 in Baghdad
const PART_BYTES = 2e6, PART_ROWS = 2000, SLICE_BYTES = 24e6, SLICE_MS = 60e3, LEASE_MS = 5 * 60e3, TRIES = 5, LATE_MS = 2 * DAY;
const FOLDER = /^backups\/(\d{4}-\d{2}-\d{2})\//;
const q = (name) => `"${name.replaceAll('"', '""')}"`;
const all = async (stmt) => (await stmt.all()).results || [];

export async function runBackup(env, nowMs = Date.now(), { sliceBytes = SLICE_BYTES } = {}) {
  const db = env.HQ_DB, now = nowIso(nowMs), today = now.slice(0, 10);
  for (const old of await all(db.prepare("SELECT * FROM backups WHERE status = 'running' AND day < ?").bind(today))) await fail(db, old, old.error || 'not finished within its day', now);
  if (new Date(nowMs).getUTCHours() < START_HOUR) return;
  await db.prepare("INSERT OR IGNORE INTO backups (day, status, started_at) VALUES (?, 'running', ?)").bind(today, now).run();
  const lease = `${nowIso(nowMs + LEASE_MS)}#${newId('run')}`;
  // a try is counted before the work, so that a run that is killed counts too
  const run = await db.prepare("UPDATE backups SET lease = ?, attempts = attempts + 1 WHERE day = ? AND status = 'running' AND lease < ? RETURNING *").bind(lease, today, now).first();
  if (!run) return;
  if (run.attempts > TRIES) return fail(db, run, run.error || 'stopped each time before a part was written', now);
  try {
    const p = run.position === '{}' ? await start(db) : JSON.parse(run.position);
    const save = async () => {
      const r = await db.prepare("UPDATE backups SET position = ?, attempts = 0, error = NULL WHERE day = ? AND lease = ? AND status = 'running'").bind(JSON.stringify(p), today, lease).run();
      if (!r.meta.changes) throw new Error('another run took over');
    };
    const began = Date.now();
    for (let written = 0; p.next < p.tables.length;) {
      if (written >= sliceBytes || Date.now() - began > SLICE_MS) { await db.prepare("UPDATE backups SET lease = '' WHERE day = ? AND lease = ?").bind(today, lease).run(); return; }   // the next minute goes on
      written += await writePart(env, today, p);
      await save();
    }
    await finish(env, run, p, lease, now);
  } catch (e) {
    // the lease stays: it is also the pause before the next try
    console.error('backup', String(e?.message || e));
    await db.prepare('UPDATE backups SET error = ? WHERE day = ? AND lease = ?').bind(String(e?.message || e).slice(0, 300), today, lease).run();
  }
}

/** What there is to copy. Newest table first: a row is then copied before the older rows of other tables it points to, which are still there. */
async function start(db) {
  const master = await all(db.prepare("SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY rowid DESC"));
  const virtual = master.filter((m) => /^CREATE VIRTUAL TABLE/i.test(m.sql || ''));
  const index = virtual.filter((m) => /content\s*=/i.test(m.sql)).map((m) => m.name);   // holds no text of its own: rebuilt from its table
  const inner = (name) => virtual.some((v) => name.startsWith(v.name + '_') && /_(data|idx|content|docsize|config)$/.test(name));
  const tables = master.filter((m) => m.type === 'table' && !/^(sqlite_|_cf_|d1_)/.test(m.name) && m.name !== 'backups' && !index.includes(m.name) && !inner(m.name)).map((m) => m.name);
  const migrations = master.some((m) => m.name === 'd1_migrations') ? (await all(db.prepare('SELECT name FROM d1_migrations ORDER BY id'))).map((r) => r.name) : [];
  return { next: 0, after: 0, part: 1, tables, index, migrations, triggers: master.filter((m) => m.type === 'trigger').map(({ name, sql }) => ({ name, sql })), files: [] };
}

/** One part: rows of one table, about 2 MB, one JSON array a line after a line with the column names. */
async function writePart(env, day, p) {
  const db = env.HQ_DB, table = p.tables[p.next];
  const columns = (await all(db.prepare('SELECT name FROM pragma_table_info(?)').bind(table))).map((c) => c.name);
  const size = columns.map((c) => `COALESCE(LENGTH(CAST(${q(c)} AS BLOB)), 0)`).join(' + ');
  const upTo = (await db.prepare(`WITH page AS (SELECT rowid AS r, ${size} AS n FROM ${q(table)} WHERE rowid > ? ORDER BY rowid LIMIT ${PART_ROWS}),
      sums AS (SELECT r, SUM(n) OVER (ORDER BY r) AS total, ROW_NUMBER() OVER (ORDER BY r) AS k FROM page) SELECT MAX(r) AS r FROM sums WHERE total <= ? OR k = 1`).bind(p.after, PART_BYTES).first())?.r;
  if (upTo == null) { Object.assign(p, { next: p.next + 1, after: 0, part: 1 }); return 0; }
  const rows = await all(db.prepare(`SELECT rowid AS "_rowid_", ${columns.map(q).join(', ')} FROM ${q(table)} WHERE rowid > ? AND rowid <= ? ORDER BY rowid`).bind(p.after, upTo));
  const lines = rows.map((r) => JSON.stringify([r._rowid_, ...columns.map((c) => {
    if (r[c] !== null && typeof r[c] === 'object') throw new Error(`${table}.${c} holds binary data, which this copy cannot carry`);
    return r[c];
  })]));
  const plain = new TextEncoder().encode([JSON.stringify(columns), ...lines].join('\n'));
  const bytes = new Uint8Array(await new Response(new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const name = `${table}-${String(p.part).padStart(4, '0')}.ndjson.gz`;
  await env.HQ_FILES.put(`backups/${day}/${name}`, bytes, { sha256, httpMetadata: { contentType: 'application/gzip' } });
  p.files.push({ name, table, rows: rows.length, bytes: bytes.length, sha256 });
  Object.assign(p, { after: upTo, part: p.part + 1 });
  return plain.length;
}

async function finish(env, run, p, lease, now) {
  const db = env.HQ_DB, tables = Object.fromEntries(p.tables.map((t) => [t, 0]));
  let rows = 0, bytes = 0;
  for (const f of p.files) { tables[f.table] += f.rows; rows += f.rows; bytes += f.bytes; }
  await env.HQ_FILES.put(`backups/${run.day}/manifest.json`, JSON.stringify({ format: 1, environment: env.ENVIRONMENT, day: run.day, started_at: run.started_at, finished_at: now,
    migrations: p.migrations, tables, index: p.index, triggers: p.triggers, files: p.files }, null, 1), { httpMetadata: { contentType: 'application/json' } });
  const r = await db.prepare("UPDATE backups SET status = 'done', position = '{}', lease = '', error = NULL, finished_at = ?, row_count = ?, bytes = ? WHERE day = ? AND lease = ? AND status = 'running'").bind(now, rows, bytes, run.day, lease).run();
  if (!r.meta.changes) return;
  let removed = 0, notRemoved = null;
  try { removed = await removeOld(env, run.day); } catch (e) { notRemoved = String(e?.message || e).slice(0, 300); }   // tried again tomorrow
  await logEvent(db, { type: 'backup.finished', subjectKind: 'backup', subjectId: run.day, data: { day: run.day, tables: p.tables.length, rows, bytes, removed, ...(notRemoved ? { cleanup_error: notRemoved } : {}) } });
}
/** Runs only after a whole new copy, so the newest one is never at risk. Counts the files it removed. */
async function removeOld(env, day) {
  const before = nowIso(Date.parse(day) - KEEP_DAYS * DAY).slice(0, 10), old = [];
  for (let cursor; ;) {
    const l = await env.HQ_FILES.list({ prefix: 'backups/', cursor });
    old.push(...l.objects.map((o) => o.key).filter((k) => FOLDER.exec(k)?.[1] < before));
    if (!l.truncated) break;
    cursor = l.cursor;
  }
  for (let i = 0; i < old.length; i += 1000) await env.HQ_FILES.delete(old.slice(i, i + 1000));
  return old.length;
}
async function fail(db, run, error, now) {
  const r = await db.prepare("UPDATE backups SET status = 'failed', lease = '', position = '{}', finished_at = ?, error = ? WHERE day = ? AND status = 'running'").bind(now, error, run.day).run();
  if (r.meta.changes) await logEvent(db, { type: 'backup.failed', subjectKind: 'backup', subjectId: run.day, data: { day: run.day, error } });
}

/** For the system page: { state, why?, last_at }. No copy for two days is a problem even when nothing reported an error. */
export async function backupState(db, nowMs = Date.now()) {
  const last = await db.prepare("SELECT MAX(finished_at) AS at FROM backups WHERE status = 'done'").first();
  const newest = await db.prepare("SELECT status FROM backups WHERE status != 'running' ORDER BY day DESC LIMIT 1").first();
  const why = newest?.status === 'failed' ? 'backup_failed' : last.at && Date.parse(last.at) < nowMs - LATE_MS ? 'backup_late' : !last.at ? 'no_backup' : null;
  return { state: !why ? 'ok' : why === 'no_backup' ? 'off' : 'problem', ...(why ? { why } : {}), last_at: last.at };
}

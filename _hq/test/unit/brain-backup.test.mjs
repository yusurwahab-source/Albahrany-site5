// T-035: a daily copy of the database in the private bucket, and the way back from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { makeDb, seedUsers } from '../helpers.mjs';
import { runBackup, backupState, KEEP_DAYS } from '../../src/lib/brain/backup.js';
import { restoreSql } from '../../scripts/restore-backup.mjs';
import { saveMemory, correctMemory, searchMemory } from '../../src/lib/memory.js';
import { createTask } from '../../src/lib/tasks.js';
import { ingestFile, searchDocuments } from '../../src/lib/documents/index.js';
import { routes as systemRoutes } from '../../src/api/workspace-system.js';

const DAY = 864e5, T0 = Date.parse('2030-05-10T01:00:00Z');
function bucket() {
  const files = new Map(), b = { files, fail: null,
    async put(k, v) { if (b.fail?.(k)) throw new Error('bucket is down'); files.set(k, typeof v === 'string' ? Buffer.from(v) : v instanceof ReadableStream ? Buffer.from(await new Response(v).arrayBuffer()) : Buffer.from(v)); return { key: k }; },
    async get(k) { const v = files.get(k); return v ? { arrayBuffer: async () => new Uint8Array(v).buffer } : null; }, async head(k) { return files.has(k) ? {} : null; },
    async delete(k) { for (const x of [k].flat()) files.delete(x); },
    async list({ prefix, cursor }) { const all = [...files.keys()].filter((k) => k.startsWith(prefix)).sort(), at = Number(cursor || 0); return { objects: all.slice(at, at + 3).map((key) => ({ key })), truncated: at + 3 < all.length, cursor: String(at + 3) }; } };
  return b;
}
async function setup() { const db = makeDb(), users = await seedUsers(db), env = { HQ_DB: db, HQ_FILES: bucket(), ENVIRONMENT: 'test' }; return { db, users, env }; }
const row = (db, sql, ...a) => db.prepare(sql).bind(...a).first();
const manifest = (env, day) => JSON.parse(env.HQ_FILES.files.get(`backups/${day}/manifest.json`));
const NASTY = "سطر '؛' ; --\nBEGIN \u0000 END; \u{1F600}";
async function fill({ db, users, env }) {
  const old = await saveMemory(db, users.owner, { kind: 'fact', title: 'رمز المخزن', body: `المضخة ${NASTY}`, visibility: 'shared' });
  await correctMemory(db, users.owner, old.id, { body: 'المضخة بالطابق الثاني' });
  await createTask(db, users.owner, { title: NASTY, assigneeId: users.staff.id });
  await ingestFile(env, users.owner, { bytes: new TextEncoder().encode('مواصفات مبرد مخترع سعته مئة طن'), fileName: 'مواصفات مخترعة.txt', sourcePath: 'x/مواصفات مخترعة.txt' });
  await db.prepare("INSERT INTO conversations (id, channel, user_id, created_at) VALUES ('cnv_1','workspace','usr_owner','2030-01-01')").run();
  await db.prepare("INSERT INTO messages (id, conversation_id, direction, text, created_at) VALUES ('msg_long','cnv_1','in',?,'2030-01-01')").bind('\u{1F600}' + "ض'".repeat(150000)).run();   // one value above D1's statement limit
  await db.prepare("INSERT INTO channel_outbox (dedupe_key, chat_id, kind, status, created_at) VALUES ('d','1','text','pending','2030-01-01')").run();
}
const everything = (db) => { // every real table, with its rowids
  const names = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' AND name NOT LIKE 'document_search_%' AND name != 'backups' ORDER BY name").all().map((r) => r.name);
  return Object.fromEntries(names.map((n) => [n, db.raw.prepare(`SELECT rowid AS _r, * FROM "${n}" ORDER BY rowid`).all()]));
};
const sqlFor = async (env, day) => [...await restoreSql(manifest(env, day), async (name) => env.HQ_FILES.files.get(`backups/${day}/${name}`))];
const load = (db, lines) => { db.raw.exec('BEGIN'); try { for (const l of lines) db.raw.exec(l); db.raw.exec('COMMIT'); } catch (e) { db.raw.exec('ROLLBACK'); throw e; } };

test('restored into an empty database, everything is there again: rows, search, links and the locks on the log', async () => {
  const s = await setup(); await fill(s);
  const before = everything(s.db);
  await runBackup(s.env, T0);
  const m = manifest(s.env, '2030-05-10'), fresh = makeDb(), lines = await sqlFor(s.env, '2030-05-10');
  assert.ok(lines.every((l) => Buffer.byteLength(l) < 100000), 'D1 takes statements below 100 KB');
  load(fresh, lines);
  const after = everything(fresh);
  assert.deepEqual(Object.keys(m.tables).sort(), Object.keys(before), 'no table is forgotten');
  for (const t of Object.keys(before)) { assert.equal(after[t].length, m.tables[t], t); assert.deepEqual(after[t], before[t], t); }
  assert.equal(fresh.raw.prepare('PRAGMA foreign_key_check').all().length, 0);
  assert.equal((await searchMemory(fresh, s.users.owner, 'المضخة'))[0].body, 'المضخة بالطابق الثاني');
  assert.equal((await searchDocuments(fresh, s.users.owner, 'مبرد')).length, (await searchDocuments(s.db, s.users.owner, 'مبرد')).length);
  assert.ok((await searchDocuments(fresh, s.users.owner, 'مبرد')).length > 0);
  assert.throws(() => fresh.raw.exec('DELETE FROM events'), /append-only/);
  // and it never goes over a database that is in use
  assert.throws(() => load(fresh, lines), /overflow/);
  assert.deepEqual(everything(fresh), after);
});

test('a damaged or missing part stops the restore', async () => {
  const s = await setup(); await fill(s); await runBackup(s.env, T0);
  const m = manifest(s.env, '2030-05-10'), key = `backups/2030-05-10/${m.files[0].name}`;
  s.env.HQ_FILES.files.set(key, gzipSync('[]'));
  await assert.rejects(sqlFor(s.env, '2030-05-10'), /does not match/);
  s.env.HQ_FILES.files.delete(key);
  await assert.rejects(sqlFor(s.env, '2030-05-10'), /missing/);
});

test('once a day, after the hour, with one event', async () => {
  const s = await setup();
  await runBackup(s.env, T0 - 60e3); assert.equal(s.env.HQ_FILES.files.size, 0);
  await runBackup(s.env, T0); const n = s.env.HQ_FILES.files.size;
  await runBackup(s.env, T0 + 60e3); assert.equal(s.env.HQ_FILES.files.size, n);
  await runBackup(s.env, T0 + DAY);
  const e = (await s.db.prepare("SELECT data FROM events WHERE type = 'backup.finished'").all()).results.map((x) => JSON.parse(x.data));
  assert.deepEqual(e.map((x) => x.day), ['2030-05-10', '2030-05-11']); assert.ok(e[0].rows > 0 && e[0].bytes > 0);
});

test('large tables go out in several parts, and a run that stops goes on where it was', async () => {
  const s = await setup();
  await s.db.prepare("INSERT INTO conversations (id, channel, user_id, created_at) VALUES ('c','workspace','usr_owner','2030-01-01')").run();
  for (let i = 0; i < 12; i++) await s.db.prepare("INSERT INTO messages (id, conversation_id, direction, text, created_at) VALUES (?,'c','in',?,'2030-01-01')").bind('m' + i, 'x'.repeat(900000)).run();
  const written = [], put = s.env.HQ_FILES.put; s.env.HQ_FILES.put = (k, v, o) => { written.push(k); return put(k, v, o); };
  await runBackup(s.env, T0, { sliceBytes: 3e6 });
  assert.equal((await row(s.db, 'SELECT status FROM backups')).status, 'running'); assert.ok(!s.env.HQ_FILES.files.has('backups/2030-05-10/manifest.json'));
  for (let i = 1; i < 10; i++) await runBackup(s.env, T0 + i * 60e3, { sliceBytes: 3e6 });
  assert.equal((await row(s.db, 'SELECT status FROM backups')).status, 'done');
  const parts = manifest(s.env, '2030-05-10').files.filter((f) => f.table === 'messages');
  assert.ok(parts.length >= 5); assert.equal(parts.reduce((a, f) => a + f.rows, 0), 12);
  assert.equal(new Set(written).size, written.length, 'nothing is written twice');
  assert.equal(gunzipSync(s.env.HQ_FILES.files.get(`backups/2030-05-10/${parts[0].name}`)).toString().split('\n').length, parts[0].rows + 1);
});

test('two runs at once do not write the same backup', async () => {
  const s = await setup();
  await Promise.all([runBackup(s.env, T0), runBackup(s.env, T0)]);
  assert.equal((await row(s.db, "SELECT COUNT(*) AS n FROM events WHERE type = 'backup.finished'")).n, 1);
});

test('a failure is tried again, then recorded and shown; the next day starts clean', async () => {
  const s = await setup(); s.env.HQ_FILES.fail = () => true;
  assert.equal((await backupState(s.db, T0)).state, 'off');
  for (let i = 0; i < 90; i++) await runBackup(s.env, T0 + i * 60e3);
  const e = (await s.db.prepare("SELECT data FROM events WHERE type = 'backup.failed'").all()).results;
  assert.equal(e.length, 1); assert.match(JSON.parse(e[0].data).error, /bucket is down/);
  const get = async () => (await (await systemRoutes[0].handler(new Request('https://hq.test/api/workspace/system'), s.env, s.users.owner)).json()).parts.find((p) => p.key === 'backup');
  assert.deepEqual([(await get()).state, (await get()).why], ['problem', 'backup_failed']);
  s.env.HQ_FILES.fail = null; await runBackup(s.env, T0 + DAY);
  assert.equal((await backupState(s.db, T0 + DAY)).state, 'ok');
  assert.deepEqual([(await backupState(s.db, T0 + 4 * DAY)).state, (await backupState(s.db, T0 + 4 * DAY)).why], ['problem', 'backup_late'], 'silence is a problem too');
});

test('a run that is killed each time, or passes its day, ends as a failure', async () => {
  const s = await setup();
  await s.db.prepare("INSERT INTO backups (day, status, attempts, lease, started_at) VALUES ('2030-05-10','running',5,'2030-05-10T01:05:00.000Z#x','2030-05-10T01:00:00.000Z')").run();
  await runBackup(s.env, T0 + 60e3); assert.equal((await row(s.db, 'SELECT status FROM backups')).status, 'running', 'the lease still holds');
  await runBackup(s.env, T0 + 10 * 60e3); assert.equal((await row(s.db, 'SELECT status FROM backups')).status, 'failed');
  await s.db.prepare("UPDATE backups SET status = 'running', attempts = 0, lease = ''").run();
  await runBackup(s.env, T0 + DAY);
  assert.deepEqual((await s.db.prepare('SELECT day, status FROM backups ORDER BY day').all()).results.map((r) => r.status), ['failed', 'done']);
});

test('old copies go by rule, only after a new one is whole, and nothing else is touched', async () => {
  const s = await setup(), f = s.env.HQ_FILES.files, old = (d) => new Date(T0 - d * DAY).toISOString().slice(0, 10);
  for (const d of [KEEP_DAYS + 40, KEEP_DAYS + 1, KEEP_DAYS]) for (const n of ['a', 'b', 'manifest.json']) f.set(`backups/${old(d)}/${n}`, Buffer.from('x'));
  f.set('documents/2020-01-01/a', Buffer.from('x')); f.set('backups/notes.txt', Buffer.from('x'));
  s.env.HQ_FILES.fail = () => true; await runBackup(s.env, T0); assert.equal(f.size, 11);
  s.env.HQ_FILES.fail = null; await runBackup(s.env, T0 + 60 * 60e3);
  const left = [...f.keys()].filter((k) => !k.startsWith('backups/2030-05-10/'));
  assert.deepEqual(left.sort(), [`backups/${old(KEEP_DAYS)}/a`, `backups/${old(KEEP_DAYS)}/b`, `backups/${old(KEEP_DAYS)}/manifest.json`, 'backups/notes.txt', 'documents/2020-01-01/a'].sort());
});

#!/usr/bin/env node
// Turns a daily backup of HQ into one SQL file for an EMPTY database. Node 22, no dependencies; run it in _hq/.
// The whole procedure, and what to do before the restored database goes live: docs/streams/backup.md
//   node scripts/restore-backup.mjs fetch <bucket> <day> <folder> [wrangler options]    downloads the parts
//   node scripts/restore-backup.mjs build <folder>                                      checks every part, writes restore.sql
//   node scripts/restore-backup.mjs check <folder> <database> [wrangler options]        compares the row counts
// The files hold company data, private notes included: keep <folder> outside Git and delete it afterwards.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PIECE = 15000, MAX = 90000;                       // D1 takes statements up to 100,000 bytes
const IN_USE = ['users', 'messages', 'documents', 'events'];
const q = (name) => `"${name.replaceAll('"', '""')}"`;
const literal = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replaceAll("'", "''").replaceAll('\0', "'||char(0)||'")}'`);
/** Cut so that no character is split in two. */
function pieces(s) {
  const out = [];
  for (let i = 0; i < s.length;) { let end = Math.min(i + PIECE, s.length); if (end < s.length && /[\uD800-\uDBFF]/.test(s[end - 1])) end--; out.push(s.slice(i, end)); i = end; }
  return out;
}
function* rowSql(table, columns, [rowid, ...values]) {
  const insert = (vals) => `INSERT INTO ${q(table)} (rowid, ${columns.map(q).join(', ')}) VALUES (${rowid}, ${vals.join(', ')});`;
  const whole = insert(values.map(literal));
  if (Buffer.byteLength(whole) <= MAX) { yield whole; return; }
  const cut = values.map((v) => (typeof v === 'string' && v.length > 1000 ? pieces(v) : null));
  yield insert(values.map((v, i) => (cut[i] ? "''" : literal(v))));
  for (const [i, list] of cut.entries()) for (const piece of list || []) yield `UPDATE ${q(table)} SET ${q(columns[i])} = ${q(columns[i])} || ${literal(piece)} WHERE rowid = ${rowid};`;
}

/** Every part is read and checked before the first line is made. `read(name)` gives the bytes of a part. */
export async function restoreSql(manifest, read) {
  if (manifest.format !== 1) throw new Error('unknown backup format');
  const parts = new Map(), counts = {};
  for (const f of manifest.files) {
    const bytes = await read(f.name);
    if (!bytes) throw new Error(`${f.name} is missing`);
    if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new Error(`${f.name} does not match its checksum`);
    parts.set(f.name, bytes); counts[f.table] = (counts[f.table] || 0) + f.rows;
  }
  for (const [t, n] of Object.entries(manifest.tables)) if ((counts[t] || 0) !== n) throw new Error(`${t} does not have all its rows`);
  const tables = Object.keys(manifest.tables);
  return (function* () {
    yield 'PRAGMA defer_foreign_keys = on;';
    // stops here, with "integer overflow", when the database is in use
    yield `SELECT CASE WHEN ${IN_USE.map((t) => `EXISTS (SELECT 1 FROM ${q(t)})`).join(' OR ')} THEN abs(-9223372036854775807 - 1) END;`;
    for (const t of manifest.triggers) yield `DROP TRIGGER ${q(t.name)};`;
    for (const t of tables) yield `DELETE FROM ${q(t)};`;                                    // what the migrations put there
    for (const t of tables.toReversed()) for (const f of manifest.files.filter((x) => x.table === t)) {
      const [columns, ...rows] = gunzipSync(parts.get(f.name)).toString('utf8').split('\n').map((l) => JSON.parse(l));
      for (const r of rows) yield* rowSql(t, columns, r);
    }
    for (const t of manifest.index) yield `INSERT INTO ${q(t)}(${q(t)}) VALUES ('rebuild');`;
    for (const t of manifest.triggers) yield `${t.sql};`;
  })();
}

const HERE = join(fileURLToPath(import.meta.url), '..', '..');
const wrangler = (args) => execFileSync(process.execPath, [join(HERE, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), ...args], { encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, WRANGLER_LOG: 'log' }, stdio: ['ignore', 'pipe', 'inherit'] });
const readManifest = (folder) => JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));

async function main([command, ...args]) {
  if (command === 'fetch' && args.length >= 3) {
    const [bucket, day, folder, ...rest] = args, get = (name) => wrangler(['r2', 'object', 'get', `${bucket}/backups/${day}/${name}`, '--file', join(folder, name), ...rest]);
    mkdirSync(folder, { recursive: true }); get('manifest.json');
    for (const f of readManifest(folder).files) get(f.name);
    return console.log('downloaded; next: build');
  }
  if (command === 'build' && args.length === 1) {
    const [folder] = args, m = readManifest(folder), here = readdirSync(join(HERE, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
    // the tables are made by the migrations, so they must be the ones the copy was taken with
    if (JSON.stringify([...m.migrations].sort()) !== JSON.stringify(here)) throw new Error(`the backup was taken with ${m.migrations.length} migrations, the last ${m.migrations.at(-1)}; this checkout has ${here.length}, the last ${here.at(-1)}. Check out the commit with the same ones, restore, and apply newer ones afterwards.`);
    const lines = await restoreSql(m, async (name) => { const p = join(folder, name); return existsSync(p) ? readFileSync(p) : null; });
    const out = openSync(join(folder, 'restore.sql'), 'w');
    try { for (const l of lines) writeSync(out, l + '\n'); } finally { closeSync(out); }
    return console.log(`restore.sql is ready: ${Object.keys(m.tables).length} tables, ${Object.values(m.tables).reduce((a, n) => a + n, 0)} rows, taken ${m.finished_at}`);
  }
  if (command === 'check' && args.length >= 2) {
    const [folder, database, ...rest] = args, { tables } = readManifest(folder), names = Object.keys(tables), wrong = [];
    for (let i = 0; i < names.length; i += 50) {
      const some = names.slice(i, i + 50), sql = `SELECT ${some.map((t) => `(SELECT COUNT(*) FROM ${q(t)}) AS ${q(t)}`).join(', ')}`;
      const row = JSON.parse(wrangler(['d1', 'execute', database, '--json', '--command', sql, ...rest]))[0].results[0];
      wrong.push(...some.filter((t) => row[t] !== tables[t]).map((t) => `${t}: ${tables[t]} in the backup, ${row[t]} here`));
    }
    const broken = JSON.parse(wrangler(['d1', 'execute', database, '--json', '--command', 'PRAGMA foreign_key_check', ...rest]))[0].results;
    if (broken.length) wrong.push(`${broken.length} rows point to a row that is not there`);
    if (wrong.length) throw new Error(wrong.join('\n'));
    return console.log(`the same: ${names.length} tables, ${Object.values(tables).reduce((a, n) => a + n, 0)} rows`);
  }
  throw new Error('usage: fetch <bucket> <day> <folder> | build <folder> | check <folder> <database>; wrangler options at the end');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, truncateSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeDb, seedUsers } from '../helpers.mjs';
import { pdf, fakeR2 } from './documents.fixtures.mjs';
import { routes } from '../../src/api/documents.js';
import { ingestFile, registerEntity } from '../../src/lib/documents/index.js';
import { plan, send } from '../../scripts/load-folder.mjs';

const offer = (n) => pdf([['Northwind Cooling Ltd', 'To: Al Bahrany Group', 'Price Offer No ' + n, 'Pump']]);
function folder() {
  const root = mkdtempSync(join(tmpdir(), 'hq-src-'));
  mkdirSync(join(root, 'Blue Valley', 'offers'), { recursive: true }); mkdirSync(join(root, 'Templates'));
  writeFileSync(join(root, 'Blue Valley', 'offers', 'offer 1.pdf'), offer(1));
  writeFileSync(join(root, 'Blue Valley', 'offer 1 copy.pdf'), offer(1));
  writeFileSync(join(root, 'Templates', 'letter.txt'), 'letter');
  writeFileSync(join(root, 'Blue Valley', '~$offer.docx'), 'lock'); writeFileSync(join(root, 'Thumbs.db'), 'x'); writeFileSync(join(root, 'empty.txt'), '');
  return { root, out: join(mkdtempSync(join(tmpdir(), 'hq-out-')), 'load') };
}
async function server() {
  const db = makeDb(); const u = await seedUsers(db);
  const env = { HQ_DB: db, HQ_FILES: fakeR2() };
  const calls = [];
  const fetch = async (url, init) => {
    const request = new Request(url, { method: init.method, headers: { ...init.headers, 'Content-Length': String(init.body.length) }, body: init.body });
    calls.push({ url: String(url), token: request.headers.get('Cf-Access-Jwt-Assertion') });
    for (const r of routes()) { const m = r.method === request.method && new URL(url).pathname.match(r.pattern); if (m) return r.handler(request, env, u.owner, m); }
    return new Response('', { status: 404 });
  };
  return { db, u, env, calls, fetch };
}
const confirm = (out, folders) => writeFileSync(join(out, 'map.json'), JSON.stringify({ confirmed: true, folders }));
const quiet = { log: () => {}, wait: async () => {}, getToken: () => 'tok', url: 'https://hq.test' };

test('loader: the plan lists every file, sends nothing and leaves the folder as it was', () => {
  const { root, out } = folder();
  const before = JSON.stringify(readdirSync(root, { recursive: true }).sort().map((p) => [p, statSync(join(root, p)).mtimeMs]));
  const p = plan(root, out);
  assert.deepEqual(p.files.map((f) => f.path).sort(), ['Blue Valley/offer 1 copy.pdf', 'Blue Valley/offers/offer 1.pdf', 'Templates/letter.txt']);
  assert.deepEqual(p.skipped.map((s) => s.path).sort(), ['Blue Valley/~$offer.docx', 'Thumbs.db', 'empty.txt']);
  const map = JSON.parse(readFileSync(join(out, 'map.json'), 'utf8'));
  assert.equal(map.confirmed, false); assert.deepEqual(Object.keys(map.folders).sort(), ['Blue Valley', 'Templates']);
  assert.equal(JSON.stringify(readdirSync(root, { recursive: true }).sort().map((q) => [q, statSync(join(root, q)).mtimeMs])), before);
  assert.throws(() => plan(root, join(root, 'out')), /outside/);
  assert.ok(!existsSync(join(root, 'out')));
});

test('loader: nothing is sent before the map is confirmed and complete', async () => {
  const { root, out } = folder(); plan(root, out); const s = await server();
  await assert.rejects(() => send(root, out, { ...quiet, fetch: s.fetch }), /confirmed/);
  confirm(out, { 'Blue Valley': 'Blue Valley Cold Store' });
  await assert.rejects(() => send(root, out, { ...quiet, fetch: s.fetch }), /Templates/);
  assert.equal(s.calls.length, 0);
});

test('loader: files arrive with project and relative path; a second run sends nothing', async () => {
  const { root, out } = folder(); plan(root, out); const s = await server();
  confirm(out, { 'Blue Valley': 'Blue Valley Cold Store', Templates: null });
  const r = await send(root, out, { ...quiet, fetch: s.fetch });
  assert.equal(r.sent, 2); assert.equal(r.duplicates, 1); assert.equal(r.failed.length, 0);
  const rows = (await s.db.prepare('SELECT s.source_path, e.name FROM document_sources s JOIN document_versions v ON v.id = s.version_id JOIN documents d ON d.id = v.document_id LEFT JOIN entities e ON e.id = d.project_id ORDER BY 1').all()).results;
  assert.deepEqual(rows.map((x) => [x.source_path, x.name]), [['Blue Valley/offer 1 copy.pdf', 'Blue Valley Cold Store'], ['Blue Valley/offers/offer 1.pdf', 'Blue Valley Cold Store'], ['Templates/letter.txt', null]]);
  assert.ok(s.calls.every((c) => c.token === 'tok' && !c.url.includes(encodeURIComponent(tmpdir()))));
  const n = s.calls.length;
  await send(root, out, { ...quiet, fetch: s.fetch });
  assert.equal(s.calls.length, n);
});

test('loader: a broken connection is retried, a refusal is reported, a lost sign-in stops the run', async () => {
  const { root, out } = folder(); plan(root, out); const s = await server();
  confirm(out, { 'Blue Valley': 'Blue Valley Cold Store', Templates: null });
  let first = true;
  const flaky = async (url, init) => {
    if (first) { first = false; throw new Error('network'); }
    if (url.toString().includes('letter')) return new Response('{"message":"no"}', { status: 400 });
    return s.fetch(url, init);
  };
  const r = await send(root, out, { ...quiet, fetch: flaky });
  assert.equal(r.sent + r.duplicates, 2); assert.deepEqual(r.failed.map((f) => f.path), ['Templates/letter.txt']);
  await assert.rejects(() => send(root, out, { ...quiet, fetch: async () => new Response('', { status: 401 }) }), /sign in/);
  assert.equal((await send(root, out, { ...quiet, fetch: s.fetch })).sent, 1);            // only the failed one goes again
});

test('the same file from the same place is recorded once', async () => {
  const { env, u, db } = await server();
  for (let i = 0; i < 2; i++) await ingestFile(env, u.owner, { bytes: offer(1), fileName: 'o.pdf', sourcePath: 'A/o.pdf' });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM document_sources').first()).n, 1);
});

test('registering a supplier links the documents that already name it', async () => {
  const { env, u, db } = await server();
  const a = await ingestFile(env, u.owner, { bytes: offer(1), fileName: 'o.pdf' });
  await ingestFile(env, u.owner, { bytes: pdf([['Eastgate cooling pumps from the north wind']]), fileName: 'other.pdf' });
  const e = await registerEntity(db, u.owner, { kind: 'supplier', name: 'Northwind Cooling', aliases: ['Northwind'] });
  assert.equal(e.linked, 1);
  const links = (await db.prepare('SELECT document_id, entity_id FROM document_links').all()).results;
  assert.deepEqual(links.map((l) => [l.document_id, l.entity_id]), [[a.documentId, e.id]]);
  const again = await registerEntity(db, u.owner, { kind: 'supplier', name: 'Northwind Cooling' });
  assert.equal(again.id, e.id); assert.equal(again.linked, 0);
  await assert.rejects(() => registerEntity(db, u.owner, { kind: 'planet', name: 'X1' }), /kind/);
  const res = routes().find((r) => r.method === 'POST' && r.pattern.test('/api/documents/entities'));
  assert.equal((await res.handler(new Request('https://hq.test/api/documents/entities', { method: 'POST', body: '{"kind":"brand","name":"Polar Fans"}' }), env, u.owner, '/api/documents/entities'.match(res.pattern))).status, 201);
});

test('loader: a file over 30 MB goes with its checksum; one over the upload limit is listed as skipped', async () => {
  const { root, out } = folder(); const s = await server();
  writeFileSync(join(root, 'Blue Valley', 'plans.zip'), Buffer.alloc(31 * 1048576, 1));
  writeFileSync(join(root, 'Blue Valley', 'huge.dxf'), ''); truncateSync(join(root, 'Blue Valley', 'huge.dxf'), 96 * 1048576);
  const p = plan(root, out);
  assert.match(p.skipped.find((x) => x.path === 'Blue Valley/huge.dxf').why, /95 MB/);
  confirm(out, { 'Blue Valley': 'Blue Valley Cold Store', Templates: null });
  const r = await send(root, out, { ...quiet, fetch: s.fetch });
  assert.deepEqual(r.failed, []); assert.equal(r.sent, 3);
});

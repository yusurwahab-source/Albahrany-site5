// Document identities: kept privately, approved by the owner, handed to a job as files. Invented identity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { makeDb, seedUsers } from '../helpers.mjs';
import { sandbox, opts } from './skills.fixtures.mjs';
import { saveIdentity, approveIdentity, listIdentities } from '../../src/lib/skills/identities.js';
import { startJob } from '../../src/lib/exec/index.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';
import { setSetting } from '../../src/lib/settings.js';
import { routes } from '../../src/api/execution.js';

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
const LOOK = {
  name: 'sample_co', header: { image: 'my logo.png', width_mm: 170 }, footer: { lines: ['SAMPLE FOOTER'] },
  margins_mm: { top: 40, bottom: 20, left: 20, right: 20 },
  colours: { heading: '112233', table_head: '112233', table_head_text: 'FFFFFF', line: '9CA3AF' }, font: 'Arial',
};
const PICTURES = [{ name: 'my logo.png', bytes: PNG }];
const JOB = { goal: 'write a synthetic offer', budgetUsd: 1, maxMinutes: 10, skills: ['company_docs'] };

async function setup() {
  const db = makeDb();
  const u = await seedUsers(db);
  await setSetting(db, u.owner, 'budget.monthly_usd', 20);
  db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  const store = new Map();
  const HQ_FILES = {
    async put(k, v) { store.set(k, v); return {}; },
    async delete(k) { store.delete(k); },
    async get(k) { return store.has(k) ? { arrayBuffer: async () => store.get(k).slice().buffer } : null; },
  };
  const runtime = createMockRuntime({ steps: [{ text: 'ok', usd: 0.1 }] });
  const env = { ENVIRONMENT: 'test', HQ_DB: db, HQ_FILES };
  const start = (more = {}, user = u.owner) => startJob(env, user, { ...JOB, ...more }, { registry: { mock: runtime } });
  const approved = async (look = LOOK) => approveIdentity(env, u.owner, (await saveIdentity(env, u.owner, look, look.header?.image ? PICTURES : [])).id);
  return { db, u, env, store, runtime, start, approved, sent: () => runtime.started.at(-1).job.files };
}
const read = async (f) => JSON.parse(new TextDecoder().decode(await f.read()));

test('an approved identity reaches a company_docs job as its JSON and picture, and both are on record', async () => {
  const s = await setup();
  await s.approved();
  const job = await s.start();
  const files = s.sent();
  assert.deepEqual(files.map((f) => f.name), ['sample_co.json', 'sample_co-header.png']);
  assert.deepEqual(await read(files[0]), { ...LOOK, header: { image: 'sample_co-header.png', width_mm: 170 }, status: 'approved' });
  assert.deepEqual(await files[1].read(), PNG);
  const rows = s.db.raw.prepare('SELECT name, bytes FROM exec_job_files WHERE job_id = ? ORDER BY seq').all(job.id);
  assert.deepEqual(rows.map((r) => r.name), ['sample_co.json', 'sample_co-header.png']);
  assert.equal(rows[1].bytes, PNG.length);
});

test('no identity is sent to other skills, when neutral is asked for, or while nothing is approved', async () => {
  const s = await setup();
  await saveIdentity(s.env, s.u.owner, LOOK, PICTURES);
  await s.start();
  assert.deepEqual(s.sent(), []);
  await s.approved();
  await s.start({ skills: ['docx'] });
  assert.deepEqual(s.sent(), []);
  await s.start({ identity: 'neutral' });
  assert.deepEqual(s.sent(), []);
});

test('an unknown or unapproved identity stops the job before anything is recorded', async () => {
  const s = await setup();
  await saveIdentity(s.env, s.u.owner, LOOK, PICTURES);
  await assert.rejects(s.start({ identity: 'sample_co' }), { code: 'unknown_identity' });
  await assert.rejects(s.start({ identity: 'sample_co', skills: ['docx'] }), { code: 'bad_request' });
  assert.equal(s.db.raw.prepare('SELECT COUNT(*) n FROM exec_jobs').get().n, 0);
});

test('the first approved identity is the usual one; another is used when named', async () => {
  const s = await setup();
  await s.approved();
  await s.approved({ ...LOOK, name: 'reports', header: null });
  await s.start();
  assert.equal(s.sent()[0].name, 'sample_co.json');
  await s.start({ identity: 'reports' });
  assert.deepEqual(s.sent().map((f) => f.name), ['reports.json']);
});

test('a special variant is never the usual one, and its owner stays out of the event log', async () => {
  const s = await setup();
  await s.approved({ ...LOOK, only_for: 'Project B' });
  await s.start();
  assert.deepEqual(s.sent(), []);
  await s.start({ identity: 'sample_co' });
  assert.equal((await read(s.sent()[0])).only_for, 'Project B');
  assert.ok(!JSON.stringify(s.db.raw.prepare('SELECT * FROM events').all()).includes('Project B'));
});

test('a new version replaces the old one only when it is approved', async () => {
  const s = await setup();
  await s.approved();
  const next = await saveIdentity(s.env, s.u.owner, { ...LOOK, font: 'Tahoma' }, PICTURES);
  assert.equal(next.version, 2);
  await s.start();
  assert.equal((await read(s.sent()[0])).font, 'Arial');
  await approveIdentity(s.env, s.u.owner, next.id);
  await s.start();
  assert.equal((await read(s.sent()[0])).font, 'Tahoma');
  assert.deepEqual((await listIdentities(s.env, s.u.owner)).map((i) => [i.version, i.status, i.usual]), [[1, 'retired', false], [2, 'approved', true]]);
});

test('only the owner stores and approves identities', async () => {
  const s = await setup();
  const d = await saveIdentity(s.env, s.u.owner, LOOK, PICTURES);
  for (const who of [s.u.partner, s.u.staff]) {
    await assert.rejects(saveIdentity(s.env, who, LOOK, PICTURES), { code: 'forbidden' });
    await assert.rejects(approveIdentity(s.env, who, d.id), { code: 'forbidden' });
  }
});

test('document content, wrong pictures and a taken name are refused and nothing is stored', async () => {
  const s = await setup();
  const refused = (look, pictures = PICTURES) => assert.rejects(saveIdentity(s.env, s.u.owner, look, pictures), { code: 'bad_request' });
  for (const key of ['client', 'price', 'signature', 'stamp', 'date', 'status']) await refused({ ...LOOK, [key]: 'x' });
  await refused({ ...LOOK, header: { ...LOOK.header, stamp: 'x' } });
  await refused({ ...LOOK, name: 'neutral' });
  await refused({ ...LOOK, name: '../x' });
  await refused({ ...LOOK, colours: { ...LOOK.colours, line: 'red' } });
  await refused({ ...LOOK, margins_mm: { top: 40 } });
  await refused(LOOK, []);                                                          // the picture is missing
  await refused(LOOK, [...PICTURES, { name: 'signature.png', bytes: PNG }]);        // one that nothing uses
  await refused(LOOK, [{ name: 'my logo.png', bytes: new TextEncoder().encode('<svg onload="x">') }]);
  assert.equal(s.store.size, 0);
  assert.deepEqual(await listIdentities(s.env, s.u.owner), []);
});

test('a picture that changed in storage is not sent', async () => {
  const s = await setup();
  await s.approved();
  for (const k of s.store.keys()) s.store.set(k, new Uint8Array(PNG.length));
  await assert.rejects(s.start(), { code: 'start_failed' });
});

test('store, approve, list and use over HTTP', async () => {
  const s = await setup();
  const call = async (method, path, body) => {
    const r = routes({ mock: s.runtime }).find((x) => x.method === method && x.pattern.test(path));
    const res = await r.handler(new Request('https://hq.test' + path, { method, body: body && JSON.stringify(body) }), s.env, s.u.owner, path.match(r.pattern));
    return res.json();
  };
  const d = await call('POST', '/api/identities', { identity: LOOK, pictures: [{ name: 'my logo.png', base64: Buffer.from(PNG).toString('base64') }] });
  assert.equal(d.status, 'draft');
  assert.equal((await call('POST', `/api/identities/${d.id}/approve`)).status, 'approved');
  assert.equal((await call('GET', '/api/identities')).results.length, 1);
  await call('POST', '/api/jobs', { ...JOB, identity: 'sample_co' });
  assert.equal(s.sent().length, 2);
  await assert.rejects(call('POST', '/api/identities', { identity: LOOK, pictures: [{ name: 'my logo.png', base64: '%%' }] }), { code: 'bad_request' });
});

test('the skill itself accepts the files exactly as a job receives them', opts, async () => {
  const s = await setup();
  await s.approved();
  await s.start();
  const box = sandbox('company_docs');
  for (const f of s.sent()) writeFileSync(box.path(f.name), await f.read());
  box.python('from letterhead import *\nd = new_document(load_identity("sample_co.json"), "en")\nheading(d, "Sample", 1)\nfinish(d, "a.docx")\n');
  assert.match(box.pdf('a.docx'), /SAMPLE FOOTER/);
});

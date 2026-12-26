// The routes behind the workspace's work and settings pages. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { createRoutes } from '../../src/api/workspace-ui.js';
import { saveMemory, getMemory } from '../../src/lib/memory.js';
import { createTask } from '../../src/lib/tasks.js';
import { getSetting } from '../../src/lib/settings.js';

async function setup(deps) {
  const db = makeDb();
  const users = await seedUsers(db);
  const files = new Map([['docs/a', 'PDF']]);
  const env = { HQ_DB: db, HQ_FILES: { get: async (k) => (files.has(k) ? { body: files.get(k) } : null) } };
  const routes = createRoutes(deps);
  const call = async (user, method, path, body) => {
    const r = routes.find((x) => x.method === method && x.pattern.test(path));
    assert.ok(r, 'route ' + path);
    const req = new Request('https://hq.test' + path, { method, body: body && JSON.stringify(body) });
    return r.handler(req, env, user, path.match(r.pattern));
  };
  const get = async (...a) => (await call(...a)).json();
  return { db, users, call, get };
}
const event = (db, type) => db.prepare('SELECT * FROM events WHERE type = ?').bind(type).all().then((r) => r.results);
async function addDoc(db, id, visibility, owner = null) {
  const at = new Date().toISOString();
  await db.prepare('INSERT INTO documents (id, title, visibility, owner_id, current_version_id, created_at) VALUES (?,?,?,?,?,?)').bind('doc_' + id, id, visibility, owner, 'ver_' + id, at).run();
  await db.prepare('INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, mime, created_at) VALUES (?,?,?,?,?,?,?,?)').bind('ver_' + id, 'doc_' + id, 'docs/a', 'ملف ' + id + '.pdf', id, 3, 'text/html', at).run();
}

test('summary: the owner sees costs and drafts to approve; staff see neither, nor what is not theirs', async () => {
  const { db, users, get } = await setup();
  await saveMemory(db, users.staff, { title: 'ملاحظة', body: 'نص' });
  await saveMemory(db, users.staff, { title: 'خاصة', body: 'نص', visibility: 'private' });
  await createTask(db, users.owner, { title: 'مشتركة' });
  await createTask(db, users.owner, { title: 'مقيدة', visibility: 'restricted' });
  await addDoc(db, 'open', 'shared'); await addDoc(db, 'closed', 'restricted');
  const o = await get(users.owner, 'GET', '/api/workspace/summary');
  assert.deepEqual(o.approvals.map((a) => a.title), ['ملاحظة'], 'a private draft is nobody else\'s business');
  assert.equal(o.approvals[0].requested_by, 'Mahmoud');
  assert.equal(o.costs.budget_usd, 0);
  assert.equal(o.tasks.length, 2); assert.equal(o.files.length, 2);
  const s = await get(users.staff, 'GET', '/api/workspace/summary');
  assert.equal(s.costs, null); assert.equal(s.approvals.length, 0);
  assert.deepEqual(s.tasks.map((t) => t.title), ['مشتركة']); assert.deepEqual(s.files.map((f) => f.versionId), ['ver_open']);
});

test('approvals: decided once, by the right person, and logged; the memory record follows', async () => {
  const { db, users, call } = await setup();
  const rec = await saveMemory(db, users.staff, { title: 'أ', body: 'ب' });
  await db.prepare("INSERT INTO approvals (id, subject_kind, subject_id, requested_by, created_at) VALUES ('apr_1','memory_record',?,'usr_staff','2026-01-01')").bind(rec.id).run();
  const path = '/api/workspace/approvals/apr_1';
  await assert.rejects(call(users.staff, 'POST', path, { decision: 'approved' }), { status: 404 });
  await assert.rejects(call(users.owner, 'POST', path, { decision: 'maybe' }), { status: 400 });
  assert.equal((await call(users.owner, 'POST', path, { decision: 'approved' })).status, 200);
  assert.equal((await getMemory(db, users.owner, rec.id)).status, 'approved');
  assert.equal((await event(db, 'approval.approved')).length, 1);
  await assert.rejects(call(users.owner, 'POST', path, { decision: 'rejected' }), { status: 409 });
  assert.equal((await getMemory(db, users.owner, rec.id)).status, 'approved');
});

test('a memory draft without a formal request can be rejected by an approver only', async () => {
  const { db, users, call } = await setup();
  const rec = await saveMemory(db, users.staff, { title: 'أ', body: 'ب' });
  await assert.rejects(call(users.partner, 'POST', '/api/workspace/approvals/' + rec.id, { decision: 'rejected' }), { status: 403 });
  await call(users.owner, 'POST', '/api/workspace/approvals/' + rec.id, { decision: 'rejected', note: 'غير دقيق' });
  assert.equal((await getMemory(db, users.owner, rec.id)).status, 'rejected');
  assert.equal(JSON.parse((await event(db, 'memory.rejected'))[0].data).note, 'غير دقيق');
});

test('settings: only listed keys with valid values, only by the owner; amounts hidden from others', async () => {
  const { db, users, call, get } = await setup();
  const set = (u, key, value) => call(u, 'POST', '/api/workspace/settings', { key, value });
  await set(users.owner, 'budget.monthly_usd', 20);
  assert.equal(await getSetting(db, 'budget.monthly_usd'), 20);
  for (const [k, v] of [['budget.monthly_usd', -1], ['budget.monthly_usd', '5'], ['quality.mode', 'x'], ['limit.max_minutes', 9], ['constructor', true], ['feature.heavy_tasks', 'yes']]) {
    await assert.rejects(set(users.owner, k, v), { status: 400 }, k);
  }
  await assert.rejects(set(users.staff, 'quality.mode', 'economy'), { status: 403 });
  const s = await get(users.staff, 'GET', '/api/workspace/settings');
  assert.equal(s.can_edit, false); assert.equal(s.costs, null); assert.ok(!('budget.monthly_usd' in s.values));
});

test('files: a restricted file is not found for staff; a file is always a download', async () => {
  const { db, users, call } = await setup();
  await addDoc(db, 'closed', 'restricted');
  await assert.rejects(call(users.staff, 'GET', '/api/workspace/files/ver_closed'), { status: 404 });
  const r = await call(users.owner, 'GET', '/api/workspace/files/ver_closed');
  assert.match(r.headers.get('Content-Disposition'), /^attachment; filename\*=UTF-8''%D9/);
  assert.equal(r.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(await r.text(), 'PDF');
});

test('long tasks come from the execution stream, without amounts for people who may not see costs', async () => {
  let cancelled = null;
  const { users, call, get } = await setup({ listJobs: async () => [{ id: 'job_1', goal: 'دراسة', status: 'running', usd: 0.4, budgetUsd: 2, deadlineAt: null }], cancelJob: async (env, user, id) => { cancelled = id; } });
  const o = await get(users.owner, 'GET', '/api/workspace/summary');
  assert.deepEqual([o.jobs[0].goal, o.jobs[0].active, o.jobs[0].usd], ['دراسة', true, 0.4]);
  assert.ok(!('usd' in (await get(users.staff, 'GET', '/api/workspace/summary')).jobs[0]));
  await call(users.owner, 'POST', '/api/workspace/jobs/job_1/cancel');
  assert.equal(cancelled, 'job_1');
});

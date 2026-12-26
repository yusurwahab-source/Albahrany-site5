// The routes behind the workspace's work and settings pages. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { routes } from '../../src/api/workspace-ui.js';
import { saveMemory, getMemory } from '../../src/lib/memory.js';
import { createTask } from '../../src/lib/tasks.js';
import { getSetting } from '../../src/lib/settings.js';

async function setup() {
  const db = makeDb();
  const users = await seedUsers(db);
  const env = { HQ_DB: db };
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

test('summary: everyone sees the company\'s work (D-038); drafts to approve go to the owner, private records to nobody else', async () => {
  const { db, users, get } = await setup();
  await saveMemory(db, users.staff, { title: 'ملاحظة', body: 'نص' });
  await saveMemory(db, users.staff, { title: 'خاصة', body: 'نص', visibility: 'private' });
  await createTask(db, users.owner, { title: 'مشتركة' });
  await createTask(db, users.owner, { title: 'شخصية', visibility: 'private' });
  await addDoc(db, 'open', 'shared'); await addDoc(db, 'closed', 'private', 'usr_owner');
  const o = await get(users.owner, 'GET', '/api/workspace/summary');
  assert.deepEqual(o.approvals.map((a) => a.title), ['ملاحظة'], 'a private draft is nobody else\'s business');
  assert.equal(o.approvals[0].requested_by, 'Mahmoud');
  assert.equal(o.costs.budget_usd, 0);
  assert.equal(o.tasks.length, 2); assert.equal(o.files.length, 2);
  const s = await get(users.staff, 'GET', '/api/workspace/summary');
  assert.equal(s.approvals.length, 0);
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

test('settings: only listed keys with valid values, only by the owner; amounts only for people who may see costs', async () => {
  const { db, users, call, get } = await setup();
  const set = (u, key, value) => call(u, 'POST', '/api/workspace/settings', { key, value });
  await set(users.owner, 'budget.monthly_usd', 20);
  assert.equal(await getSetting(db, 'budget.monthly_usd'), 20);
  for (const [k, v] of [['budget.monthly_usd', -1], ['budget.monthly_usd', '5'], ['quality.mode', 'x'], ['limit.max_minutes', 9], ['constructor', true], ['feature.heavy_tasks', 'yes']]) {
    await assert.rejects(set(users.owner, k, v), { status: 400 }, k);
  }
  await assert.rejects(set(users.staff, 'quality.mode', 'economy'), { status: 403 });
  await db.prepare("DELETE FROM permissions WHERE role = 'staff' AND action = 'costs.read'").bind().run();
  const s = await get(users.staff, 'GET', '/api/workspace/settings');
  assert.equal(s.can_edit, false); assert.equal(s.costs, null); assert.ok(!('budget.monthly_usd' in s.values));
});

test('long tasks: the newest first, a private one only for its owner', async () => {
  const { db, users, get } = await setup();
  const add = (id, visibility, at) => db.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, visibility, network, budget_usd, usd, deadline_at, created_at)
      VALUES (?, 'usr_owner', ?, 'running', 'mock', 'claude-haiku-5-5', ?, '{"mode":"none"}', 2, 0.35, '2030-01-01', ?)`).bind(id, 'عمل ' + id, visibility, at).run();
  await add('job_1', 'shared', '2026-01-01'); await add('job_2', 'private', '2026-01-02');
  const o = await get(users.owner, 'GET', '/api/workspace/summary');
  assert.deepEqual(o.jobs.map((j) => [j.id, j.active, j.usd]), [['job_2', true, 0.35], ['job_1', true, 0.35]]);
  assert.equal(o.costs.month_usd, 0, 'reserved money is not shown as spent');
  assert.equal(Math.round(o.costs.reserved_usd * 100), 330);
  assert.deepEqual((await get(users.staff, 'GET', '/api/workspace/summary')).jobs.map((j) => j.id), ['job_1']);
});

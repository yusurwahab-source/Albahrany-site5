// The routes behind the workspace's work and settings pages. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { routes } from '../../src/api/workspace-ui.js';
import { saveMemory, getMemory } from '../../src/lib/memory.js';
import { createTask } from '../../src/lib/tasks.js';
import { getSetting } from '../../src/lib/settings.js';
import { startRole, finishRole } from '../../src/lib/roles.js';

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

test('long tasks: the last progress comes with the list', async () => {
  const { db, users, get } = await setup();
  await db.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, network, budget_usd, deadline_at, created_at)
      VALUES ('job_1', 'usr_owner', 'عمل', 'running', 'mock', 'claude-haiku-5-5', '{"mode":"none"}', 2, '2030-01-01', '2026-01-01')`).bind().run();
  const last = async () => (await get(users.owner, 'GET', '/api/workspace/summary')).jobs[0].last_progress;
  assert.equal(await last(), null);
  for (const t of ['خطوة أولى', 'خطوة ثانية']) await db.prepare("INSERT INTO exec_progress (job_id, at, text) VALUES ('job_1', '2026-01-01', ?)").bind(t).run();
  assert.equal(await last(), 'خطوة ثانية');
});

test('team: every employee has its Arabic texts; states come from real events and jobs only', async () => {
  const { db, users, get } = await setup();
  const team = async (u = users.owner) => { const d = await get(u, 'GET', '/api/workspace/roles'); return { ...d, by: Object.fromEntries(d.roles.map((r) => [r.name, r])) }; };
  let t = await team();
  assert.ok(t.roles.length >= 35);
  assert.deepEqual(t.roles.filter((r) => !r.title || !r.mission).map((r) => r.name), []);
  assert.ok(t.by.quotation_specialist.approval);
  assert.equal(t.by.project_manager.approval, null);
  assert.ok(t.roles.every((r) => r.can.length && r.cannot.length && r.ask && r.waiting.every((w) => w.code && w.text)), 'each says what it can, cannot and lacks');
  assert.ok(t.roles.every((r) => r.enabled && !r.working && r.last_at === null && r.done_30d === 0), 'nothing is claimed before it happened');

  await startRole(db, 'project_manager');
  assert.equal((await team()).by.project_manager.working, true);
  await finishRole(db, 'project_manager');
  await startRole(db, 'hvac_engineer'); await finishRole(db, 'hvac_engineer', { outcome: 'stopped' });
  // a start whose turn was cut off long ago is not work going on
  await db.prepare("INSERT INTO events (id, at, actor_kind, actor_id, type, subject_kind, subject_id, data) VALUES ('evt_old', '2026-01-01T00:00:00.000Z', 'role', 'fire_engineer', 'role.started', 'role', 'fire_engineer', '{}')").bind().run();
  await db.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, visibility, network, budget_usd, deadline_at, created_at, role)
      VALUES ('job_1', 'usr_owner', 'دراسة خاصة', 'running', 'mock', 'claude-haiku-5-5', 'private', '{"mode":"none"}', 2, '2030-01-01', '2026-01-01T00:00:00.000Z', 'cost_estimator')`).bind().run();
  t = await team();
  assert.deepEqual([t.by.project_manager.working, t.by.project_manager.done_30d, t.by.hvac_engineer.done_30d], [false, 1, 0]);
  assert.deepEqual([t.by.fire_engineer.working, t.by.cost_estimator.working], [false, true]);

  const mine = await get(users.owner, 'GET', '/api/workspace/roles/cost_estimator'), theirs = await get(users.staff, 'GET', '/api/workspace/roles/cost_estimator');
  assert.deepEqual([mine.jobs.map((j) => j.goal), theirs.jobs], [['دراسة خاصة'], []], 'a private task is named to its owner only');
  assert.deepEqual((await get(users.staff, 'GET', '/api/workspace/roles/project_manager')).history.map((e) => [e.type, e.outcome]), [['finished', 'done']]);
});

test('team: only the owner switches an employee off and on; the orchestrator stays on', async () => {
  const { db, users, call, get } = await setup();
  const set = (u, name, enabled) => call(u, 'POST', '/api/workspace/roles/' + name, { enabled });
  assert.equal((await get(users.staff, 'GET', '/api/workspace/roles')).can_edit, false);
  await assert.rejects(set(users.staff, 'marketing_agent', false), { status: 403 });
  await assert.rejects(set(users.owner, 'marketing_agent', 'no'), { status: 400 });
  await assert.rejects(set(users.owner, 'executive_orchestrator', false), { status: 400 });
  await assert.rejects(set(users.owner, 'nobody', false), { status: 404 });
  await assert.rejects(call(users.owner, 'GET', '/api/workspace/roles/nobody'), { status: 404 });
  await set(users.owner, 'marketing_agent', false);
  await assert.rejects(startRole(db, 'marketing_agent'), { status: 409 });
  assert.equal((await get(users.owner, 'GET', '/api/workspace/roles')).roles.find((r) => r.name === 'marketing_agent').enabled, false);
  await set(users.owner, 'marketing_agent', true);
  assert.deepEqual((await get(users.owner, 'GET', '/api/workspace/roles/marketing_agent')).history.map((e) => e.type), ['enabled', 'refused', 'disabled']);
});

test('system: the month\'s cost by purpose, from the records; people for the owner and the partners', async () => {
  const { db, users, get } = await setup();
  const at = new Date().toISOString(), system = (u) => get(u, 'GET', '/api/workspace/system');
  assert.deepEqual((await system(users.owner)).costs.purposes, [], 'nothing is claimed before it happened');
  for (const [c, m, channel] of [['cnv_w', 'msg_w', 'workspace'], ['cnv_t', 'msg_t', 'telegram_private']]) {
    await db.prepare('INSERT INTO conversations (id, channel, external_id, user_id, created_at) VALUES (?,?,?,?,?)').bind(c, channel, c, users.owner.id, at).run();
    await db.prepare("INSERT INTO messages (id, conversation_id, direction, text, created_at) VALUES (?,?,'in','سؤال',?)").bind(m, c, at).run();
  }
  const cost = (id, when, kind, usd, ref, user) => db.prepare("INSERT INTO costs (id, at, kind, provider, model, usd, user_id, task_ref) VALUES (?,?,?,'anthropic','claude-haiku-5-5',?,?,?)").bind(id, when, kind, usd, user, ref).run();
  await cost('c1', at, 'model', 0.5, 'msg_w', users.owner.id);
  await cost('c2', at, 'model', 0.25, 'msg_t', users.staff.id);
  await cost('c3', at, 'sandbox', 1, 'msg_w', users.owner.id);
  await cost('c4', at, 'model', 0.125, null, users.owner.id);
  await cost('c5', '2020-01-01T00:00:00Z', 'model', 9, 'msg_w', users.owner.id);
  const mine = (await system(users.owner)).costs, theirs = (await system(users.staff)).costs;
  assert.deepEqual(mine.purposes.map((p) => [p.key, p.usd]), [['sandbox', 1], ['workspace', 0.5], ['telegram', 0.25], ['other', 0.125]]);
  assert.equal(mine.spent_usd, 1.875);
  assert.deepEqual(mine.people.map((p) => p.usd), [1.625, 0.25]);
  assert.equal(theirs.people, null);
  assert.equal((await system(users.partner)).costs.people.length, 2);
  await db.prepare("DELETE FROM permissions WHERE role = 'staff' AND action = 'costs.read'").run();
  assert.equal((await system(users.staff)).costs, null);
});

test('system: a part is ready only when everything it needs is there', async () => {
  const { db, users } = await setup();
  const handler = routes.find((r) => r.pattern.test('/api/workspace/system')).handler;
  const parts = async (env = {}) => Object.fromEntries((await (await handler(new Request('https://hq.test/api/workspace/system'), { HQ_DB: db, ...env }, users.owner)).json()).parts.map((p) => [p.key, p]));
  let p = await parts();
  assert.deepEqual([p.ai.why, p.jobs.why, p.telegram.why, p.files.why, p.background.state], ['no_key', 'no_runtime', 'no_key', 'empty', 'ok']);
  const env = { ANTHROPIC_API_KEY: 'x', TELEGRAM_BOT_TOKEN: 'x', TELEGRAM_WEBHOOK_SECRET: 'x' };
  assert.equal((await parts(env)).ai.why, 'no_budget');
  await db.prepare("UPDATE settings SET value = '5' WHERE key = 'budget.monthly_usd'").run();
  await db.prepare("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'").run();
  p = await parts({ ...env, ENVIRONMENT: 'production' });
  assert.deepEqual([p.ai.state, p.telegram.state, p.jobs.why], ['ok', 'ok', 'no_runtime'], 'the stand-in runtime does not count in production');
  await db.prepare("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'claude_managed_agents'").run();
  assert.equal((await parts({ ...env, ENVIRONMENT: 'production' })).jobs.state, 'ok');
  assert.ok(!JSON.stringify(await parts({ ...env, ANTHROPIC_API_KEY: 'sk-secret' })).includes('sk-secret'));
  await db.prepare("INSERT INTO channel_outbox (dedupe_key, chat_id, kind, status, created_at) VALUES ('d1','1','text','failed',?)").bind(new Date().toISOString()).run();
  await db.prepare("INSERT INTO costs (id, at, kind, usd) VALUES ('c1', ?, 'model', 5)").bind(new Date().toISOString()).run();
  p = await parts(env);
  assert.deepEqual([p.telegram.state, p.telegram.failed, p.ai.why, p.jobs.why], ['problem', 1, 'budget_reached', 'budget_reached']);
});

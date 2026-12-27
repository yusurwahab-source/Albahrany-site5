// A project's state said in plain words, and the office roles that do the work. Names are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { registerProject, listProjects } from '../../src/lib/brain/store.js';
import { projectList } from '../../src/lib/brain/projects.js';
import { parseProjectState, roleFor } from '../../src/lib/brain/control.js';
import { createTask } from '../../src/lib/tasks.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled } from '../../src/lib/roles.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); const s = steps[calls.length - 1]; if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const palm = await registerProject(db, u.owner, 'مجمع النخيل'), oasis = await registerProject(db, u.owner, 'برج الواحة');
  const state = async (p) => (await db.prepare('SELECT status FROM entities WHERE id = ?').bind(p.id).first()).status;
  const roleEvents = async () => (await db.prepare("SELECT type, subject_id FROM events WHERE subject_kind = 'role' AND type LIKE 'role.%' ORDER BY rowid").all()).results.map((e) => `${e.subject_id} ${e.type}`);
  return { db, u, env, palm, oasis, state, roleEvents };
}

test('a stated project state is recorded by rule, without a model, and can be changed back', async () => {
  const { db, u, env, palm, oasis, state } = await setup();
  const m = scripted();
  for (const [text, want] of [['مشروع مجمع النخيل خلص', 'done'], ['مشروع مجمع النخيل متوقف حالياً', 'on_hold'], ['سجل مشروع مجمع النخيل ملغي', 'cancelled'], ['مشروع مجمع النخيل رجع شغال', 'open']]) {
    const r = await handleMessage(env, u.owner, { text }, m);
    assert.equal(await state(palm), want, text); assert.match(r.reply, /مجمع النخيل/); assert.deepEqual(r.sources, [{ kind: 'project', id: palm.id, title: 'مجمع النخيل' }]);
  }
  assert.equal(await state(oasis), 'registered'); assert.equal(m.calls.length, 0);
  assert.equal((await listProjects(db, u.owner)).length, 2);
  const e = (await db.prepare("SELECT data FROM events WHERE type = 'project.state' ORDER BY rowid").all()).results.map((x) => JSON.parse(x.data));
  assert.deepEqual(e[1], { from: 'done', to: 'on_hold' });
});

test('questions, negations, orders and longer sentences are not statements of state', async () => {
  const projects = [{ id: 'p', name: 'مجمع النخيل' }];
  for (const t of ['مشروع مجمع النخيل خلص؟', 'هل مشروع مجمع النخيل خلص', 'مشروع مجمع النخيل ما خلص', 'وقف متابعة مشروع مجمع النخيل', 'مشروع مجمع النخيل خلص وجهز الفاتورة', 'سجل مشروع مجمع النخيل', 'خلص الدوام', 'إذا مشروع مجمع النخيل خلص كلي'])
    assert.equal(parseProjectState(t, projects, null), null, t);
});

test('"this project is finished" with no project in the conversation asks which one', async () => {
  const { u, env } = await setup();
  assert.match((await handleMessage(env, u.owner, { text: 'هذا المشروع خلص' }, scripted())).reply, /أي مشروع/);
});

test('a person without the right to write company knowledge cannot change a state', async () => {
  const { db, u, env, palm, state } = await setup();
  await db.prepare("DELETE FROM permissions WHERE role = 'staff' AND action = 'memory.write'").run();
  assert.match((await handleMessage(env, u.staff, { text: 'مشروع مجمع النخيل خلص' }, scripted())).reply, /صلاحية/);
  assert.equal(await state(palm), 'registered');
});

test('the list shows recorded states with their day, late tasks, and filters by state', async () => {
  const { db, u, env, palm } = await setup();
  await handleMessage(env, u.owner, { text: 'مشروع مجمع النخيل متوقف' }, scripted());
  await createTask(db, u.owner, { title: 'أ', projectId: palm.id, dueAt: '2020-01-01T00:00:00.000Z' });
  await createTask(db, u.owner, { title: 'ب', projectId: palm.id, dueAt: '2090-01-01T00:00:00.000Z' });
  const { projects } = await projectList(db, u.owner), p = projects.find((x) => x.id === palm.id), other = projects.find((x) => x.id !== palm.id);
  assert.equal(p.state, 'on_hold'); assert.match(p.state_since, /^\d{4}-\d\d-\d\d$/); assert.equal(p.open_tasks, 2); assert.equal(p.overdue_tasks, 1);
  assert.ok(!('state' in other));
  const m = scripted({ tool: 'list_projects', args: { state: 'on_hold' } }, { reply: 'مجمع النخيل متوقف.', basis: 'company', sources: [palm.id] });
  const r = await handleMessage(env, u.partner, { text: 'ياهي المشاريع الواقفة من فترة عدنا' }, m);
  const seen = m.calls[1].messages.at(-1).content;
  assert.match(seen, /مجمع النخيل/); assert.doesNotMatch(seen, /برج الواحة/); assert.match(r.reply, /متوقف/);
  assert.match((await handleMessage(env, u.owner, { text: 'شنو المشاريع' }, scripted())).reply, /مجمع النخيل \(متوقف\)/);
});

test('the model can record a state too', async () => {
  const { u, env, palm, state } = await setup();
  const m = scripted({ tool: 'set_project_state', args: { project: 'مجمع النخيل', state: 'done' } }, { reply: 'تسجل إن المشروع منتهي.', basis: 'action' });
  await handleMessage(env, u.owner, { text: 'البارحة سلمنا مجمع النخيل وانتهينا منه نهائياً' }, m);
  assert.equal(await state(palm), 'done');
});

test('office work belongs to its role, and the role activity shows it', async () => {
  assert.equal(roleFor('شنو وضع المشاريع المتأخرة'), 'project_manager');
  assert.equal(roleFor('شنو أحدث نسخة من العقد'), 'document_controller');
  assert.equal(roleFor('ذكرني باجر أتصل بالمورد'), 'executive_assistant');
  assert.equal(roleFor('شنو معنى تبريد مركزي'), null);
  const { u, env, roleEvents } = await setup();
  await handleMessage(env, u.owner, { text: 'مشروع مجمع النخيل خلص' }, scripted());
  await handleMessage(env, u.owner, { text: 'شنو المهام' }, scripted());
  assert.deepEqual(await roleEvents(), ['project_manager role.started', 'project_manager role.finished', 'executive_assistant role.started', 'executive_assistant role.finished']);
});

test('a role that is switched off does not work, by rule or by model', async () => {
  const { db, u, env, palm, state } = await setup();
  await setRoleEnabled(db, u.owner, 'project_manager', false);
  const m = scripted();
  assert.match((await handleMessage(env, u.owner, { text: 'مشروع مجمع النخيل خلص' }, m)).reply, /مدير المشاريع متوقف/);
  assert.match((await handleMessage(env, u.owner, { text: 'شنو وضع المشاريع المتأخرة' }, m)).reply, /مدير المشاريع متوقف/);
  assert.equal(await state(palm), 'registered'); assert.equal(m.calls.length, 0);
});

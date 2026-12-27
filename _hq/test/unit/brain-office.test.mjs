// The office roles: whose tool is used, what stands still, what collides. Names are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { registerProject, setProjectState } from '../../src/lib/brain/store.js';
import { parseOffice } from '../../src/lib/brain/control.js';
import { TOOLS } from '../../src/lib/brain/tools.js';
import { createTask } from '../../src/lib/tasks.js';
import { listRoles, setRoleEnabled, rolesActivity } from '../../src/lib/roles.js';
import { setSetting } from '../../src/lib/settings.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); const s = steps[calls.length - 1]; if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const events = async () => (await db.prepare("SELECT type, subject_id FROM events WHERE subject_kind = 'role' AND type IN ('role.started','role.finished') ORDER BY rowid").all()).results.map((e) => `${e.subject_id} ${e.type.slice(5)}`);
  return { db, u, env, events };
}
const GROUP = { channel: 'telegram_group', externalId: '-9' };

test('every tool and skill in the registry exists, and a tool has one executive owner', async () => {
  const { db, u } = await setup();
  const roles = await listRoles(db, u.owner), skills = (await db.prepare('SELECT name FROM skills').all()).results.map((s) => s.name), owned = [];
  for (const r of roles) {
    for (const t of r.definition.tools) assert.ok(TOOLS[t], `${r.name}: ${t}`);
    for (const s of r.definition.skills) assert.ok(skills.includes(s), `${r.name}: ${s}`);
    if (r.department === 'executive') owned.push(...r.definition.tools);
    if (r.name !== 'executive_orchestrator') assert.ok(r.definition.tools.length, r.name);
  }
  assert.equal(new Set(owned).size, owned.length);
});

test('a tool the model uses is the work of the role that owns it, once per turn', async () => {
  const { db, u, env, events } = await setup();
  const m = scripted({ tool: 'save_memory', args: { type: 'note', title: 'المخزن', body: 'المخزن الجديد بالكرادة' } }, { tool: 'save_memory', args: { type: 'note', title: 'البوابة', body: 'بوابة المخزن من الشارع الخلفي' } }, { reply: 'انحفظت.', basis: 'action' });
  await handleMessage(env, u.owner, { text: 'خلي ببالك المخزن الجديد بالكرادة وبوابته من الشارع الخلفي' }, m);
  assert.deepEqual(await events(), ['executive_orchestrator started', 'knowledge_manager started', 'executive_orchestrator finished', 'knowledge_manager finished']);
  assert.ok((await rolesActivity(db, u.owner)).every((r) => !r.working));
});

test('a role that is off takes its tools away, for the model and for rules', async () => {
  const { db, u, env, events } = await setup();
  await setRoleEnabled(db, u.owner, 'knowledge_manager', false);
  const m = scripted({ tool: 'save_memory', args: { type: 'note', title: 'المخزن', body: 'المخزن بالكرادة' } }, { reply: 'مدير المعرفة متوقف، فما حفظتها.', basis: 'chat' });
  await handleMessage(env, u.owner, { text: 'خلي ببالك المخزن بالكرادة' }, m);
  assert.match(m.calls[1].messages.at(-1).content, /ERROR مدير المعرفة/);
  assert.match((await handleMessage(env, u.owner, { text: 'سجل ملاحظة: المخزن بالكرادة' }, scripted())).reply, /مدير المعرفة متوقف/);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM memory_records').first()).n, 0);
  assert.ok(!(await events()).some((e) => e.startsWith('knowledge_manager')));
});

test('a specialist is told its tools, and only skills that are there', async () => {
  const { u, env } = await setup();
  const m = scripted({ reply: 'شنو المشروع؟', basis: 'chat' });
  await handleMessage(env, u.owner, { text: 'ادرس المشروع بالتفصيل وجهز عرض سعر ملف وورد لزبون جديد' }, m);
  assert.match(m.calls[0].system, /Work mainly with: [^.]*calculate/); 
  assert.match(m.calls[0].system, /Skills that fit this work: company_docs, xlsx\./);
  env.ENVIRONMENT = 'production';                                       // experimental skills are not offered there
  const live = scripted({ reply: 'شنو المشروع؟', basis: 'chat' });
  await handleMessage(env, u.owner, { text: 'ادرس المشروع بالتفصيل وجهز عرض سعر ملف وورد لزبون جديد' }, live);
  assert.doesNotMatch(live.calls[0].system, /company_docs/);
});

test('what stands still is answered from the records, by the operations manager', async () => {
  const { db, u, env, events } = await setup();
  assert.match((await handleMessage(env, u.owner, { text: 'شنو الشغل الواقف؟' }, scripted())).reply, /ماكو شغل متأخر/);
  const p = await registerProject(db, u.owner, 'مجمع النخيل'); await setProjectState(db, u.owner, p.id, 'open');
  await db.prepare("UPDATE entities SET created_at = '2020-01-01T00:00:00Z' WHERE id = ?").bind(p.id).run();
  await createTask(db, u.owner, { title: 'رد المورد', dueAt: '2020-02-01T00:00:00.000Z', assigneeId: u.staff.id });
  const old = await createTask(db, u.owner, { title: 'ترتيب المخزن' }); await db.prepare("UPDATE tasks SET created_at = '2020-01-05', last_update_at = '2020-01-05' WHERE id = ?").bind(old.id).run();
  await createTask(db, u.owner, { title: 'مهمة جديدة' });
  await createTask(db, u.owner, { title: 'سر خاص', visibility: 'private', dueAt: '2020-02-01T00:00:00.000Z' });
  await db.prepare("INSERT INTO approvals (id, subject_kind, subject_id, created_at) VALUES ('apr_1', 'memory_record', 'x', '2020-01-01')").run();
  const r = await handleMessage(env, u.owner, { text: 'شنو المهام المتأخرة' }, scripted());
  for (const s of [/رد المورد \(Mahmoud\)/, /ترتيب المخزن/, /سر خاص/, /موافقتك[^\n]*1/, /مجمع النخيل، آخر حركة/]) assert.match(r.reply, s);
  assert.doesNotMatch(r.reply, /مهمة جديدة/);
  for (const [who, at] of [[u.partner, {}], [u.owner, GROUP]]) { const x = await handleMessage(env, who, { text: 'شنو المهام المتأخرة', ...at }, scripted()); assert.match(x.reply, /رد المورد/); assert.doesNotMatch(x.reply, /سر خاص|موافقتك/); }
  assert.deepEqual([...new Set(await events())], ['operations_manager started', 'operations_manager finished']);
});

test('what collides is answered from the records, by the coordination officer', async () => {
  const { db, u, env } = await setup();
  assert.match((await handleMessage(env, u.owner, { text: 'اكو تعارضات؟' }, scripted())).reply, /ما لكيت تعارض/);
  const p = await registerProject(db, u.owner, 'مجمع النخيل');
  await createTask(db, u.owner, { title: 'متابعة عرض المورد للدكت', projectId: p.id, assigneeId: u.staff.id });
  await createTask(db, u.owner, { title: 'متابعة عرض المورد الدكت', projectId: p.id, assigneeId: u.partner.id });
  await createTask(db, u.owner, { title: 'متابعة الدفعة' });
  await setProjectState(db, u.owner, p.id, 'done');
  await db.prepare("INSERT INTO knowledge_gaps (id, question, why, status, created_at) VALUES ('g', 'أكو تعارض عن الضمان: 12 شهر أو 24 شهر. ياهو الصحيح؟', 'contradiction', 'asked', '2020-01-01')").run();
  const r = await handleMessage(env, u.owner, { text: 'شوف التعارضات عدنا' }, scripted());
  for (const s of [/ممكن مكررة \(1\)/, /بدون شخص مسؤول \(1\):\n- متابعة الدفعة/, /مجمع النخيل \(منتهي\)، مهام: 2/, /12 شهر أو 24/]) assert.match(r.reply, s);
  assert.doesNotMatch((await handleMessage(env, u.owner, { text: 'شوف التعارضات', ...GROUP }, scripted())).reply, /12 شهر/);
  const m = scripted({ tool: 'check_coordination', args: {} }, { reply: 'أكو مهمتين ممكن تكون مكررة.', basis: 'company', sources: [(await db.prepare('SELECT id FROM tasks LIMIT 1').first()).id] });
  assert.match((await handleMessage(env, u.owner, { text: 'هل أكو شغل مكرر بمشروع مجمع النخيل بين محمود وقيلان' }, m)).reply, /مكررة/);
});

test('engineering clashes and other sentences are not the office checks', () => {
  for (const t of ['شوف تعارض الدكت ويا الجسور', 'شنو المشاريع المتأخرة', 'وقف الشغل', 'شنو المهام', 'المورد متأخر بالرد شنو نسوي']) assert.equal(parseOffice(t), null, t);
  assert.equal(parseOffice('شنو المتأخر عدنا؟'), 'review'); assert.equal(parseOffice('أكو شغل مكرر؟'), 'coordination');
});

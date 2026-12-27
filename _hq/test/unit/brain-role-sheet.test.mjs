// The role test sheet: one sample request for each digital employee, really handled by that employee, and what each says
// it can and cannot do (T-033, T-037). The samples are the ones the team page shows. Scripted model, invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { roleFor } from '../../src/lib/brain/control.js';
import { TOOLS } from '../../src/lib/brain/tools.js';
import { PROFILES, ABILITIES, roleProfiles } from '../../src/lib/brain/profiles.js';
import { setSetting } from '../../src/lib/settings.js';
import { listRoles, setRoleEnabled } from '../../src/lib/roles.js';

const KEY = { ANTHROPIC_API_KEY: 'not-a-key' };
async function setup({ budget = 50, env: extra = KEY } = {}) {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db, ...extra };
  if (budget) await setSetting(db, u.owner, 'budget.monthly_usd', budget);
  const calls = [], registry = { anthropic: { async complete(req) { calls.push(req); return { text: JSON.stringify({ reply: 'شنو التفاصيل؟', basis: 'chat' }), inputTokens: 1, outputTokens: 1 }; } } };
  const roles = await listRoles(db, u.owner);
  return { db, u, env, calls, roles, say: (text) => handleMessage(env, u.owner, { text }, { registry }), of: async (name, who = u.owner) => (await roleProfiles(env, who))[name] };
}
const heavyOn = (db) => db.prepare("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'claude_managed_agents'").run();

test('role sheet: every employee has a sample request, and the request is really handled by that employee and no other', async (t) => {
  const { roles } = await setup();
  assert.equal(roles.length, 35);
  assert.deepEqual(Object.keys(PROFILES).sort(), roles.map((r) => r.name).sort());
  for (const r of roles) await t.test(`${r.definition.title_ar}: ${PROFILES[r.name].ask}`, async () => {
    const s = await setup();
    await s.say(PROFILES[r.name].ask);
    const did = (await s.db.prepare("SELECT subject_id, json_extract(data, '$.outcome') o FROM events WHERE type = 'role.finished'").all()).results;
    assert.deepEqual(did.map((e) => [e.subject_id, e.o]), [[r.name, 'done']]);
    if (s.calls.length && r.name !== 'executive_orchestrator') assert.ok(s.calls[0].system.includes(`You are working as: ${r.definition.title_ar}.`));
  });
});

test('role sheet: an employee said to work without a model really does, for a short request', async () => {
  const known = { executive_assistant: 'شنو المهام', project_manager: 'سجل مشروع برج دجلة', document_controller: 'آخر عرض لمشروع برج دجلة', risk_analyst: 'راجع مخاطر مشروع برج دجلة' };
  const s = await setup({ budget: 0, env: {} });
  await s.say(known.project_manager);
  for (const [name, p] of Object.entries(PROFILES).filter(([, x]) => x.rules)) {
    const before = (await s.db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'role.finished' AND subject_id = ?").bind(name).first()).n;
    await s.say(name === 'project_manager' ? 'مشروع برج دجلة متوقف' : known[name] || p.ask);
    assert.ok((await s.db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'role.finished' AND subject_id = ?").bind(name).first()).n > before, name);
  }
  assert.equal(s.calls.length, 0);
});

test('new commercial and research routing does not take what belongs to others', () => {
  const cases = { 'ذكرني أتابع المورد باجر': 'executive_assistant', 'أريد أتمتة متابعة الموردين': 'automation_engineer', 'راجع العقد وشوف الدفعات': 'contract_reviewer', 'تابع ويا المجهز على التسليم': 'supplier_relations',
    'شنو أخبار الموردين': null, 'الزبون وصل': null, 'دفعنا للنقل': null, 'قدر الإمكان خلي الجواب قصير': null, 'سويلي بحث فني عن مواصفات الجلر': 'technical_researcher', 'اكتبلي كشف حساب للمورد': 'accounting_assistant' };
  for (const [text, role] of Object.entries(cases)) assert.equal(roleFor(text), role, text);
});

test('what an employee can do comes from the tools it has; every tool of a role has words', async () => {
  const { roles, u, env } = await setup(), all = await roleProfiles(env, u.staff);
  for (const r of roles) {
    const p = all[r.name];
    assert.ok(p.can.length && p.cannot.length && p.ask, r.name);
    for (const t of r.definition.tools) assert.ok(TOOLS[t] && (ABILITIES[t] || t === 'start_heavy_job'), `${r.name}: ${t}`);
    for (const line of Object.entries(ABILITIES).filter(([t]) => !r.definition.tools.includes(t)).map(([, w]) => w)) if (!r.definition.tools.some((t) => ABILITIES[t] === line)) assert.ok(!p.can.includes(line), `${r.name} claims: ${line}`);
  }
});

test('files and studies are claimed only when they can really be made, and what is missing is named', async () => {
  const s = await setup(), claims = (p) => p.can.some((x) => /PowerPoint/.test(x)), why = (p) => p.waiting.map((w) => w.code);
  let p = await s.of('presentation_specialist');
  assert.equal(claims(p), false); assert.deepEqual(why(p), ['runtime']);
  await heavyOn(s.db);
  p = await s.of('presentation_specialist');
  assert.equal(claims(p), true); assert.deepEqual(p.waiting, []);
  s.env.ENVIRONMENT = 'production';   // the skill is still experimental there
  p = await s.of('presentation_specialist');
  assert.equal(claims(p), false); assert.deepEqual(why(p), ['skill']); assert.match(p.waiting[0].text, /PowerPoint/);
  delete s.env.ENVIRONMENT;
  assert.deepEqual(why(await s.of('deep_researcher')), ['web']);
  await setSetting(s.db, s.u.owner, 'feature.deep_research', true);
  assert.deepEqual((await s.of('deep_researcher')).waiting, []);
  await setSetting(s.db, s.u.owner, 'feature.heavy_tasks', false);
  assert.deepEqual(why(await s.of('presentation_specialist')), ['heavy_off']);
  delete s.env.ANTHROPIC_API_KEY;
  assert.match((await s.of('hvac_engineer')).waiting[0].text, /لا يستطيع العمل/);
  assert.match((await s.of('security_reviewer')).waiting[0].text, /من السجلات فقط/);
  await setRoleEnabled(s.db, s.u.owner, 'hvac_engineer', false);
  assert.deepEqual(why(await s.of('hvac_engineer')), ['off', 'ai']);
});

test('reading all profiles asks the database the same few times however many roles there are, and calls no model', async () => {
  const s = await setup(); let n = 0;
  const env = { ...s.env, HQ_DB: { ...s.db, prepare: (q) => { n++; return s.db.prepare(q); } } };
  await roleProfiles(env, s.u.owner); const all = n;
  await s.db.prepare("DELETE FROM roles_registry WHERE name NOT IN ('hvac_engineer')").run();
  n = 0; await roleProfiles(env, s.u.owner);
  assert.equal(n, all); assert.equal(s.calls.length, 0);
});

test('an employee whose work is a long job is offered one for its own request, and it still waits for a yes', async () => {
  const s = await setup();
  await s.say(PROFILES.presentation_specialist.ask);
  assert.doesNotMatch(s.calls[0].system, /- start_heavy_job/, 'not offered while nothing can run it');
  await heavyOn(s.db);
  await s.say(PROFILES.presentation_specialist.ask);
  assert.match(s.calls[1].system, /- start_heavy_job/);
  await s.say('شنو الفرق بين الضمان والصيانة');
  assert.doesNotMatch(s.calls[2].system, /- start_heavy_job/);
  assert.equal(TOOLS.start_heavy_job.always, true);
  assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM exec_jobs').first()).n, 0);
});

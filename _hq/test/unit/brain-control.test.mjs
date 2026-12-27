import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { getSetting, setSetting } from '../../src/lib/settings.js';
import { createTask } from '../../src/lib/tasks.js';

const noModel = { anthropic: { complete: async () => { throw new Error('a control command must not call a model'); } } };
async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  let conversationId;
  const say = async (text, user = u.owner, extra = {}) => {
    const r = await handleMessage(env, user, { conversationId: user === u.owner ? conversationId : undefined, text, ...extra }, { registry: noModel });
    if (user === u.owner && !extra.externalId) conversationId = r.conversationId;
    return r;
  };
  const n = async (table) => (await db.prepare(`SELECT COUNT(*) n FROM ${table}`).first()).n;
  const project = async (name) => (await db.prepare("SELECT * FROM entities WHERE kind = 'project' AND name = ?").bind(name).first());
  return { db, u, env, say, n, project };
}

test('T15: registering a project stores it as register-only and starts nothing else', async () => {
  const { db, say, n, project } = await setup();
  const r = await say('سجل مشروع مستشفى الأمل فقط، لا تسوي أي شغل عليه حالياً.');
  const p = await project('مستشفى الأمل');
  assert.ok(p, r.reply);
  assert.equal(await getSetting(db, 'work.default_level', { projectId: p.id }), 'register_only');
  assert.equal(await getSetting(db, 'feature.auto_followups', { projectId: p.id }), false);
  assert.equal(await getSetting(db, 'feature.auto_followups'), true);
  assert.equal(await n('tasks'), 0); assert.equal(await n('costs'), 0); assert.equal(await n('reminders'), 0);
  assert.match(r.reply, /مستشفى الأمل/);
  await say('سجل مشروع مستشفى الامل');
  assert.equal(await n('entities'), 1, 'the same name spelled without hamza is the same project');
});

test('"register this project" without a name asks for it, then uses the answer', async () => {
  const { say, project } = await setup();
  const q = await say('سجل هذا المشروع فقط.');
  assert.equal(q.pending[0].kind, 'question');
  await say('مجمع النخيل');
  assert.ok(await project('مجمع النخيل'));
});

test('T29: commands about "this project" apply to the project being discussed only', async () => {
  const { db, say, project } = await setup();
  await say('سجل مشروع مجمع النخيل');
  const id = (await project('مجمع النخيل')).id;
  await say('خلي هذا المشروع اقتصادي بالاستهلاك.');
  assert.equal(await getSetting(db, 'quality.mode', { projectId: id }), 'economy');
  await say('لا تبحث بالإنترنت، استخدم ملفاتنا فقط.');
  assert.equal(await getSetting(db, 'feature.internet_research'), false);
  await say('وقف متابعة هذا المشروع');
  assert.equal(await getSetting(db, 'feature.auto_followups', { projectId: id }), false);
  await say('رجع متابعة مشروع مجمع النخيل');
  assert.equal(await getSetting(db, 'feature.auto_followups', { projectId: id }), true);
  assert.equal(await getSetting(db, 'quality.mode'), 'balanced');
});

test('T29: system-wide switches, roles and quality', async () => {
  const { db, say } = await setup();
  const cases = [
    ['وقف كل الأعمال الثقيلة.', 'feature.heavy_tasks', false], ['رجع شغل الأعمال الثقيلة', 'feature.heavy_tasks', true],
    ['وقف الشغل بالخلفية', 'work.background_paused', true],
    ['كمل الشغل بالخلفية', 'work.background_paused', false], ['وقف الإشعارات', 'feature.notifications', false],
    ['خلي الجودة أعلى شي', 'quality.mode', 'maximum'], ['خليك اقتصادي', 'quality.mode', 'economy'],
    ['no internet, our files only', 'feature.internet_research', false],
  ];
  for (const [text, key, value] of cases) { const r = await say(text); assert.equal(await getSetting(db, key), value, text + ' -> ' + r.reply); }
});

test('T18/T29: digital employees are switched by their everyday or registry name, system-wide or for one project', async () => {
  const { db, say, project } = await setup();
  const status = async (n) => (await db.prepare('SELECT status FROM roles_registry WHERE name = ?').bind(n).first()).status;
  for (const [text, name, on] of [['لا تشغل التسويق حالياً.', 'marketing_agent', false], ['شغل التسويق', 'marketing_agent', true], ['وقف موظف العروض', 'quotation_specialist', false],
    ['شغل موظف العروض.', 'quotation_specialist', true], ['وقف المصمم', 'graphic_designer', false], ['turn off marketing', 'marketing_agent', false]]) {
    const r = await say(text); assert.equal((await status(name)) !== 'disabled', on, text + ' -> ' + r.reply);
  }
  await say('سجل مشروع مجمع النخيل');
  await say('لا تشغل موظف العروض على هذا المشروع');
  assert.equal(await status('quotation_specialist') !== 'disabled', true);
  assert.equal(await getSetting(db, 'feature.quotation_specialist', { projectId: (await project('مجمع النخيل')).id }), false);
});

test('"use your best on this subject" lasts for the conversation, not the system', async () => {
  const { db, say } = await setup();
  const r = await say('استخدم أفضل إمكانياتك بهذا الموضوع.');
  assert.equal(await getSetting(db, 'quality.mode', { taskId: r.conversationId }), 'maximum');
  assert.equal(await getSetting(db, 'quality.mode'), 'balanced');
});

test('T17: spend and current work are answered from the database', async () => {
  const { db, u, env, say } = await setup();
  await db.prepare("INSERT INTO costs (id, at, kind, usd) VALUES ('c1', ?, 'model', 1.25), ('c2', '2020-01-01T00:00:00Z', 'model', 9)").bind(new Date().toISOString()).run();
  assert.match((await say('شكد صرفنا على الذكاء الاصطناعي هذا الشهر؟')).reply, /1\.25/);
  await createTask(db, u.owner, { title: 'تدقيق جدول الكميات', assigneeId: 'usr_staff' });
  const t = await say('شنو المهام اللي دا تشتغل عليها حالياً؟');
  assert.match(t.reply, /تدقيق جدول الكميات/); assert.match(t.reply, /Mahmoud/);
  assert.equal(t.sources[0].kind, 'task');
  await db.prepare("DELETE FROM permissions WHERE role = 'staff' AND action = 'costs.read'").run();
  const staff = await say('شكد صرفنا هذا الشهر؟', u.staff);
  assert.doesNotMatch(staff.reply, /1\.25/); assert.equal(staff.cost.usd, null);
  const group = await handleMessage(env, u.owner, { channel: 'telegram_group', externalId: 'g1', text: 'شكد صرفنا هذا الشهر؟' }, { registry: noModel });
  assert.doesNotMatch(group.reply, /1\.25/, 'spend is not shown in the shared group');
});

test('changing the default model lists the choices, then applies the one picked', async () => {
  const { db, say } = await setup();
  const r = await say('غير الموديل الافتراضي.');
  assert.ok(r.pending[0].options.includes('claude-haiku-5-5'));
  await say('claude-haiku-5-5');
  assert.equal(await getSetting(db, 'model.default'), 'claude-haiku-5-5');
  assert.equal(await getSetting(db, 'model.auto'), false);
  await say('رجع اختيار الموديل تلقائي');
  assert.equal(await getSetting(db, 'model.auto'), true);
});

test('a budget change waits for a yes from the same person', async () => {
  const { db, say } = await setup();
  const r = await say('خلي الميزانية الشهرية ٧٥ دولار');
  assert.equal(r.pending[0].kind, 'confirmation');
  assert.equal(await getSetting(db, 'budget.monthly_usd'), 50);
  await say('نعم');
  assert.equal(await getSetting(db, 'budget.monthly_usd'), 75);
  await say('خلي الميزانية الشهرية 90 دولار'); await say('لا');
  assert.equal(await getSetting(db, 'budget.monthly_usd'), 75);
});

test('staff cannot change settings; security and reviews are not switches for anyone', async () => {
  const { db, u, say } = await setup();
  const r = await say('وقف كل الأعمال الثقيلة', u.staff);
  assert.equal(await getSetting(db, 'feature.heavy_tasks'), true); assert.match(r.reply, /صلاحية/);
  const s = await say('عطل المراجعات الإلزامية');
  assert.match(s.reply, /ما ينطف/);
});

test('a question that only mentions a command is not executed', async () => {
  const { db, u, env } = await setup();
  await handleMessage(env, u.owner, { text: 'ليش وقفت الأعمال الثقيلة؟' }, { registry: { anthropic: { complete: async () => ({ text: '{"reply":"ما أعرف","basis":"unknown"}', inputTokens: 1, outputTokens: 1 }) } } });
  assert.equal(await getSetting(db, 'feature.heavy_tasks'), true);
});

test('T3/T17: "record a decision" is saved with its source and needs no model', async () => {
  const { db, say } = await setup();
  const r = await say('سجل قرار: نستخدم تيليگرام كجسر نقل فقط، بدون ذكاء بالبوت');
  const m = await db.prepare('SELECT * FROM memory_records').first();
  assert.equal(m.type, 'decision'); assert.equal(m.status, 'approved'); assert.equal(m.source_ref, r.messageId);
  assert.equal(m.body, 'نستخدم تيليگرام كجسر نقل فقط، بدون ذكاء بالبوت');
});

test('everyday sentences that look like commands are left to the conversation', async () => {
  const { db, u, env } = await setup();
  const heard = [];
  const registry = { anthropic: { complete: async (q) => { heard.push(q.messages.at(-1).content); return { text: '{"reply":"تمام","basis":"chat"}', inputTokens: 1, outputTokens: 1 }; } } };
  const list = ['غير موديل المبردة', 'الغي العقود', 'وقف العروض', 'شغل المبردة الرئيسية', 'لا تسوي أي شي غير الجدول', 'شنو مهام محمود؟'];
  for (const text of list) await handleMessage(env, u.owner, { text }, { registry });
  assert.equal(heard.length, list.length);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM events WHERE type IN ('setting.changed','role.disabled')").first()).n, 1, 'only the budget set by the test itself');
});

test('a request joined to the project name is not part of the name', async () => {
  const { env, u, project } = await setup();
  const r = await handleMessage(env, u.owner, { text: 'سجل مشروع برج النور وانطيني ملخص' }, { registry: { anthropic: { complete: async () => ({ text: '{"reply":"ما عندي تفاصيل بعد","basis":"unknown"}', inputTokens: 1, outputTokens: 1 }) } } });
  assert.ok(await project('برج النور')); assert.match(r.reply, /ما عندي تفاصيل/);
});

test('one instruction said in two ways is confirmed once', async () => {
  const { say } = await setup();
  assert.equal((await say('لا تبحث بالإنترنت، استخدم ملفاتنا فقط')).reply.split('\n')[0].length, (await say('لا تبحث بالإنترنت')).reply.length);
  assert.equal((await say('لا تبحث بالإنترنت، استخدم ملفاتنا فقط')).reply, (await say('لا تبحث بالإنترنت')).reply);
});

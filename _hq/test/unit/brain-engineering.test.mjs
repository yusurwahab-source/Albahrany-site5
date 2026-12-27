// T-027: engineering roles, similar projects, preliminary equipment lists. Projects, files and figures are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { docx, fakeR2 } from './documents.fixtures.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { unsupportedNumbers } from '../../src/lib/brain/text.js';
import { equipmentList } from '../../src/lib/brain/engineering.js';
import { roleFor } from '../../src/lib/brain/control.js';
import { registerProject } from '../../src/lib/brain/store.js';
import { ingestFile } from '../../src/lib/documents/index.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled, listRoles } from '../../src/lib/roles.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); let s = steps[calls.length - 1]; if (typeof s === 'function') s = s(req); if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
const last = (q) => q.messages.at(-1).content;
async function setup() {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db, HQ_FILES: fakeR2() };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const ids = {};
  const add = async (project, name, lines, visibility = 'shared') => { const p = await registerProject(db, u.owner, project); ids[name] = (await ingestFile(env, u.owner, { bytes: docx(lines), fileName: name + '.docx', projectHint: project, visibility })).versionId; return p; };
  await add('فندق الزيتون', 'olive-boq', ['Bill of quantities', 'VRF outdoor unit 20 HP quantity 6', 'Cassette indoor unit quantity 48', 'Hotel building five floors']);
  await add('عيادة الورد', 'rose-spec', ['Technical specification', 'VRF system for a clinic', 'Fresh air unit 100% outside air']);
  await add('مخزن السدرة', 'store-report', ['Report', 'Fire pump 500 GPM', 'Sprinkler heads']);
  let conversationId;
  const say = async (text, deps, extra = {}) => { const r = await handleMessage(env, u.owner, { conversationId, text, ...extra }, deps); conversationId = r.conversationId; return r; };
  return { db, u, env, ids, add, say };
}
const similar = (...keywords) => ({ tool: 'similar_projects', args: { keywords } });

test('engineering requests go to the engineer of that discipline, other requests do not', () => {
  const cases = { 'شنو المعدات اللي يحتاجها نظام VRF لفندق': 'hvac_engineer', 'احسب حمل التكييف لقاعة': 'hvac_engineer', 'أريد قائمة معدات إطفاء حريق لمخزن': 'fire_engineer', 'دورلي مشاريع مشابهة بيها مصاعد أسرة': 'elevator_engineer',
    'اختار نظام إدارة المباني BMS لبرج': 'bms_engineer', 'جهز جدول كميات للمشروع': 'quantity_surveyor', 'راجع هذا التصميم فنياً': 'engineering_reviewer',
    'جهز عرض سعر لنظام VRF': 'quotation_specialist', 'شنو أخبار التكييف': null, 'صار حريق بالمخزن': null, 'ذكرني أتصل بشركة المصاعد باجر': 'executive_assistant' };
  for (const [text, role] of Object.entries(cases)) assert.equal(roleFor(text), role, text);
});

test('similar projects are found in the files, best match first, with what was not found', async () => {
  const { ids, say } = await setup();
  const m = scripted(similar('VRF outdoor', 'cassette', 'hotel'), (q) => {
    const r = JSON.parse(last(q).split('\n').slice(1).join('\n'));
    assert.deepEqual(r.projects.map((p) => p.project), ['فندق الزيتون']);
    assert.deepEqual(r.projects[0].matched, ['VRF outdoor', 'cassette', 'hotel']); assert.equal(r.projects[0].passages[0].id, ids['olive-boq']); assert.equal(r.projects[0].passages[0].kind, 'boq');
    return similar('VRF', 'fresh air', 'chiller');
  }, (q) => {
    const r = JSON.parse(last(q).split('\n').slice(1).join('\n'));
    assert.deepEqual(r.projects.map((p) => p.project), ['عيادة الورد', 'فندق الزيتون']); assert.deepEqual(r.projects[0].missing, ['chiller']); assert.deepEqual(r.found_nowhere, ['chiller']);
    return { reply: 'أقرب مشروع فندق الزيتون، بيه 6 وحدات خارجية.', basis: 'company', sources: [ids['olive-boq']] };
  });
  const r = await say('دورلي مشاريع مشابهة لفندق بنظام VRF', m);
  assert.match(r.reply, /فندق الزيتون/); assert.match(r.reply, /مسودة هندسية/);
});

test('the project being described is left out, and the group sees shared files only', async () => {
  const { env, u, add } = await setup();
  await add('برج السر', 'secret', ['VRF outdoor unit cassette hotel'], 'restricted');
  const names = async (extra, args = {}) => { let got; await handleMessage(env, u.owner, { text: 'دورلي مشاريع مشابهة بنظام VRF', ...extra }, scripted({ tool: 'similar_projects', args: { keywords: ['VRF'], ...args } }, (q) => { got = last(q); return { reply: 'شنو المساحة؟', basis: 'chat' }; })); return got; };
  assert.match(await names({}), /برج السر/);
  assert.doesNotMatch(await names({ channel: 'telegram_group', externalId: '-9' }), /برج السر/);
  assert.doesNotMatch(await names({}, { except: 'فندق الزيتون' }), /فندق الزيتون/);
});

test('a preliminary equipment list is written by code: each line has its source or is called an assumption', async () => {
  const { ids, say } = await setup();
  const src = ids['olive-boq'];
  const lines = [{ item: 'وحدة خارجية VRF', spec: '20 HP', quantity: 6, unit: 'عدد', source: src }, { item: 'وحدات داخلية كاسيت', quantity: 40, unit: 'عدد', source: src }];
  const m = scripted(similar('VRF outdoor', 'cassette'), { tool: 'equipment_list', args: { title: 'فندق جديد', lines } },
    (q) => { assert.match(last(q), /ERROR[^]*40/); return { tool: 'equipment_list', args: { title: 'فندق جديد', lines: [lines[0], { ...lines[1], quantity: 48 }, { item: 'لوحة سيطرة مركزية' }] } }; },
    (q) => { assert.match(last(q), /ERROR[^]*لوحة سيطرة/); return { tool: 'equipment_list', args: { title: 'فندق جديد', lines: [lines[0], { item: 'لوحة سيطرة مركزية', assumption: 'تعتمد على عدد الطوابق' }], to_confirm: ['مساحة كل طابق'] } }; },
    { reply: 'هاي قائمة أولية حسب أقرب مشروع.', basis: 'company', sources: [src] });
  const r = await say('جهز قائمة معدات أولية لنظام VRF لفندق جديد', m);
  assert.match(r.reply, /1\. وحدة خارجية VRF، 20 HP، 6 عدد \[olive-boq\.docx، مشروع فندق الزيتون\]/);
  assert.match(r.reply, /2\. لوحة سيطرة مركزية، الكمية غير معروفة \[فرضية: تعتمد على عدد الطوابق\]/);
  assert.match(r.reply, /لازم يتأكد:\n- مساحة كل طابق/); assert.match(r.reply, /مسودة هندسية/);
  assert.deepEqual(r.sources.map((s) => s.id), [src]);
});

test('a list takes quantities the user gave, and refuses prices and figures nobody gave', async () => {
  const { ids, say } = await setup(); const src = ids['rose-spec'];
  const list = (line) => ({ tool: 'equipment_list', args: { title: 'عيادة', lines: [line] } });
  const m = scripted(similar('VRF'), list({ item: 'وحدة هواء نقي', spec: 'السعر 900 دولار', source: src }), (q) => { assert.match(last(q), /ERROR[^]*price/); return list({ item: 'وحدة هواء نقي', quantity: 7, assumption: 'تقدير' }); },
    (q) => { assert.match(last(q), /ERROR[^]*7/); return list({ item: 'وحدة داخلية', quantity: 12, unit: 'عدد', source: src }); }, { reply: 'هاي القائمة.', basis: 'action' });
  const r = await say('جهز قائمة معدات تكييف لعيادة بيها 12 غرفة', m);
  assert.match(r.reply, /1\. وحدة داخلية، 12 عدد \[الكمية من كلامك، rose-spec\.docx/);
});

test('"the information only" gets no list and no draft note; an engineer who is off does nothing', async () => {
  const { db, u, ids, say } = await setup();
  const m = scripted((q) => { assert.doesNotMatch(q.system, /- equipment_list /); assert.match(q.system, /- similar_projects /); return { tool: 'search_documents', args: { query: 'fire pump' } }; }, { reply: 'المضخة 500 GPM.', basis: 'company', sources: [ids['store-report']] });
  assert.doesNotMatch((await say('انطيني المعلومات فقط عن معدات الحريق بالمخزن', m)).reply, /مسودة هندسية/);
  await setRoleEnabled(db, u.owner, 'fire_engineer', false);
  const off = scripted(); assert.match((await say('جهز قائمة معدات حريق لمخزن', off)).reply, /مهندس الحريق متوقف/); assert.equal(off.calls.length, 0);
});

test('every engineer has a working guide, and it is given to the model', async () => {
  const { db, u, say } = await setup();
  for (const r of (await listRoles(db, u.owner)).filter((x) => x.department === 'engineering')) { assert.ok(r.definition.guide, r.name); assert.ok(r.definition.tools.includes('similar_projects'), r.name); }
  const m = scripted({ reply: 'شنو مساحة القاعة؟', basis: 'chat' });
  const r = await say('احسب حمل التكييف لقاعة', m); assert.match(m.calls[0].system, /How to work: [^\n]*fresh air/); assert.doesNotMatch(r.reply, /مسودة هندسية/);
});

test('a finished list is still shown when the model fails after it', async () => {
  const { ids, say } = await setup();
  const m = scripted(similar('VRF'), { tool: 'equipment_list', args: { lines: [{ item: 'وحدة VRF', source: ids['rose-spec'] }] } });
  const r = await say('جهز قائمة معدات تكييف لعيادة', m);
  assert.match(r.reply, /1\. وحدة VRF، الكمية غير معروفة \[rose-spec/); assert.match(r.reply, /مسودة هندسية/);
});

test('the clock supports the date and the hour, never a quantity or an amount', () => {
  const now = '2026-12-27T06:47', none = new Set();
  assert.deepEqual(unsupportedNumbers('اليوم 27-12-2026 والساعة 06:47', none, { now }), []);
  assert.deepEqual(unsupportedNumbers('السعر 47 دولار', none, { now }), ['47']); assert.deepEqual(unsupportedNumbers('السعر 27 دولار', none, { now, moneyOnly: true }), ['27']);
  const ctx = { now, asked: '', evidence: new Map(), figures: () => none };
  for (const quantity of [6, 47, 27]) assert.throws(() => equipmentList(ctx, { title: 'x', lines: [{ item: 'وحدة', quantity, assumption: 'تقدير' }] }), /nor given by the user/);
});

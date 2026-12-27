// When the brain may ask, and where counts come from. Names and figures are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { registerProject } from '../../src/lib/brain/store.js';
import { asksOpenQuestions } from '../../src/lib/brain/control.js';
import { conflictIn, related } from '../../src/lib/brain/gaps.js';
import { saveMemory } from '../../src/lib/memory.js';
import { setSetting } from '../../src/lib/settings.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); const s = steps[calls.length - 1]; if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  return { db, u, env };
}
const doc = (id, fileName, text, more = {}) => ({ kind: 'document', id, documentId: 'd' + id, title: fileName, fileName, docKind: 'draft_contract', projectName: 'مجمع النخيل', text, ...more });

test('a revised contract and the one before it do not raise a conflict; two unmarked files do', () => {
  const a = 'مدة ضمان المنظومة الخارجية 12 شهر', b = 'مدة ضمان المنظومة الخارجية 24 شهر';
  for (const name of ['VRF_Contract_Revised.pdf', 'VRF Contract R2.pdf', 'عقد التكييف المعدل.pdf']) assert.equal(conflictIn([doc('1', 'VRF_Contract.pdf', a), doc('2', name, b)]), null, name);
  assert.equal(conflictIn([doc('1', 'VRF_Contract.pdf', a), doc('2', 'VRF_Contract_Revised.pdf', b, { projectName: null })]), null);
  assert.ok(conflictIn([doc('1', 'VRF_Contract.pdf', a), doc('2', 'Contract VRF site.pdf', b)]));
  assert.ok(conflictIn([doc('1', 'a.pdf', a), doc('2', 'Revised.pdf', b, { projectName: 'برج الواحة' })]));
});

test('a contradiction between records the answer does not use is not asked about', async () => {
  const { db, u, env } = await setup();
  const w = await saveMemory(db, u.owner, { type: 'fact', title: 'ضمان الضواغط', body: 'مدة ضمان الضواغط 12 شهر', approve: true });
  await saveMemory(db, u.owner, { type: 'note', title: 'ضمان الضواغط القديم', body: 'مدة ضمان الضواغط 24 شهر', approve: true });
  const site = await saveMemory(db, u.owner, { type: 'fact', title: 'موقع المخزن', body: 'المخزن قرب الضواغط بالزعفرانية', approve: true });
  const ask = (id, reply) => handleMessage(env, u.owner, { text: 'وين المخزن وشنو ضمان الضواغط عدنا' }, scripted({ tool: 'search_memory', args: { query: 'الضواغط' } }, { reply, basis: 'company', sources: [id] }));
  assert.deepEqual((await ask(site.id, 'المخزن بالزعفرانية.')).pending, []);
  assert.equal((await ask(w.id, 'الضمان 12 شهر.')).pending.length, 1);
});

test('what is open is told when she asks, also a question left unanswered before', async () => {
  for (const t of ['شنو الأسئلة المفتوحة؟', 'عندك أسئلة؟', 'شنو تحتاج تعرف مني', 'open questions']) assert.ok(asksOpenQuestions(t), t);
  for (const t of ['شنو أسئلة الزبون عن العرض', 'جهز أسئلة للمورد', 'شنو تحتاج هاي المنظومة']) assert.ok(!asksOpenQuestions(t), t);
  const { db, u, env } = await setup();
  assert.match((await handleMessage(env, u.owner, { text: 'عندك أسئلة؟' })).reply, /ما عندي أسئلة/);
  await db.prepare("INSERT INTO knowledge_gaps (id, question, options, status, asked_at, created_at) VALUES ('g1', 'ياهو مورد الدكت؟', '[\"س\",\"ص\"]', 'asked', '2020-01-01', '2020-01-01'), ('g2', 'شنو عنوان المخزن؟', '[]', 'open', NULL, '2020-01-02')").run();
  const r = await handleMessage(env, u.owner, { text: 'شنو الأسئلة المفتوحة؟' });
  assert.match(r.reply, /مورد الدكت/); assert.match(r.reply, /عنوان المخزن/); assert.equal(r.pending.length, 1);
  assert.match((await handleMessage(env, u.partner, { text: 'شنو الأسئلة المفتوحة؟' })).reply, /ما عندي أسئلة/);
});

test('one shared word does not make a question related', () => {
  assert.ok(!related('شنو آخر عرض لمشروع النخيل', 'شنو العملة الافتراضية لمشروع الواحة؟'));
  assert.ok(related('شنو العملة الافتراضية', 'شنو العملة الافتراضية للعروض؟'));
});

test('a number of projects that does not come from the list is sent back and corrected', async () => {
  const { db, u, env } = await setup();
  const ids = []; for (const n of ['مجمع النخيل', 'برج الواحة', 'معمل الشمس', 'دار الندى', 'سوق الريف']) ids.push((await registerProject(db, u.owner, n)).id);
  const mem = await saveMemory(db, u.owner, { type: 'note', title: 'مشاريع', body: 'مجمع النخيل و برج الواحة من مشاريع الشركة 2', approve: true });
  for (const wrong of ['عدنا 2 مشاريع.', 'عدنا أربعة مشاريع مسجلة.']) {
    const m = scripted({ tool: 'search_memory', args: { query: 'مشاريع الشركة' } }, { reply: wrong, basis: 'company', sources: [mem.id] }, { tool: 'list_projects', args: {} }, { reply: 'عدنا 5 مشاريع.', basis: 'company', sources: ids });
    const r = await handleMessage(env, u.owner, { text: 'احسبلي مشاريع الشركة ويا بعض وكلي النتيجة' }, m);
    assert.match(m.calls[2].messages.at(-1).content, /list_projects/); assert.match(r.reply, /5 مشاريع/);
  }
  const fine = scripted({ reply: 'بتاريخ 2026-03-12 مشروع النخيل كان قيد الدراسة.', basis: 'chat' });
  await handleMessage(env, u.owner, { text: 'بتاريخ 2026-03-12 شنو صار بالنخيل' }, fine); assert.equal(fine.calls.length, 1);
});

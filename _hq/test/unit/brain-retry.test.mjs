// "Try again" after a failure, reading a file that was sent, and the language of the reply. Everything here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { docx, fakeR2 } from './documents.fixtures.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { asksRetry } from '../../src/lib/brain/control.js';
import { setSetting } from '../../src/lib/settings.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => {
    calls.push(req);
    let s = steps[calls.length - 1];
    if (typeof s === 'function') s = s(req);
    if (!s) throw new Error('script ended');
    return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 };
  };
  return { registry: { anthropic: { complete }, workers_ai: { complete } }, calls };
}
const last = (q) => q.messages[q.messages.length - 1].content;
async function setup({ budget = 0 } = {}) {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db, HQ_FILES: fakeR2() };
  const fund = () => setSetting(db, u.owner, 'budget.monthly_usd', 50);
  if (budget) await fund();
  const at = { channel: 'telegram_private', externalId: '77' };
  const say = (text, deps = scripted(), extra = {}) => handleMessage(env, u.owner, { ...at, text, ...extra }, deps);
  const file = async (name, lines) => { await env.HQ_FILES.put('inbox/usr_owner/' + name, docx(lines)); return { attachments: [{ r2Key: 'inbox/usr_owner/' + name, name, mime: 'x' }] }; };
  return { db, u, env, say, fund, file };
}
const hello = { reply: 'أهلاً', basis: 'chat' };

test('"try again" is recognised in both languages, with typing mistakes, and only when nothing else is asked', () => {
  for (const t of ['TRY AGIAN', 'try again', 'Retry!', 'please try it again', 'again', 'حاول مرة ثانية', 'جرب هسه', 'عيدها', 'أعد المحاولة', 'مرة ثانية']) assert.equal(asksRetry(t), true, t);
  for (const t of ['حاول تلكي مورد ثاني', 'عيد صياغة الرسالة', 'try the other supplier again', 'جرب', 'شنو صار مرة ثانية بالمشروع']) assert.equal(asksRetry(t), t === 'جرب', t);
});

test('a request that failed for lack of budget runs again with its file, past a voice note and a budget change', async () => {
  const { say, fund, file } = await setup();
  const first = await say('حلل هذا الملف', scripted(), await file('memo.docx', ['Site memo', 'The pump room floor is wet']));
  assert.match(first.reply, /الميزانية|ميزانية/);
  await say('', scripted(), { attachments: [{ r2Key: 'inbox/usr_owner/v', name: 'v.ogg', mime: 'audio/ogg', kind: 'voice' }] });
  await fund();
  let id;
  const m = scripted((q) => { const t = last(q); assert.match(t, /حلل هذا الملف/); id = t.match(/(\S+) memo\.docx/)[1]; return { tool: 'read_document', args: { id } }; },
    (q) => { assert.match(last(q), /pump room floor is wet/); return { reply: 'المذكرة تكول أرضية غرفة المضخات رطبة.', basis: 'company', sources: [id] }; });
  const r = await say('TRY AGIAN', m);
  assert.match(r.reply, /«حلل هذا الملف»/); assert.match(r.reply, /رطبة/); assert.equal(r.sources[0].id, id);
  // done now: the same words later are an ordinary message, not the old request
  const later = scripted(hello);
  assert.doesNotMatch((await say('try again', later)).reply, /حلل/); assert.match(last(later.calls[0]), /try again/);
});

test('a retry after a provider error, or one that fails again, keeps the request', async () => {
  const { say } = await setup({ budget: 1 });
  await say('شنو يعني VRF؟', scripted());
  assert.match((await say('حاول مرة ثانية', scripted())).reply, /ما استجابت/);
  const m = scripted({ reply: 'تبريد متغير الجريان.', basis: 'general' });
  assert.match((await say('جرب هسه', m)).reply, /متغير الجريان/); assert.match(last(m.calls[0]), /VRF/);
});

test('a retry says what was already done, so it is not done twice', async () => {
  const { db, say } = await setup({ budget: 1 });
  await say('خلي محمود يتصل بالمورد ولخص الوضع', scripted({ tool: 'create_task', args: { title: 'الاتصال بالمورد', assignee: 'Mahmoud' } }));
  const m = scripted((q) => { assert.match(last(q), /ALREADY DONE.*الاتصال بالمورد/s); return { reply: 'الوضع تمام.', basis: 'chat' }; });
  await say('حاول مرة ثانية', m);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM tasks').first()).n, 1);
});

test('in the group a person repeats only their own failed request', async () => {
  const { env, u } = await setup({ budget: 1 });
  const g = { channel: 'telegram_group', externalId: '-5' };
  await handleMessage(env, u.owner, { ...g, text: 'شنو يعني VRF؟' }, scripted());
  const m = scripted(hello);
  await handleMessage(env, u.staff, { ...g, text: 'try again' }, m);
  assert.doesNotMatch(last(m.calls[0]), /TRYING AGAIN/);
});

test('a file sent before the question can be read by the model, and nobody reads a file that is not theirs', async () => {
  const { env, u, say, file } = await setup({ budget: 1 });
  await say('', scripted(), await file('note.docx', ['Handover note', 'Valve V7 is closed']));
  let id;
  const m = scripted((q) => { id = last(q).match(/(\S+) note\.docx/)[1]; return { tool: 'read_document', args: { id } }; }, (q) => { assert.match(last(q), /Valve V7/); return { reply: 'الصمام V7 مغلق.', basis: 'company', sources: [id] }; });
  await say('شنو بيه؟', m);
  assert.equal(m.calls.length, 2);
  const other = scripted({ tool: 'read_document', args: { id } }, (q) => { assert.match(last(q), /ERROR/); assert.doesNotMatch(last(q), /Valve/); return hello; });
  await handleMessage(env, u.partner, { text: 'شنو بالملف؟' }, other);
  assert.equal(other.calls.length, 2);
});

test('a long file is read part by part', async () => {
  const { say, file } = await setup({ budget: 1 });
  const lines = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${'word '.repeat(12)}`);
  await say('', scripted(), await file('long.docx', lines));
  let id, seen = '';
  const m = scripted((q) => { id = last(q).match(/(\S+) long\.docx/)[1]; return { tool: 'read_document', args: { id } }; },
    ...Array.from({ length: 11 }, () => (q) => { const d = JSON.parse(last(q).slice(last(q).indexOf('{'), last(q).lastIndexOf('}') + 1)); seen += JSON.stringify(d.parts); return d.next_from ? { tool: 'read_document', args: { id, from: d.next_from } } : hello; }));
  await say('لخصلي الملف كله', m);
  assert.match(seen, /Paragraph 0 /); assert.match(seen, /Paragraph 399 /);
});

test('a short foreign word does not change the language: an English reply is sent back once', async () => {
  const { say } = await setup({ budget: 1 });
  const m = scripted((q) => { assert.match(q.system, /reply in Iraqi Arabic/); return { reply: 'Yes to what exactly? Please tell me.', basis: 'chat' }; }, (q) => { assert.match(last(q), /Iraqi Arabic/); return { reply: 'نعم على شنو؟', basis: 'chat' }; });
  assert.equal((await say('YES', m)).reply, 'نعم على شنو؟');
});

test('a person who clearly writes English, or asks for it, gets English', async () => {
  const { say } = await setup({ budget: 1 });
  const en = { reply: 'We have no open tasks right now.', basis: 'chat' };
  assert.match((await say('Can you tell me what is happening today?', scripted(en))).reply, /no open tasks/);
  assert.match((await say('ok thanks', scripted(en))).reply, /no open tasks/);          // still the English conversation
  assert.match((await say('شنو الوضع اليوم؟', scripted({ reply: 'تمام', basis: 'chat' }))).reply, /تمام/);
  assert.match((await say('English please', scripted(en))).reply, /no open tasks/);
});

test('the fixed part of the instructions is the same for every message, so a provider can cache it', async () => {
  const { say } = await setup({ budget: 1 });
  const calls = [];
  for (const t of ['شلونك اليوم', 'YES', 'المعلومات فقط: شنو عدنا؟', 'Can you tell me what is happening today?']) { const m = scripted(hello, hello); await say(t, m); calls.push(m.calls[0]); }
  const fixed = calls.map((c) => c.system.split('\n\nTHIS REQUEST\n')[0]);
  assert.equal(fixed[1], fixed[0]); assert.equal(fixed[3], fixed[0]);
  assert.doesNotMatch(fixed[0], /Now in Baghdad|Speaking now/); assert.ok(fixed[0].length > 3000);
});

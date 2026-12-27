// Answer quality: reading, claim checking and what is recorded of an attempt. Every name, price and file is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { docx, fakeR2, pdf } from './documents.fixtures.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { figureBook, whole } from '../../src/lib/brain/loop.js';
import { checkClaims, withoutClaims, citedItems } from '../../src/lib/brain/claims.js';
import { norm, numbers } from '../../src/lib/brain/text.js';
import { findProject, hintedProject, roleFor } from '../../src/lib/brain/control.js';
import { schemaOf } from '../../src/lib/brain/protocol.js';
import { agreed, UNCLEAR } from '../../src/lib/brain/vision.js';
import { convert } from '../../src/lib/brain/units.js';
import { setSetting } from '../../src/lib/settings.js';

const step = (s) => (typeof s.raw === 'string' ? { text: s.raw, stopReason: s.stop } : { text: JSON.stringify(s) });
function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); let s = steps[calls.length - 1]; if (typeof s === 'function') s = s(req); if (!s) throw new Error('script ended'); return { inputTokens: 1, outputTokens: 1, ...step(s) }; };
  return { registry: { anthropic: { complete }, workers_ai: { complete } }, calls };
}
const last = (q) => { const c = q.messages.at(-1).content; return typeof c === 'string' ? c : JSON.stringify(c); };
async function setup() {
  const db = makeDb(), u = await seedUsers(db), r2 = fakeR2(), env = { HQ_DB: db, HQ_FILES: r2, RELEASE: { id: 'rel-1' } };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  let conversationId;
  const send = async (text, files = [], deps = scripted(), extra = {}) => {
    const attachments = [];
    for (const [name, bytes] of files) { const r2Key = `inbox/usr_owner/${attachments.length}-${name}`; await r2.put(r2Key, bytes); attachments.push({ r2Key, name, mime: 'application/octet-stream' }); }
    const r = await handleMessage(env, u.owner, { conversationId, text, attachments, ...extra }, deps); conversationId = r.conversationId; return r;
  };
  const rows = async () => (await db.prepare('SELECT * FROM brain_attempts ORDER BY rowid').all()).results;
  return { db, u, env, send, rows, fresh: () => { conversationId = undefined; } };
}
const idIn = (q) => last(q).match(/ver_\w+/)[0];
const readIt = (q) => ({ tool: 'read_document', args: { id: idIn(q) } });

// --- claims, on their own -------------------------------------------------------------------------
function book(docs, { user = '' } = {}) {
  const ctx = { ...figureBook(), evidence: new Map(), now: '2030-01-01T10:00' };
  ctx.support(user);
  for (const [id, d] of Object.entries(docs)) { ctx.evidence.set(id, { kind: 'document', id, title: d.fileName, visibility: 'shared', ...d }); ctx.source(d.text); }
  return ctx;
}
const OURS = { docKind: 'our_quotation', fileName: 'ours.pdf', text: 'السعر الكلي 12,500 دولار\nعدد المضخات 3\nالقدرة 7500 واط' };
const THEIRS = { docKind: 'supplier_offer', fileName: 'supplier.pdf', text: 'السعر الكلي 10,000 دولار\nالتسليم 6 أسابيع' };
const codes = (ctx, reply, basis = 'company') => checkClaims(ctx, reply, basis).map((b) => b.code);

test('a figure counts only with its own currency, unit, party, version and field', () => {
  const c = book({ a: OURS, b: THEIRS });
  assert.deepEqual(codes(c, 'سعر عرضنا 12,500 دولار.'), []);
  assert.deepEqual(codes(c, 'سعر عرضنا 12,500 يورو.'), ['FACT_CONFLICT'], 'currency swapped');
  assert.deepEqual(codes(c, 'سعر عرضنا 10,000 دولار.'), ['FACT_CONFLICT'], 'the supplier\'s figure as ours');
  assert.deepEqual(codes(c, 'سعر المورد 10,000 دولار.'), []);
  assert.deepEqual(codes(c, 'القدرة 7500 كيلوواط.'), ['FACT_CONFLICT'], 'unit swapped');
  assert.deepEqual(codes(c, 'القدرة 7.5 كيلوواط.'), [], 'an exact conversion');
  assert.deepEqual(codes(c, 'القدرة 7.6 كيلوواط.'), ['UNSUPPORTED_NUMBER'], 'no tolerance');
  assert.deepEqual(codes(book({ a: { ...OURS, old: true } }), 'آخر سعر 12,500 دولار.'), ['FACT_CONFLICT'], 'an old version as the latest');
});

test('the page and clause a figure is taken from are places, not values of the field', () => {
  const text = 'بند ٢ القدرة الاسمية ٧٬٥٠٠ واط', c = book({ a: { docKind: 'unknown', fileName: 'memo.pdf', text, passages: [{ page: 1, text }] } });
  assert.deepEqual(codes(c, 'القدرة: 7,500 واط (صفحة 1، بند 2).'), []);
  assert.deepEqual(codes(c, 'القدرة: 7,500 واط (صفحة 4).'), ['UNSUPPORTED_NUMBER'], 'a page that was not read');
  assert.deepEqual(codes(c, 'القدرة: 7,500 واط (بند 9).'), ['UNSUPPORTED_NUMBER']);
});

test('the same number in both offers is still told apart by currency', () => {
  const c = book({ a: { ...OURS, text: 'السعر 9,000 دولار' }, b: { ...THEIRS, text: 'السعر 9,000 يورو' } });
  assert.deepEqual(codes(c, 'سعر عرضنا 9,000 دولار، وسعر المورد 9,000 يورو.'), []);
  assert.deepEqual(codes(c, 'سعر عرضنا 9,000 يورو.'), ['FACT_CONFLICT']);
});

test('small quantities are claims; list markers and counts of the answer\'s own parts are not', () => {
  const c = book({ a: OURS });
  assert.deepEqual(codes(c, '1. عدد المضخات 3\n2. النصب مستثنى'), []);
  assert.deepEqual(codes(c, 'أكو 4 ملاحظات على الملف.'), []);
  assert.deepEqual(codes(c, 'عدد المضخات 7.'), ['UNSUPPORTED_NUMBER']);
});

test('what the person said is a hypothesis, not evidence', () => {
  const c = book({ a: OURS }, { user: 'أتوقع العدد 47 والسعر 13,000 دولار' });
  assert.deepEqual(codes(c, 'العدد 47.'), ['UNSUPPORTED_NUMBER']);
  assert.deepEqual(codes(c, 'السعر 13,000 دولار.'), ['UNSUPPORTED_NUMBER']);
  assert.deepEqual(codes(c, 'ذكرت 47، والمكتوب بالملف 3.'), []);
});

test('the wrong claim and what follows from it go, the right part stays, and what is missing is named', () => {
  const c = book({ a: OURS }), reply = 'عدد المضخات 3 حسب المذكرة. السعر الكلي 99,000 دولار. لذلك العرض غالي.\nالقدرة 7500 واط لكل مضخة.';
  const bad = checkClaims(c, reply, 'company'), kept = withoutClaims(reply, bad);
  assert.equal(bad.length, 2);
  assert.match(kept, /عدد المضخات 3/); assert.match(kept, /7500 واط/); assert.match(kept, /شلت من الجواب.*السعر/);
  assert.doesNotMatch(kept, /99,000|غالي/);
});

test('an answer without source ids is attributed only when there is one thing it can be from', () => {
  assert.deepEqual(citedItems(book({ a: OURS }), { reply: 'العدد 3', basis: 'company', sources: [] }).map((i) => i.id), ['a']);
  assert.deepEqual(citedItems(book({ a: OURS, b: THEIRS }), { reply: 'السعر 12,500 دولار', basis: 'company', sources: [] }).map((i) => i.id), ['a']);
  assert.deepEqual(citedItems(book({ a: OURS, b: THEIRS }), { reply: 'كلشي تمام', basis: 'company', sources: [] }), []);
  const unread = book({ p: { fileName: 'photo.jpg', text: '' } }); unread.unread.set('p', 'x');
  assert.deepEqual(citedItems(unread, { reply: 'مبنى', basis: 'company', sources: ['p'] }), [], 'a picture nobody read proves nothing');
});

test('conversions are exact and never cross measures', () => {
  assert.equal(convert(7500, 'W', 'kW').result, 7.5); assert.equal(convert(10, 'L/s', 'm3/h').result, 36);
  assert.throws(() => convert(5, 'kW', 'kg')); assert.throws(() => convert(5, 'USD', 'EUR'));
});

// --- the loop --------------------------------------------------------------------------------------
test('only the wrong part is asked for again; when it comes back wrong it is dropped and the rest is shown', async () => {
  const s = await setup();
  const wrong = { reply: 'عدد المضخات 3 حسب المذكرة المرفقة. الضمان 24 شهر.', basis: 'company', sources: [] };
  const m = scripted(readIt, wrong, (q) => { assert.match(last(q), /الضمان 24 شهر/); assert.doesNotMatch(last(q), /- "عدد المضخات/); return wrong; });
  const r = await s.send('راجع الملف وانطيني ملخص', [['memo.docx', docx(['عدد المضخات 3', 'النصب مستثنى'])]], m);
  assert.match(r.reply, /عدد المضخات 3/); assert.doesNotMatch(r.reply, /24/); assert.match(r.reply, /شلت من الجواب/);
  assert.doesNotMatch(r.reply, /ما عندي معلومة موثقة/);
});

test('a repaired answer never repeats a change that was made', async () => {
  const s = await setup();
  const task = { tool: 'create_task', args: { title: 'مراجعة العرض' } };
  const m = scripted(task, { reply: 'تسجلت المهمة بكلفة 555 دولار.', basis: 'action' }, task, { reply: 'تسجلت المهمة.', basis: 'action' });
  await s.send('سجل مهمة مراجعة العرض', [], m);
  assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM tasks').first()).n, 1);
  assert.match(last(m.calls[3]), /ALREADY DONE/);
});

test('a cut-off answer and a malformed one are different failures, and neither claims that nothing is known', async () => {
  for (const [raw, stop, code] of [['{"reply": "طويل', 'max_tokens', 'OUTPUT_TRUNCATED'], ['كلام بدون صيغة', 'end_turn', 'JSON_INVALID']]) {
    const s = await setup();
    const r = await s.send('راجع الملف', [['memo.docx', docx(['عدد المضخات 3'])]], scripted(readIt, { raw, stop }, { raw, stop }));
    assert.doesNotMatch(r.reply, /ما عندي معلومة موثقة/); assert.match(r.reply, /جرب مرة ثانية/);
    assert.equal((await s.rows()).filter((x) => x.code === code && x.step === 'model').length, 2, code);
  }
});

test('"؟" after a failed answer runs the same request on the same version, without a second copy', async () => {
  const s = await setup(), bad = { raw: 'x', stop: 'end_turn' };
  await s.send('راجع الملف المرفق وأعطني ملخصاً', [['memo.docx', docx(['عدد المضخات 3'])]], scripted(readIt, bad, bad));
  const r = await s.send('؟', [], scripted(readIt, { reply: 'عدد المضخات 3.', basis: 'company', sources: [] }));
  assert.match(r.reply, /عدد المضخات 3/);
  assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM document_versions').first()).n, 1);
});

test('"؟" after an answer goes on with the same employee and is not made lighter', async () => {
  const s = await setup();
  await s.send('راجع المذكرة هندسياً', [['memo.docx', docx(['عدد المضخات 3'])]], scripted(readIt, { reply: 'عدد المضخات 3.', basis: 'company', sources: [] }), { role: 'engineering_reviewer' });
  const r = await s.send('؟', [], scripted({ reply: 'شنو تريد أوضح؟', basis: 'chat' }));
  assert.equal(r.role.name, 'engineering_reviewer');
  assert.equal((await s.rows()).filter((x) => x.step === 'model').at(-1).rule, 'follow_up');
});

test('a tool result is always whole JSON, and says what it left out', () => {
  const data = { id: 'ver_1', next_from: 9, parts: Array.from({ length: 60 }, (_, i) => ({ chunk: 'c' + i, page: i, text: 'نص '.repeat(200) })) };
  const v = JSON.parse(whole(data, 14000));
  assert.equal(v.incomplete, true); assert.equal(v.parts.length + v.left_out, 60); assert.equal(v.next_from, 9); assert.equal(v.parts[0].chunk, 'c0');
  const one = JSON.parse(whole({ text: 'سطر\n'.repeat(9000) }, 5000)); assert.equal(one.incomplete, true); assert.ok(one.text.length > 500);
});

test('a condition at the end of a long file is reached through the parts', async () => {
  const s = await setup();
  const lines = [...Array.from({ length: 700 }, (_, i) => `شرط عام رقم ${i + 1} يخص التنفيذ والتسليم والفحص`), 'التسليم الجزئي مسموح'];
  let seen = 0;
  const follow = (q) => { const next = last(q).match(/"next_from":(\d+)/); seen++; return next ? { tool: 'read_document', args: { id: idIn(q), from: Number(next[1]) } } : (assert.match(last(q), /التسليم الجزئي مسموح/), { reply: 'آخر شرط: التسليم الجزئي مسموح.', basis: 'company', sources: [] }); };
  const r = await s.send('شنو آخر شرط بالنهاية؟', [['terms.docx', docx(lines)]], scripted(readIt, ...Array(11).fill(follow)));
  assert.match(r.reply, /التسليم الجزئي/); assert.ok(seen >= 2);
});

// --- files ------------------------------------------------------------------------------------------
test('what the person sent is not listed as something produced, and nothing is listed twice', async () => {
  const s = await setup();
  const r = await s.send('لخص الملف', [['memo.docx', docx(['عدد المضخات 3'])]], scripted(readIt, (q) => ({ reply: 'عدد المضخات 3.', basis: 'company', sources: [idIn(q)], files: [idIn(q), idIn(q)] })));
  assert.deepEqual(r.files, []); assert.equal(r.stored.length, 1);
});

test('two different files with one name stay two', async () => {
  const s = await setup();
  const a = await s.send('', [['offer.docx', docx(['المضخات 3'])]]), b = await s.send('', [['offer.docx', docx(['المراوح 8'])]]);
  const ids = [a.stored[0].versionId, b.stored[0].versionId];
  assert.notEqual(ids[0], ids[1]);
  const r = await s.send('دزلي الملفين', [], scripted({ tool: 'read_document', args: { id: ids[0] } }, { tool: 'read_document', args: { id: ids[1] } }, { reply: 'هاي الملفين.', basis: 'company', sources: ids, files: ids }));
  assert.deepEqual(r.files.map((f) => f.versionId).sort(), [...ids].sort());
});

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const seen = (text, clear = 95) => ({ pages: [{ page: 0, kind: 'text', text, clear }] });
test('storing a picture costs nothing and does not claim it was read', async () => {
  const s = await setup(), m = scripted();
  const r = await s.send('', [['site.png', PNG]], m);
  assert.equal(m.calls.length, 0); assert.match(r.reply, /بعده ما انقرا/); assert.equal(r.cost.usd, 0);
});

test('asked what a picture says, it is read by two readings, kept with its confidence, and marked', async () => {
  const s = await setup();
  const m = scripted(readIt, seen('عدد المضخات 3\nالقدرة 7500 واط'), seen('عدد المضخات 3\nالقدرة 7500 واط'), (q) => { assert.match(last(q), /7500/); return { reply: 'العدد 3 والقدرة 7500 واط.', basis: 'company', sources: [] }; });
  const r = await s.send('شنو مكتوب بهاي الصورة؟', [['memo.png', PNG]], m);
  assert.match(r.reply, /7500/); assert.match(r.reply, /مقروء من صورة/);
  assert.equal(m.calls[1].messages[0].content[1].type, 'image');
  assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM document_ocr').first()).n, 1);
  assert.ok((await s.rows()).some((x) => x.step === 'read' && x.read_state === 'vision'));
  const again = scripted(readIt, { reply: 'العدد 3.', basis: 'company', sources: [] });
  await s.send('شكد عدد المضخات بالصورة؟', [], again);
  assert.equal(again.calls.length, 2, 'the second question does not pay for the reading again');
});

test('a figure the two readings disagree on is painted out, never chosen', () => {
  const r = agreed({ text: 'السعة 120 لتر\nالعدد 3', clear: 90 }, { text: 'السعة 170 لتر\nالعدد 3', clear: 90 });
  assert.equal(r.text, `السعة ${UNCLEAR} لتر\nالعدد 3`); assert.ok(r.confidence < 90);
});

test('a picture that cannot be read gives one reason the person can act on, and no source', async () => {
  const s = await setup();
  await setSetting(s.db, s.u.owner, 'feature.ocr', false);
  const r = await s.send('شنو مكتوب بالصورة؟', [['memo.png', PNG]], scripted(readIt, { reply: 'ما أكدر أجاوب عن محتواها.', basis: 'unknown' }));
  assert.equal(r.reply.match(/شغل قراءة الصور/g).length, 1); assert.deepEqual(r.sources, []);
  assert.ok((await s.rows()).some((x) => x.code === 'TOOL_UNAVAILABLE'));
});

test('a mixed PDF: the text page is used, and the scanned page is named as unread when it cannot be opened', async () => {
  const s = await setup();
  const r = await s.send('لخصلي الصفحتين', [['two.pdf', pdf([['Pumps: 3 units, duty and standby arrangement'], []])]], scripted(readIt, (q) => { assert.match(last(q), /incomplete_text/); return { reply: 'الصفحة الأولى: عدد المضخات 3.', basis: 'company', sources: [] }; }));
  assert.match(r.reply, /عدد المضخات 3/); assert.match(r.reply, /two\.pdf: /);
});

// --- choosing, recording, the provider's own tool calling --------------------------------------------
test('the word "summary" does not make a review light; a plain quick question stays light', async () => {
  const s = await setup();
  await s.send('راجع الملف المرفق وأعطني ملخصاً سريع', [['memo.docx', docx(['عدد المضخات 3'])]], scripted(readIt, { reply: 'عدد المضخات 3.', basis: 'company', sources: [] }));
  const row = (await s.rows()).find((x) => x.step === 'model');
  assert.equal(row.level, 'standard'); assert.equal(row.rule, 'file_text'); assert.match(row.model, /sonnet/);
});

test('the record of an attempt holds codes and counts, never what was said or read', async () => {
  const s = await setup();
  await s.send('راجع ملف مشروع السدرة', [['secret-name.docx', docx(['سعر المضخة 4,321 دولار'])]], scripted(readIt, { reply: 'السعر 9,876 دولار.', basis: 'company', sources: [] }, { reply: 'سعر المضخة 4,321 دولار.', basis: 'company', sources: [] }));
  const rows = await s.rows(), all = JSON.stringify(rows);
  assert.ok(rows.every((x) => x.release === 'rel-1' && x.request_id.startsWith('msg_')));
  assert.deepEqual(rows.filter((x) => x.step === 'model').map((x) => x.code), [null, 'UNSUPPORTED_NUMBER', null]);
  assert.equal(rows.at(-1).step, 'deliver');
  assert.doesNotMatch(all, /السدرة|secret-name|4321|4,321|9876|9,876|المضخة/);
});

test('no budget is recorded as such', async () => {
  const s = await setup();
  await setSetting(s.db, s.u.owner, 'budget.monthly_usd', 0);
  await s.send('شنو أفضل نظام تبريد للمستشفيات', [], scripted());
  assert.ok((await s.rows()).some((x) => x.code === 'BUDGET_BLOCKED'));
});

test('the short notation of arguments becomes a schema', () => {
  assert.deepEqual(schemaOf('{"kind": "a"|"b", "project"?: string, "lines": [{"n"?: number}]}'), { type: 'object', additionalProperties: false, required: ['kind', 'lines'],
    properties: { kind: { type: 'string', enum: ['a', 'b'] }, project: { type: 'string' }, lines: { type: 'array', items: { type: 'object', additionalProperties: false, required: [], properties: { n: { type: 'number' } } } } } });
});

test('native tool calling: same checks, thinking blocks returned untouched, every call gets its result; off again changes nothing', async () => {
  const s = await setup();
  await setSetting(s.db, s.u.owner, 'feature.native_tools', true);
  const calls = [], think = { type: 'thinking', thinking: '', signature: 'sig' };
  const use = (id, name, input) => ({ content: [think, { type: 'tool_use', id, name, input }], toolCalls: [{ id, name, args: input }], stopReason: 'tool_use', text: '', inputTokens: 1, outputTokens: 1 });
  const complete = async (q) => {
    calls.push(q);
    if (calls.length === 1) return use('t1', 'read_document', { id: q.messages.at(-1).content.match(/ver_\w+/)[0] });
    if (calls.length === 2) return use('t2', 'answer', { reply: 'العدد 8.', basis: 'company', sources: [], files: [] });
    return use('t3', 'answer', { reply: 'عدد المضخات 3.', basis: 'company', sources: [], files: [] });
  };
  const r = await s.send('لخص الملف', [['memo.docx', docx(['عدد المضخات 3'])]], { registry: { anthropic: { complete } } });
  assert.match(r.reply, /عدد المضخات 3/);
  const m = calls[2].messages;
  assert.deepEqual(m.filter((x) => x.role === 'assistant').map((x) => x.content[0]), [think, think]);
  assert.ok(m.at(-1).content[0].is_error && m.at(-1).content[0].tool_use_id === 't2');
  assert.ok(calls[0].tools.some((t) => t.name === 'answer'));
});

test('a file the person sent earlier is not handed back as a result, unless they ask for the file', async () => {
  const s = await setup(), answer = (q) => { const id = JSON.stringify(q.messages).match(/ver_\w+/)[0]; return { reply: 'عدد المضخات 3.', basis: 'company', sources: [id], files: [id] }; };
  const first = await s.send('شكد عدد المضخات؟', [['memo.docx', docx(['عدد المضخات 3'])]], scripted(readIt, answer));
  assert.deepEqual([first.files.length, first.stored.length], [0, 1]);
  const again = (q) => ({ tool: 'read_document', args: { id: JSON.stringify(q.messages).match(/ver_\w+/)[0] } });
  assert.equal((await s.send('؟', [], scripted(again, answer))).files.length, 0);
  assert.equal((await s.send('دزلي الملف الي بيه عدد المضخات', [], scripted(again, answer))).files.length, 1);
});

test('a figure joined to an Arabic particle is read whole', () => {
  const read = (t) => numbers(t).map((n) => n.value);
  for (const p of ['بـ', 'ب', 'لـ', 'ل', 'و', 'وب', 'كـ']) assert.deepEqual(read(`أعلى ${p}2,500 دولار`), ['2500'], p);
  assert.deepEqual(read('بنود 3,4 و5'), ['3', '4', '5']);
  assert.deepEqual(read('AHU2 و doc_77'), [], 'digits inside ids are still not numbers');
  const f = { ...figureBook(), evidence: new Map(), now: '2026-01-02T10:00' };
  f.source('عرضنا 12,500 دولار. عرض المورد 10,000 دولار.');
  assert.deepEqual(checkClaims(f, 'عرضنا أعلى بـ9,999 دولار.', 'company').map((b) => b.value), ['9999'], 'and a wrong one is still caught');
});

test('a price written the European way is one amount', () => {
  const read = (t) => numbers(t).map((n) => n.value);
  assert.deepEqual(read('TOTAL | 254.310,50'), ['254310.5']);
  assert.deepEqual(read('18,470.00 and 1.500 mm'), ['18470', '1.5'], 'the other notation is unchanged');
  const f = { ...figureBook(), evidence: new Map(), now: '2026-01-02T10:00' };
  const text = 'UNIT CURRENCY | EURO\nTOTAL | 254.310,00';
  f.source(text);
  f.evidence.set('e', { kind: 'document', id: 'e', fileName: 'e.pdf', docKind: 'supplier_offer', visibility: 'shared', text });
  assert.deepEqual(checkClaims(f, 'عرض المورد 254,310 يورو.', 'company'), []);
  assert.deepEqual(checkClaims(f, 'عرض المورد 254.31 يورو.', 'company').map((b) => b.value), ['254.31'], 'never a thousandth of it');
  assert.equal(checkClaims(f, 'عرض المورد 254,310 دولار.', 'company').length, 1, 'nor in another currency');
});

test('a quantity written 7,00 is seven, and thousands stay thousands', () => {
  assert.deepEqual(numbers('عدد 7,00 وعدد 12,00 طقم').map((n) => n.value), ['7', '12']);
  assert.deepEqual(numbers('7,000 و 12,001 و 5,00,1').map((n) => n.value).slice(0, 2), ['7000', '12001']);
});

test('a search worded in English by the model still finds the Arabic file the person described', async () => {
  const s = await setup();
  await s.send('احفظ', [['spec-ar.docx', docx(['وحدات مناولة الهواء عدد 4'])], ['spec-en.docx', docx(['AHU air handling unit, 2 units'])]], scripted({ reply: 'تم', basis: 'chat' }));
  let found = null;
  await s.send('دورلي على وحدات مناولة الهواء', [], scripted({ tool: 'search_documents', args: { query: 'AHU air handling unit' } }, (q) => { found = JSON.stringify(q.messages.at(-1)); return { reply: 'لقيت ملفين.', basis: 'chat' }; }));
  assert.match(found, /عدد 4/); assert.match(found, /2 units/);
});

test('the thinking level is the model\'s own unless it is set', async () => {
  const s = await setup(), seen = [];
  const keep = (q) => { seen.push(q.effort ?? null); return { reply: 'أهلاً', basis: 'chat' }; };
  await s.send('شنو رأيك بترتيب العمل؟', [], scripted(keep));
  await setSetting(s.db, s.u.owner, 'model.effort', 'high'); await s.send('شنو رأيك بترتيب العمل اليوم؟', [], scripted(keep));
  await setSetting(s.db, s.u.owner, 'model.effort', 'enormous'); await s.send('شنو رأيك بترتيب العمل باچر؟', [], scripted(keep));
  assert.deepEqual(seen, [null, 'high', null]);
});

test('a project is known by what people call it, never by a word two projects share', () => {
  const projects = ['غرف تبريد النهر (River cold rooms)', 'مدينة السدير، مبنى المبيعات (Sadeer city)', 'مدرسة الضفاف', 'مكتبة الضفاف'].map((name, i) => ({ id: `p${i}`, name }));
  const id = (t) => (findProject(norm(t), projects).project || hintedProject(norm(t), projects))?.id ?? null;
  assert.equal(id('قارن العروض لغرف تبريد النهر'), 'p0');
  assert.equal(id('آخر سعر لمشروع النهر'), 'p0');
  assert.equal(id('شنو وضع مبنى المبيعات؟'), 'p1');
  assert.equal(id('قارن العرضين لمشروع الضفاف'), null, 'two projects have the word');
  assert.equal(id('تقرير للمبيعات'), null, 'a kind of place is not a name');
});

test('a weekday is looked up in the list of coming days, and may be said when speaking of a task but not as a fact of a file', async () => {
  const s = await setup(); let system = '';
  await s.send('سجل مهمة متابعة المورد يوم الثلاثاء 11 الصبح', [], scripted((q) => { system = JSON.stringify(q.system); return { reply: 'تمام', basis: 'chat' }; }));
  assert.match(system, /الثلاثاء Tuesday \d{4}-\d\d-\d\d/);
  assert.equal(roleFor('سجل مهمة متابعة رد المورد على مواصفات برج التبريد'), 'executive_assistant');
  assert.equal(roleFor('راجع مواصفات برج التبريد'), 'hvac_engineer');
  const f = { ...figureBook(), evidence: new Map(), now: '2026-01-02T10:00' };
  assert.deepEqual(checkClaims(f, 'الموعد الثلاثاء 2026-01-06 الساعة 10:00.', 'chat'), []);
  assert.deepEqual(checkClaims(f, 'الموعد الثلاثاء 6 يناير.', 'action'), []);
  assert.equal(checkClaims(f, 'تاريخ العرض 2026-01-06.', 'company').length, 1);
  assert.equal(checkClaims(f, 'الموعد 2026-03-19.', 'chat').length, 1);
});

test('a supplier called by name, and the older of two versions, are not mistaken for ours and for the latest', () => {
  const f = { ...figureBook(), evidence: new Map(), now: '2026-01-02T10:00' };
  const add = (id, docKind, text, extra = {}) => { f.source(text); f.evidence.set(id, { kind: 'document', id, fileName: `${id}.pdf`, docKind, visibility: 'shared', text, ...extra }); };
  add('ours', 'our_quotation', 'المبلغ الكلي 9,500 يورو'); add('KAR-LE', 'supplier_offer', 'KAR-LE المبلغ الكلي 9,100 يورو'); add('ours-old', 'our_quotation', 'المبلغ الكلي 8,700 يورو', { old: true });
  const codes = (t) => checkClaims(f, t, 'company').map((b) => b.code);
  assert.deepEqual(codes('عرضنا 9,500 يورو وعرض KAR-LE 9,100 يورو.'), []);
  assert.deepEqual(codes('عرضنا 9,100 يورو وعرض KAR-LE 9,500 يورو.'), ['FACT_CONFLICT'], 'swapped');
  assert.deepEqual(codes('عرضنا أعلى من عرض KAR-LE 9,500 يورو.'), ['FACT_CONFLICT'], 'ours given to the supplier');
  assert.deepEqual(codes('النسخة الأحدث 9,500 يورو والسابقة 8,700 يورو.'), []);
  assert.deepEqual(codes('بالنسخة الأحدث ارتفع السعر من 8,700 يورو إلى 9,500 يورو.'), []);
  assert.deepEqual(codes('آخر سعر قدمناه 8,700 يورو.'), ['FACT_CONFLICT'], 'an old price is not the latest');
});

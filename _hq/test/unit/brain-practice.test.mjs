// The owner's working rules (D-048, T-040) as conversations. Every name, figure and address is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { docx, fakeR2 } from './documents.fixtures.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { requestLimits, registerBody, parseLatest } from '../../src/lib/brain/control.js';
import { setSetting } from '../../src/lib/settings.js';
import { searchDocuments, recordState } from '../../src/lib/documents/index.js';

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
async function setup({ budget = 50 } = {}) {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db, HQ_FILES: fakeR2() };
  if (budget) await setSetting(db, u.owner, 'budget.monthly_usd', budget);
  const count = async (t) => (await db.prepare(`SELECT COUNT(*) n FROM ${t}`).first()).n;
  let conversationId;
  const say = async (text, deps = scripted(), extra = {}) => { const r = await handleMessage(env, u.owner, { conversationId, text, ...extra }, deps); conversationId = r.conversationId; return r; };
  return { db, u, env, count, say };
}
const never = (name) => async () => { assert.fail(name + ' must not run'); };
/** A library with fixed answers; docs: { id: { kind, fileName, text, page, ... } }. */
const library = (docs, current = async () => null) => ({ currentVersion: current,
  searchDocuments: async () => Object.entries(docs).map(([id, d]) => ({ documentId: 'd_' + id, versionId: id, title: d.fileName, visibility: 'shared', page: 1, ...d })) });
const search = { tool: 'search_documents', args: { query: 'سعر العرض' } };

test('"register only" stores the words and starts nothing: no model, search, job or message', async () => {
  const { db, say, count } = await setup();
  const deps = { ...scripted(), jobs: { startJob: never('a job'), listJobs: never('jobs') }, documents: { searchDocuments: never('a search'), currentVersion: never('a search') }, tools: { web_search: { needs: 'internet', description: 'x', run: never('web') } } };
  const cases = [['سجل فقط: المورد وعد يرد يوم الخميس', 'المورد وعد يرد يوم الخميس'], ['سجل رقم الصندوق 4410 فقط', 'رقم الصندوق 4410'], ['سجل فقط ولا تتواصل ويا أحد', null], ['سجل زيارة الموقع باجر فقط، لا تبحث ولا تراسل أحد', 'زيارة الموقع باجر']];
  for (const [text, body] of cases) {
    const before = await count('memory_records');
    const r = await say(text, deps);
    assert.equal(await count('memory_records') - before, body ? 1 : 0, text);
    if (body) assert.equal((await db.prepare('SELECT body FROM memory_records ORDER BY rowid DESC LIMIT 1').first()).body, body);
    else assert.match(r.reply, /شنو أسجل/);
  }
  assert.equal(deps.calls.length, 0);
  for (const t of ['tasks', 'reminders', 'exec_jobs', 'costs']) assert.equal(await count(t), 0, t);
});

test('"register only" with a file files it and stops, even when the caption speaks of a quotation', async () => {
  const { env, say, count } = await setup();
  const m = scripted();
  await env.HQ_FILES.put('inbox/usr_owner/a', docx(['Quotation', 'Total 500 USD']));
  const r = await say('سجل عرض السعر هذا فقط', m, { attachments: [{ r2Key: 'inbox/usr_owner/a', name: 'q.docx', mime: 'x' }] });
  assert.match(r.reply, /حفظت الملف/); assert.equal(m.calls.length, 0); assert.equal(await count('documents'), 1); assert.equal(await count('tasks'), 0);
});

test('limits are read from an instruction, not from any "only" in a sentence', () => {
  const on = (t) => Object.entries(requestLimits(t)).filter(([, v]) => v).map(([k]) => k);
  assert.deepEqual(on('سجل مهمة لمحمود بس ذكره باجر الصبح'), []);
  assert.deepEqual(on('شنو معلومات المشروع'), []);
  assert.deepEqual(on('انطيني المعلومات فقط'), ['infoOnly']);
  assert.deepEqual(on('أريد شرح مبدئي عن النظام'), ['preliminary']);
  assert.deepEqual(on('اكتب ايميل للمورد'), ['mail']);
  assert.deepEqual(on('دزلي آخر عرض'), []);
  assert.equal(registerBody('سجل فقط'), '');
});

test('"the information only" offers reading tools and nothing that designs, prices, writes or searches outside', async () => {
  const { say, count } = await setup();
  const tools = { web_search: { needs: 'internet', description: 'x', run: never('web') } };
  const m = { tools, documents: library({ v1: { kind: 'spec', fileName: 'spec.pdf', text: 'الارتفاع الصافي 3 متر' } }), ...scripted(
    (q) => { for (const t of ['create_task', 'save_memory', 'start_heavy_job', 'calculate', 'web_search']) assert.doesNotMatch(q.system, new RegExp(`- ${t} `)); assert.match(q.system, /- search_documents /); assert.match(q.system, /No design, no pricing/); return { tool: 'create_task', args: { title: 'x' } }; },
    (q) => { assert.match(last(q), /not available/); return search; }, { reply: 'الارتفاع الصافي 3 متر.', basis: 'company', sources: ['v1'] }) };
  await say('ادرس الملف بالكامل وانطيني المعلومات فقط', m);
  assert.equal(m.calls.length, 3); assert.equal(await count('tasks'), 0);
});

test('a preliminary explanation is marked as such by the system, whatever the model writes', async () => {
  const { say } = await setup();
  assert.match((await say('أريد شرح مبدئي عن نظام التبريد', scripted({ reply: 'النظام يعتمد على الماء المبرد.', basis: 'general' }))).reply, /^شرح مبدئي، مو تصميم ولا تسعير معتمد/);
  assert.doesNotMatch((await say('اشرحلي نظام التبريد', scripted({ reply: 'النظام يعتمد على الماء المبرد.', basis: 'general' }))).reply, /شرح مبدئي/);
});

test('"write an e-mail" gives a draft; a sending tool is not even offered, and a missing attachment is pointed out', async () => {
  const { say } = await setup();
  const tools = { send_email: { sends: true, description: 'x', run: never('sending') } };
  const r = await say('اكتب ايميل للمورد نطلب بيه الكتلوك', { tools, ...scripted((q) => { assert.doesNotMatch(q.system, /send_email/); return { tool: 'send_email', args: {} }; },
    { reply: 'تحية طيبة، تجدون في المرفق طلبنا.', basis: 'chat' }) });
  assert.match(r.reply, /مسودة فقط، ما انرسلت/); assert.match(r.reply, /يذكر مرفق وماكو ملف/);
  const other = await say('بلغ المورد بالموعد', { tools, ...scripted({ tool: 'send_email', args: {} }, { reply: 'ينتظر موافقتك.', basis: 'chat' }) });
  assert.equal(other.pending.length, 1, 'any sending tool waits for the person');
});

test('an address nobody gave never appears in a draft', async () => {
  const { say } = await setup();
  const m = scripted({ reply: 'To: made.up@example.com\nتحية', basis: 'chat' }, (q) => { assert.match(last(q), /made\.up@example\.com/); return { reply: 'لمن أوجهه؟', basis: 'chat' }; });
  assert.doesNotMatch((await say('اكتب ايميل للمورد', m)).reply, /made\.up/);
});

test('"the same CC" comes from one named message', async () => {
  const { say } = await setup();
  const m = scripted({ reply: 'وصلت.', basis: 'chat' }, (q) => { assert.match(last(q), /THE SAME CC.*a@example\.com, b@example\.com/); return { reply: 'CC: a@example.com, b@example.com\nتحية', basis: 'chat' }; });
  await say('هاي رسالتنا السابقة\nالموضوع: طلب المضخات\nCC: a@example.com; b@example.com', m);
  const r = await say('اكتب ايميل ثاني للمورد نفس CC', m);
  assert.match(r.reply, /CC مأخوذ من «طلب المضخات»/);
});

test('"the same CC" with no message, or with several, asks and then continues the original request', async () => {
  const a = await setup(), m = scripted((q) => { assert.match(last(q), /اكتب ايميل.*c@example\.com/s); return { reply: 'CC: c@example.com\nتحية', basis: 'chat' }; });
  const q1 = await a.say('اكتب ايميل للمورد نفس CC', m);
  assert.equal(m.calls.length, 0); assert.equal(q1.pending.length, 1);
  assert.match((await a.say('c@example.com', m)).reply, /مسودة فقط/);

  const b = await setup(), n = scripted({ reply: 'تمام', basis: 'chat' }, { reply: 'تمام', basis: 'chat' }, (q) => { assert.match(last(q), /THE SAME CC.*one@example\.com/); return { reply: 'تحية', basis: 'chat' }; });
  await b.say('Subject: pumps\nCC: one@example.com', n); await b.say('Subject: fans\nCC: two@example.com', n);
  const q2 = await b.say('اكتب ايميل نفس CC', n);
  assert.equal(q2.pending[0].options.length, 2); assert.match(q2.reply, /fans.*pumps/s);
  assert.match((await b.say('2', n)).reply, /«pumps»/);
});

const offers = { sup: { kind: 'supplier_offer', fileName: 'supplier.pdf', text: 'المبلغ الكلي 90,000 يورو' }, our: { kind: 'our_quotation', fileName: 'ours.pdf', page: 2, text: 'المبلغ الكلي 95,000 يورو' } };
test('the difference between a supplier offer and ours is never called profit', async () => {
  const { say } = await setup();
  const m = { documents: library(offers), ...scripted(search, { tool: 'calculate', args: { expression: '95000 - 90000' } }, { reply: 'ربحنا 5000 يورو.', basis: 'company', sources: ['sup', 'our'] },
    (q) => { assert.match(last(q), /not profit/); return { reply: 'الفرق 5000 يورو، وهذا مو ربح لأن النقل والنصب والكلف ما تقارنت.', basis: 'company', sources: ['sup', 'our'] }; }) };
  const r = await say('شكد الفرق بين عرض المورد وعرضنا؟', m);
  assert.match(r.reply, /مو ربح/); assert.equal(m.calls.length, 4);
});

test('figures from documents are stated as history, with kind, version, date, currency and page', async () => {
  const { say } = await setup();
  const doc = { v: { kind: 'our_quotation', fileName: 'ours.pdf', page: 2, versionLabel: 'R2', docDate: '2030-01-05', projectName: 'مجمع النخيل', text: 'المبلغ الكلي 95,000 يورو' } };
  const r = await say('شكد كان سعر العرض؟', { documents: library(doc), ...scripted(search, { reply: 'كان 95,000 يورو.', basis: 'company', sources: ['v'] }) });
  assert.match(r.reply, /مو أسعار حالية/); assert.match(r.reply, /عرضنا «ours\.pdf» · مشروع مجمع النخيل · R2 · بتاريخ 2030-01-05 · صفحة 2 · العملة: يورو/);
  const bare = await setup({ budget: 0 });
  assert.match((await bare.say('شكد سعر المبردة بالعرض', { documents: library({ v: { ...doc.v, versionLabel: null, docDate: null } }) })).reply, /مو أسعار حالية.*رقم النسخة غير مكتوب · بدون تاريخ مكتوب/s);
});

test('alternatives are never added up; an annex is added to its original only when asked', async () => {
  const { say } = await setup();
  const alt = { v: { kind: 'our_quotation', fileName: 'two.pdf', text: 'الخيار الأول المبلغ 40,000 دولار والنقل 500 دولار\nالبديل VRF المبلغ 60,000 دولار' } };
  await say('شنو أسعار العرض؟', { documents: library(alt), ...scripted(search, { tool: 'calculate', args: { expression: '40000 + 60000' } }, (q) => { assert.match(last(q), /ERROR .*alternatives/); return { tool: 'calculate', args: { expression: '40000 + 500' } }; },
    (q) => { assert.match(last(q), /40500/); return { reply: 'خياران منفصلان.', basis: 'company', sources: ['v'] }; }) });
  const annex = { o: { kind: 'our_quotation', fileName: 'offer.pdf', text: 'التجهيز 12,000 دولار' }, x: { kind: 'unknown', fileName: 'ملحق التركيب.pdf', text: 'التركيب 3,000 دولار' } };
  const add = { tool: 'calculate', args: { expression: '12000 + 3000' } }, end = { reply: 'تمام', basis: 'chat' };
  await say('شنو سعر العرض والتركيب؟', { documents: library(annex), ...scripted(search, add, (q) => { assert.match(last(q), /ERROR .*annex/); return end; }) });
  await say('اجمع سعر العرض والتركيب', { documents: library(annex), ...scripted(search, add, (q) => { assert.match(last(q), /15000/); return end; }) });
});

const file = (id, state = null) => ({ documentId: 'd' + id, versionId: id, title: id, fileName: id + '.pdf', visibility: 'shared', docDate: '2030-01-0' + id.slice(1), state, stateEvidence: state ? 'أكدها شخص' : null });
test('"the latest offer" answers newest, sent and approved apart, without a model', async () => {
  const { say } = await setup({ budget: 0 });
  await say('سجل مشروع مجمع النخيل');
  // a library that does not know states yet returns the newest file whatever is asked: that proves nothing
  const old = library({}, async () => file('v3'));
  const r = await say('شنو آخر عرض لمشروع مجمع النخيل؟', { documents: old });
  assert.match(r.reply, /أحدث ملف: «v3\.pdf»/); assert.match(r.reply, /آخر نسخة مرسلة: ماكو دليل/); assert.match(r.reply, /آخر نسخة معتمدة: ماكو دليل/);
  const full = library({}, async (db, u, { state }) => (!state ? file('v3') : state === 'sent' ? file('v2', 'sent') : null));
  const sent = await say('آخر عرض مرسل لمشروع مجمع النخيل', { documents: full });
  assert.match(sent.reply, /آخر نسخة مرسلة: «v2\.pdf».*أكدها شخص/); assert.deepEqual(sent.files.map((f) => f.versionId), ['v2']);
  assert.match((await say('آخر عرض معتمد لمشروع مجمع النخيل', { documents: full })).reply, /معتمدة: ماكو دليل.*أحدث ملف: «v3\.pdf».*ما يعني/s);
  assert.match((await handleMessage((await setup({ budget: 0 })).env, { id: 'usr_owner', name: 'Yusur', role: 'owner', active: 1 }, { text: 'شنو آخر عرض؟' }, { documents: full })).reply, /لأي مشروع/);
});

test('"latest" is answered by rule only when nothing else is asked; the model gets the three states too', async () => {
  const projects = [{ id: 'p', name: 'مجمع النخيل' }];
  assert.deepEqual([parseLatest('آخر عرض من المورد لمشروع مجمع النخيل', projects).kind, parseLatest('مسودة آخر عرض لمجمع النخيل', projects).state], ['supplier_offer', 'draft']);
  assert.equal(parseLatest('قارن آخر عرض لمجمع النخيل ويا المنافس', projects), null);
  const { say } = await setup();
  const r = await say('اشرحلي آخر عرض لمجمع النخيل شنو بيه', { documents: library({}, async (d, u, { state }) => (state ? null : file('v3'))), ...scripted({ tool: 'current_document', args: { kind: 'our_quotation' } },
    (q) => { assert.match(last(q), /"last_sent":"not known"/); return { reply: 'هذا أحدث ملف.', basis: 'company', sources: ['v3'] }; }) });
  assert.match(r.reply, /آخر نسخة مرسلة: ماكو دليل/);
});

test('a file from a private chat stays its sender\'s until they share it; a voice note is not filed at all', async () => {
  const { db, u, env, count } = await setup();
  const send = (text, attachments = [], extra = {}) => handleMessage(env, u.owner, { channel: 'telegram_private', externalId: '7', externalMessageId: String(Math.random()), text, attachments, ...extra }, scripted());
  await env.HQ_FILES.put('inbox/usr_owner/v', new TextEncoder().encode('ogg')); await env.HQ_FILES.put('inbox/usr_owner/f', docx(['Invented report about pumps', 'Pump room layout'])); await env.HQ_FILES.put('inbox/usr_owner/g', docx(['Another report']));
  const voice = await send('', [{ r2Key: 'inbox/usr_owner/v', name: 'voice-1.ogg', mime: 'audio/ogg', kind: 'voice' }]);
  assert.match(voice.reply, /الصوتية/); assert.equal(await count('documents'), 0);
  assert.equal(JSON.parse((await db.prepare("SELECT attachments FROM messages WHERE direction = 'in'").first()).attachments)[0].kind, 'voice', 'kept with the message');

  const r = await send('', [{ r2Key: 'inbox/usr_owner/f', name: 'pumps.docx', mime: 'x', kind: 'document' }]);
  assert.match(r.reply, /إلك وحدك/);
  assert.equal((await db.prepare('SELECT visibility FROM documents').first()).visibility, 'private');
  assert.equal((await searchDocuments(db, u.partner, 'pump room')).length, 0);
  await send('هذا للشركة', [{ r2Key: 'inbox/usr_owner/g', name: 'g.docx', mime: 'x', kind: 'document' }]);
  assert.equal((await db.prepare("SELECT visibility FROM documents WHERE title LIKE 'g%'").first()).visibility, 'shared');
});

test('sharing a private file says so only when it really became shared', async () => {
  const { db, u, env } = await setup();
  let level = 'private';
  await env.HQ_FILES.put('inbox/usr_owner/f', new TextEncoder().encode('x'));
  const documents = { ingestFile: async (e, user, f) => ({ versionId: 'none', visibility: f.visibility === 'shared' ? level : f.visibility }) };
  const send = (id, text, attachments = []) => handleMessage(env, u.owner, { channel: 'telegram_private', externalId: '7', externalMessageId: id, text, attachments }, { documents, ...scripted() });
  await send('1', '', [{ r2Key: 'inbox/usr_owner/f', name: 'f.txt', mime: 'x' }]);
  assert.match((await send('2', 'شارك الملف ويا الشركة')).reply, /ما كدرت أشاركه/);
  level = 'shared';
  assert.match((await send('3', 'شارك الملف ويا الشركة')).reply, /صار مشترك/);
});

test('OCR text keeps its warning when a second passage of the file was not scanned, and without a model', async () => {
  const { say } = await setup();
  const rows = [{ documentId: 'd', versionId: 'v', title: 's', fileName: 's.pdf', kind: 'spec', visibility: 'shared', page: 1, text: 'السعة 300 طن', ocrConfidence: 71 }, { documentId: 'd', versionId: 'v', title: 's', fileName: 's.pdf', kind: 'spec', visibility: 'shared', page: 2, text: 'اللون رمادي' }];
  const documents = { searchDocuments: async () => rows };
  assert.match((await say('شنو سعة الجهاز؟', { documents, ...scripted(search, { reply: 'السعة 300 طن.', basis: 'company', sources: ['v'] }) })).reply, /مقروء من صورة/);
  assert.match((await (await setup({ budget: 0 })).say('سعة الجهاز', { documents })).reply, /مقروء من صورة/);
});

test('text of a file that could be read only in part says so to the model and to the person', async () => {
  const { say } = await setup();
  const rows = [{ documentId: 'd', versionId: 'v', title: 's', fileName: 's.pdf', kind: 'spec', visibility: 'shared', page: 1, text: 'السعة 300 طن', partial: true }];
  const documents = { searchDocuments: async () => rows };
  const seen = (q) => { assert.match(JSON.stringify(q.messages), /incomplete_text/); return { reply: 'السعة 300 طن.', basis: 'company', sources: ['v'] }; };
  assert.match((await say('شنو سعة الجهاز؟', { documents, ...scripted(search, seen) })).reply, /ما انقرا كله/);
  assert.match((await (await setup({ budget: 0 })).say('سعة الجهاز', { documents })).reply, /ما انقرا كله/);
  rows[0].partial = false;
  assert.doesNotMatch((await (await setup({ budget: 0 })).say('سعة الجهاز', { documents })).reply, /ما انقرا كله/);
});

test('with the real library: private then shared, and "sent" only after a person recorded it', async () => {
  const { db, u, env } = await setup({ budget: 0 });
  const send = (text, name) => handleMessage(env, u.owner, { channel: 'telegram_private', externalId: '7', externalMessageId: String(Math.random()), text, attachments: name ? [{ r2Key: 'inbox/usr_owner/' + name, name, mime: 'x' }] : [] }, scripted());
  await send('سجل مشروع مجمع النخيل');
  for (const [n, d, t] of [['quotation-nakheel R1.docx', '2030-01-05', 1000], ['quotation-nakheel R2.docx', '2030-02-05', 1200]]) await env.HQ_FILES.put('inbox/usr_owner/' + n, docx(['Al Bahrany Group', 'Quotation', 'Date: ' + d, 'Subject: chillers for the project', `Total ${t} USD`]));
  await send('للشركة', 'quotation-nakheel R1.docx');
  await send('', 'quotation-nakheel R2.docx');
  const find = async () => (await searchDocuments(db, u.partner, 'chillers project')).map((r) => r.fileName);
  assert.deepEqual(await find(), ['quotation-nakheel R1.docx']);
  assert.match((await send('شارك الملف ويا الشركة')).reply, /صار مشترك/);
  assert.deepEqual(await find(), ['quotation-nakheel R2.docx'], 'the newer version is now the current one for everybody');

  const ask = () => handleMessage(env, u.partner, { text: 'شنو آخر عرض لمجمع النخيل؟' }, scripted());
  const before = await ask();
  assert.match(before.reply, /أحدث ملف: «quotation-nakheel R2\.docx»/); assert.match(before.reply, /مرسلة: ماكو دليل/);
  const r1 = (await db.prepare("SELECT id FROM document_versions WHERE file_name LIKE '%R1%'").first()).id;
  await recordState(db, u.owner, r1, { state: 'sent', at: '2030-01-06' });
  const after = await ask();
  assert.match(after.reply, /آخر نسخة مرسلة: «quotation-nakheel R1\.docx»/); assert.match(after.reply, /معتمدة: ماكو دليل/);
});

// --- a person confirms that a version was sent or approved ---
import { parseState } from '../../src/lib/brain/states.js';
async function withOffers() {
  const s = await setup({ budget: 0 });
  await s.say('سجل مشروع مجمع النخيل');
  for (const [n, d, t] of [['quotation-nakheel R1.docx', '2030-01-05', 1000], ['quotation-nakheel R2.docx', '2030-02-05', 1200]]) {
    await s.env.HQ_FILES.put('inbox/usr_owner/' + n, docx(['Al Bahrany Group', 'Quotation', 'Date: ' + d, 'Subject: chillers for the project', `Total ${t} USD`]));
    await s.say('', undefined, { attachments: [{ r2Key: 'inbox/usr_owner/' + n, name: n, mime: 'x' }] });
  }
  s.states = async () => (await s.db.prepare("SELECT v.file_name AS f, s.state, s.at, s.evidence, s.added_by FROM document_states s JOIN document_versions v ON v.id = s.version_id WHERE s.withdrawn_at IS NULL ORDER BY s.rowid").all()).results.map((r) => ({ ...r }));
  return s;
}

test('only a plain statement about a document counts, never a question, a plan or a wish', () => {
  const now = new Date('2030-03-10T12:00:00Z');
  assert.deepEqual(parseState('العرض R2 انرسل للعميل بتاريخ 2030-02-06', now), { state: 'sent', at: '2030-02-06', future: false, withdraw: false });
  assert.equal(parseState('دزينا عرضنا البارحة', now).at, '2030-03-09');
  assert.equal(parseState('العقد انعتمد', now).state, 'approved');
  assert.equal(parseState('العرض R2 ما انرسل', now).withdraw, true);
  for (const t of ['انرسل العرض؟', 'هل انرسل العرض', 'إذا انرسل العرض ذكرني', 'لازم العرض معتمد قبل الإرسال', 'آخر عرض معتمد لمشروع مجمع النخيل', 'دزيت رسالة لمحمود', 'أريد نسخة معتمدة', 'دز العرض للعميل']) assert.equal(parseState(t, now), null, t);
});

test('a named version is recorded after a yes, with the person and their words as the proof', async () => {
  const s = await withOffers();
  const q = await s.say('العرض R1 انرسل للعميل بتاريخ 2026-01-06');
  assert.match(q.reply, /«quotation-nakheel R1\.docx» انرسل بتاريخ 2026-01-06/); assert.deepEqual(await s.states(), []);
  await s.say('نعم');
  const [st] = await s.states();
  assert.deepEqual([st.f, st.state, st.at, st.added_by], ['quotation-nakheel R1.docx', 'sent', '2026-01-06', 'usr_owner']); assert.match(st.evidence, /العرض R1 انرسل للعميل/);
  assert.match((await s.say('شنو آخر عرض؟')).reply, /مرسلة: «quotation-nakheel R1\.docx»/);
  await s.say('العرض R1 ما انرسل'); await s.say('نعم');
  assert.deepEqual(await s.states(), []);
});

test('when the version is not named the person chooses; a no records nothing', async () => {
  const s = await withOffers();
  const q = await s.say('عرضنا انرسل اليوم');
  assert.equal(q.pending[0].options.length, 2); assert.deepEqual(await s.states(), []);
  const i = q.pending[0].options.findIndex((o) => /R2/.test(o));
  await s.say(String(i + 1));
  assert.deepEqual((await s.states()).map((x) => x.f), ['quotation-nakheel R2.docx']);
  await s.say('quotation-nakheel R1.docx انعتمد'); await s.say('لا');
  assert.equal((await s.states()).length, 1);
  assert.equal((await s.say('العرض R7 انرسل')).pending.length, 0, 'a version we do not have is never replaced by another');
});

test('approval is recorded only by a person who may approve; a forwarded message proves nothing', async () => {
  const s = await withOffers();
  const r = await handleMessage(s.env, s.u.partner, { text: 'عرض مشروع مجمع النخيل R2 انعتمد' }, scripted());
  assert.match(r.reply, /صلاحية الموافقة/); assert.equal(r.pending.length, 0);
  await s.say('العرض R2 انعتمد', undefined, { envelope: { trust: 'external' } }); await s.say('نعم');
  assert.deepEqual(await s.states(), []);
});

// Work handed from one employee to another: what is stored, what is shown, what is refused. Every name, price and file is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { docx, fakeR2 } from './documents.fixtures.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { ingestFile, correctDocument } from '../../src/lib/documents/index.js';
import { registerProject } from '../../src/lib/brain/store.js';
import { asksComparison, cellHolds, checkTable } from '../../src/lib/brain/team.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled } from '../../src/lib/roles.js';
import { routes } from '../../src/api/workspace-ui.js';

const OUR = ['عرض سعر من شركتنا', 'المبلغ الكلي 12,500 دولار', 'السعر يشمل التركيب', 'التسليم خلال 6 أسابيع'];
const SUP = ['عرض المورد', 'المبلغ الكلي 10,000 دولار', 'السعر لا يشمل التركيب', 'التسليم خلال 4 أسابيع'];
function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); let s = steps[calls.length - 1]; if (typeof s === 'function') s = s(req); if (!s) throw new Error('script ended'); return { inputTokens: 1, outputTokens: 1, text: JSON.stringify(s) }; };
  return { registry: { anthropic: { complete }, workers_ai: { complete } }, calls };
}
async function setup({ ours = OUR, theirs = SUP } = {}) {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db, HQ_FILES: fakeR2() };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const p = await registerProject(db, u.owner, 'مجمع النخيل'), ids = {};
  for (const [key, kind, lines] of [['our', 'our_quotation', ours], ['sup', 'supplier_offer', theirs]]) {
    if (!lines) continue;
    const r = await ingestFile(env, u.owner, { bytes: docx(lines), fileName: `${key}.docx`, visibility: 'shared' });
    await correctDocument(db, u.owner, r.documentId, { kind, projectId: p.id });
    ids[key] = r.versionId;
  }
  const say = (text, deps = scripted(), extra = {}) => handleMessage(env, u.owner, { text, attachments: [], ...extra }, deps);
  const all = async (sql) => (await db.prepare(sql).all()).results;
  return { db, u, env, p, ids, say, all };
}
const cell = (text, quote = text) => ({ text, quote, page: null });
const table = (s, over = {}) => ({ rows: [
  { label: 'السعر الكلي', field: 'price', cells: { [s.ids.our]: cell('12,500 دولار', 'المبلغ الكلي 12,500 دولار'), [s.ids.sup]: cell('10,000 دولار', 'المبلغ الكلي 10,000 دولار'), ...over.price } },
  { label: 'التركيب', field: 'scope', cells: { [s.ids.our]: cell('مشمول', 'السعر يشمل التركيب'), [s.ids.sup]: cell('غير مشمول', 'السعر لا يشمل التركيب') } },
] });
const ASK = 'قارن عرضنا ويا عرض المورد';

test('a comparison is asked for in words, not by any mention of an offer', () => {
  for (const t of ['قارن عرضنا ويا عرض المورد', 'سويلي مقارنة بالأسعار', 'compare the two offers', 'ملف اكسل بالمقارنة']) assert.equal(asksComparison(t), true, t);
  for (const t of ['لخص عرض المورد', 'شنو آخر سعر قدمناه', 'قارن بين المضختين']) assert.equal(asksComparison(t), false, t);
});

test('three employees make a comparison: found, made with evidence, checked, and every step is stored', async () => {
  const s = await setup(), m = scripted(table(s)), r = await s.say(ASK, m);
  assert.equal(m.calls.length, 1, 'one paid call');
  assert.match(r.reply, /\| السعر الكلي \|/); assert.match(r.reply, /12,500 دولار/); assert.match(r.reply, /10,000 دولار/);
  assert.match(r.reply, /فرق السعر: 2,500 دولار \(عرضنا أعلى\).*مو ربح/); assert.match(r.reply, /النطاق مو نفسه.*التركيب/);
  assert.deepEqual(r.files, []); assert.equal(r.sources.length, 2);
  const rows = await s.all('SELECT * FROM brain_delegations ORDER BY rowid');
  assert.deepEqual(rows.map((d) => [d.role, d.from_role, d.goal, d.status]), [['document_controller', 'executive_orchestrator', 'find_offers', 'done'], ['quotation_specialist', 'executive_orchestrator', 'compare_offers', 'done'], ['quality_assurance', 'quotation_specialist', 'check_comparison', 'done']]);
  assert.deepEqual(JSON.parse(rows[1].sources), [s.ids.our, s.ids.sup]); assert.ok(rows[1].budget_usd > 0); assert.equal(rows[2].parent_id, rows[1].id);
  const outs = await s.all('SELECT * FROM brain_outputs ORDER BY rowid');
  assert.deepEqual(outs.map((o) => o.kind), ['versions', 'comparison', 'check']); assert.ok(rows.every((d) => outs.some((o) => o.id === d.output_id)));
  const events = await s.all("SELECT type, subject_id, data FROM events WHERE type LIKE 'delegation.%' ORDER BY rowid");
  assert.equal(events.length, 9); assert.ok(!events.some((e) => /12,500|عرض|docx/.test(e.data)), 'no company text in events');
});

test('a cell that does not match its offer is asked for once more, alone, and is not shown if it stays wrong', async () => {
  const s = await setup(), wrong = { price: { [s.ids.sup]: cell('10,000 يورو', 'المبلغ الكلي 10,000 دولار') } };
  const m = scripted(table(s, wrong), { rows: [table(s, wrong).rows[0]] }), r = await s.say(ASK, m);
  assert.equal(m.calls.length, 2); assert.match(m.calls[1].messages.at(-1).content, /السعر الكلي/); assert.ok(!m.calls[1].messages.at(-1).content.includes('التركيب'));
  assert.ok(!r.reply.includes('يورو')); assert.match(r.reply, /ما ثبت من النص/); assert.ok(!r.reply.includes('فرق السعر'));
});

test('different currencies give no difference', async () => {
  const s = await setup({ theirs: ['عرض المورد', 'المبلغ الكلي 10,000 يورو', 'السعر لا يشمل التركيب'] });
  const r = await s.say(ASK, scripted(table(s, { price: { [s.ids.sup]: cell('10,000 يورو', 'المبلغ الكلي 10,000 يورو') } })));
  assert.match(r.reply, /العملة مختلفة/); assert.ok(!r.reply.includes('فرق السعر'));
});

test('the quotation of a cell must be in that offer, with the same figure', () => {
  const doc = { text: SUP.join('\n') };
  assert.equal(cellHolds(cell('10,000 دولار', 'المبلغ الكلي 10,000 دولار'), doc), true);
  assert.equal(cellHolds(cell('12,500 دولار', 'المبلغ الكلي 12,500 دولار'), doc), false);
  assert.equal(cellHolds(cell('10,500 دولار', 'المبلغ الكلي 10,000 دولار'), doc), false);
  const docs = [{ id: 'a', docKind: 'our_quotation', text: '' }, { id: 'b', docKind: 'supplier_offer', text: '' }];
  assert.deepEqual(checkTable([], docs).differences, []);
});

test('a table that cannot be made is reported as not made', async () => {
  const s = await setup(), r = await s.say(ASK, scripted({ no: 1 }, { no: 1 }));
  assert.match(r.reply, /ما كملت المقارنة/); assert.ok(!r.reply.includes('|'));
  assert.deepEqual((await s.all('SELECT status, code FROM brain_delegations ORDER BY rowid')).map((d) => [d.status, d.code]), [['done', null], ['failed', 'JSON_INVALID']]);
});

test('with one of the three switched off nothing is paid for and no table is shown', async () => {
  const s = await setup(), m = scripted();
  await setRoleEnabled(s.db, s.u.owner, 'quality_assurance', false);
  const r = await s.say(ASK, m);
  assert.equal(m.calls.length, 0); assert.ok(!r.reply.includes('12,500'));
});

test('without two offers nobody is sent to work', async () => {
  const s = await setup({ theirs: null });
  await s.say(ASK, scripted({ reply: 'أكو عرض واحد بس، ماكو عرض مورد.', basis: 'chat' }, { reply: 'أكو عرض واحد بس، ماكو عرض مورد.', basis: 'chat' }));
  assert.equal((await s.all("SELECT COUNT(*) AS n FROM brain_delegations WHERE goal = 'compare_offers'"))[0].n, 0);
});

test('Excel asked for while no runtime is on: the table is given and no file is claimed', async () => {
  const s = await setup(), r = await s.say('سويلي ملف اكسل بمقارنة عرضنا ويا عرض المورد', scripted(table(s)));
  assert.match(r.reply, /ملف Excel ما سويته/); assert.match(r.reply, /12,500/); assert.deepEqual(r.files, []); assert.deepEqual(r.pending, []);
});

test('the same message delivered twice pays once', async () => {
  const s = await setup(), m = scripted(table(s));
  await s.say(ASK, m, { externalMessageId: 'x1' }); await s.say(ASK, m, { externalMessageId: 'x1' });
  assert.equal(m.calls.length, 1); assert.equal((await s.all('SELECT COUNT(*) AS n FROM brain_delegations'))[0].n, 3);
});

test('the coordinator hands one part to a colleague, who may read only the files named', async () => {
  const s = await setup();
  const m = scripted({ tool: 'list_documents', args: {} }, { tool: 'delegate', args: { role: 'engineering_reviewer', goal: 'راجع مدة التسليم بالملف', files: [s.ids.our] } },
    { tool: 'read_document', args: { id: s.ids.sup } }, { tool: 'read_document', args: { id: s.ids.our } },
    { reply: 'التسليم خلال 6 أسابيع حسب الملف.', basis: 'company', sources: [s.ids.our] },
    { reply: 'المراجعة تگول التسليم خلال 6 أسابيع.', basis: 'company', sources: [s.ids.our] });
  const r = await s.say('أريد رأي زميلك المهندس بخصوص المدة المكتوبة بملفات مجمع النخيل وشلون تأثر على الشغل', m);
  assert.match(r.reply, /6 أسابيع/, JSON.stringify(await s.all('SELECT role, goal, status, code FROM brain_delegations')));
  assert.match(JSON.stringify(m.calls[3].messages.at(-1)), /not given to you/, 'the other file is refused');
  const d = (await s.all("SELECT * FROM brain_delegations WHERE goal LIKE 'request_%'"))[0];
  assert.deepEqual([d.role, d.status, JSON.parse(d.sources)], ['engineering_reviewer', 'done', [s.ids.our]]);
});

test('a file that is only sent starts nobody', async () => {
  const s = await setup();
  await s.env.HQ_FILES.put('inbox/usr_owner/1-n.docx', docx(['ملاحظة موقع عامة']));
  await s.say('', scripted(), { attachments: [{ r2Key: 'inbox/usr_owner/1-n.docx', name: 'n.docx', mime: 'application/octet-stream' }] });
  assert.equal((await s.all('SELECT COUNT(*) AS n FROM brain_delegations'))[0].n, 0);
});

test('the team page and the office get the recorded hand-overs, without what they were about', async () => {
  const s = await setup();
  await s.say(ASK, scripted(table(s)));
  const route = routes.find((r) => r.method === 'GET' && r.pattern.test('/api/workspace/roles'));
  const d = await (await route.handler(new Request('https://hq.test/api/workspace/roles'), s.env, s.u.owner, [])).json();
  assert.equal(d.handovers.length, 3); assert.ok(d.handovers.every((h) => h.status === 'done' && h.from && h.to && h.at));
  assert.deepEqual(d.handovers.map((h) => h.goal).reverse(), ['إيجاد نسخ العروض', 'جدول المقارنة', 'تدقيق العملة والنطاق']);
  assert.ok(!/12,500|docx|النخيل/.test(JSON.stringify(d.handovers)));
});

test('the earlier file of an offer is shown to the model with the current one, so a change can be read from both', async () => {
  const s = await setup({ theirs: null });
  const doc = (await s.all('SELECT id FROM documents'))[0].id, file = (await s.all('SELECT * FROM document_versions'))[0];
  const keys = Object.keys(file), next = { ...file, id: 'ver_next', sha256: 'f'.repeat(64), r2_key: 'documents/ff/next', file_name: 'our-updated.docx' };
  await s.db.prepare(`INSERT INTO document_versions (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).bind(...keys.map((k) => next[k])).run();
  await s.db.prepare('UPDATE documents SET current_version_id = ? WHERE id = ?').bind('ver_next', doc).run();
  const seen = [], keep = (reply) => (q) => { seen.push(JSON.stringify(q.messages.at(-1))); return reply; };
  await s.say('شنو تغير بعرضنا؟', scripted({ tool: 'list_documents', args: {} }, keep({ tool: 'read_document', args: { id: 'ver_next' } }), keep({ reply: 'قريت النسختين.', basis: 'chat' })));
  for (const x of seen) { assert.match(x, /older_versions/); assert.ok(x.includes(s.ids.our) && x.includes('our.docx')); }
  assert.equal(seen.length, 2);
});

test('one scope in two wordings is not called different, and a price takes the currency its offer states elsewhere', () => {
  const docs = [{ id: 'a', docKind: 'our_quotation', text: 'Total EUR 9,500.00' }, { id: 'b', docKind: 'supplier_offer', text: 'UNIT CURRENCY | EURO\nTOTAL | 9.100,00' }];
  const rows = (same, theirs) => [{ label: 'السعر', field: 'price', cells: { a: { text: '€9,500.00 (ص 1)' }, b: { text: '9.100,00' } } }, { label: 'النقل', field: 'scope', same, cells: { a: { text: 'النقل مشمول، 2 شاحنة' }, b: { text: theirs } } }];
  const ok = checkTable(rows(true, 'يشمل النقل، 2 شاحنة'), docs);
  assert.deepEqual(ok, { differences: [{ id: 'b', value: 400, currency: 'EUR' }], notes: [] });
  for (const [same, theirs] of [[false, 'يشمل النقل، 2 شاحنة'], [undefined, 'يشمل النقل، 2 شاحنة'], [true, 'يشمل النقل، 3 شاحنة'], [true, 'النقل غير مشمول، 2 شاحنة']]) assert.deepEqual(checkTable(rows(same, theirs), docs).notes.map((n) => n.code), ['scope_differs'], theirs);
});

test('the model may name a project the way people do', async () => {
  const s = await setup({ theirs: null }); let seen = '';
  await s.say('شنو عدنا عروض؟', scripted({ tool: 'list_documents', args: { project: 'النخيل' } }, (q) => { seen = JSON.stringify(q.messages.at(-1)); return { reply: 'عرض واحد.', basis: 'chat' }; }));
  assert.match(seen, /our\.docx/);
});

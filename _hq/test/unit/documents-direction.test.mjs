// T-040 and T-041: who sent a document, what proves that it was sent or approved, and what must never be merged or ranked.
// Every company, project, price and quantity here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { pdf, docx, fakeR2 } from './documents.fixtures.mjs';
import { ingestFile, currentVersion, recordState, diffVersions, searchDocuments } from '../../src/lib/documents/index.js';
import { classify } from '../../src/lib/documents/classify.js';
import { routes } from '../../src/api/documents.js';

const P = 'Cedar Clinic';
async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const r2 = fakeR2(); const env = { HQ_DB: db, HQ_FILES: r2 };
  const add = (lines, fileName, more = {}) => ingestFile(env, u.owner, { bytes: Array.isArray(lines) ? pdf([lines]) : lines, fileName, projectHint: P, createProject: true, ...more });
  const latest = (kind, state) => currentVersion(db, u.owner, { project: P, kind, state });
  return { db, u, r2, env, add, latest };
}
const k = (fileName, text) => classify({ fileName, text });

test('direction: a supplier form that names us as its customer is the supplier\'s offer', () => {
  const form = 'Date: 24.11.2030\nOffer No: NW/1\nCompany Name | : AL BAHRANY GROUP\nPlease find enclosed our quotation.\nwww.northwind-cooling.example';
  const r = k('Chiller_Offer_EN.pdf', form);
  assert.equal(r.kind, 'supplier_offer'); assert.equal(r.direction, 'incoming');
  // the same field in our own form, with no other company's address, is still ours
  assert.equal(k('Offer.pdf', form.replace('www.northwind-cooling.example', 'info@albahranygroup.com')).kind, 'our_quotation');
});

test('direction: a request for prices goes out from us or comes in to us, and is unknown when nothing says so', () => {
  assert.equal(k('RFQ.pdf', 'Al Bahrany Group\nRequest for Quotation\nTo: Northwind Cooling Ltd').direction, 'outgoing');
  assert.equal(k('RFQ.pdf', 'Cedar Clinic\nRequest for Quotation\nTo: Al Bahrany Group').direction, 'incoming');
  const none = k('RFQ.pdf', 'Request for Quotation\nPumps'); assert.equal(none.kind, 'price_request'); assert.equal(none.direction, null);
  assert.equal(k('Q-1.pdf', 'Al Bahrany Group\nQuotation\nTo: Cedar Clinic').direction, 'outgoing');
});

test('an annex and an internal comparison are kinds of their own', () => {
  assert.equal(k('Tower_Installation_Supplement.pdf', 'Al Bahrany Group\nInstallation supplement to our quotation Q-9').kind, 'annex');
  assert.equal(k('Cold_Room_Technical_Annex.pdf', 'Specification of panels').kind, 'annex');
  assert.equal(k('x.pdf', 'ملحق عقد تجهيز مصعد').kind, 'annex');
  assert.equal(k('Offers comparison.xlsx', '').kind, 'comparison'); assert.equal(k('x.pdf', 'جدول مقارنة العروض').kind, 'comparison');
  // a mention is not a title, and duct accessories are not an annex
  assert.equal(k('Q-1.pdf', 'Al Bahrany Group\nQuotation\nScope as listed in the technical annex').kind, 'our_quotation');
  assert.notEqual(k('x.pdf', 'ملحقات الدكت').kind, 'annex');
});

test('an offer and its annex stay separate: the annex never becomes the latest offer', async () => {
  const c = await setup();
  const offer = await c.add(['Al Bahrany Group', 'Quotation', 'Date: 01/12/2030', 'Cooling tower 8000 USD'], 'Tower Quotation.pdf');
  const annex = await c.add(['Al Bahrany Group', 'Installation supplement to our quotation', 'Date: 09/12/2030', 'Installation 2000 USD'], 'Tower Installation Supplement.pdf');
  assert.notEqual(offer.documentId, annex.documentId);
  const cur = await c.latest('our_quotation');
  assert.equal(cur.versionId, offer.versionId); assert.deepEqual(cur.otherDocuments, []);
  assert.equal((await c.latest('annex')).versionId, annex.versionId);
});

const request = (scope) => ['Al Bahrany Group', 'Request for Quotation', 'VRF system 12 outdoor units', 'Copper pipe 900 m', scope];
test('two same-named requests: never ranked by file time or size, and the differing line is shown', async () => {
  const c = await setup();
  const a = await c.add(request('Condensate drain is excluded from this request'), 'VRF Request.pdf', { modifiedAt: '2030-12-01T08:00:00Z' });
  const b = await c.add([...request('Condensate drain 40 m as an optional item, supply only'), 'Page 1'], 'VRF Request.pdf', { modifiedAt: '2030-12-05T08:00:00Z' });
  const cur = await c.latest('price_request');
  assert.equal(cur.conflict, 'order_not_provable'); assert.equal(cur.confidence, 'unverified');
  assert.match(cur.differences.onlyHere.join('\n'), /optional item/); assert.match(cur.differences.onlyThere.join('\n'), /excluded/);
  const d = await diffVersions(c.db, c.u.owner, a.versionId, b.versionId);
  assert.deepEqual(d.onlyInFirst, ['Condensate drain is excluded from this request']);
  assert.deepEqual(d.figuresOnlyInSecond, ['40', '1']);
  assert.equal(await c.latest('price_request', 'sent'), null);
});

test('one request in two languages is one request: the other language does not compete', async () => {
  const c = await setup();
  await c.add(['Al Bahrany Group', 'RFQ', 'Date: 03/12/2030', 'Lifts: 3 bed lifts 1600 kg'], 'Lifts_RFQ_EN.pdf');
  await c.add(docx(['مجموعة البحراني', 'طلب عرض سعر', 'التاريخ 03/12/2030', '3 مصاعد أسرة 1600 كغم']), 'Lifts_RFQ_AR.docx');
  const cur = await c.latest('price_request');
  assert.equal(cur.otherLanguages.length, 1); assert.deepEqual(cur.otherDocuments, []); assert.equal(cur.conflict, null);
  const d = await diffVersions(c.db, c.u.owner, cur.versionId, cur.otherLanguages[0].versionId);
  assert.deepEqual([d.figuresOnlyInFirst, d.figuresOnlyInSecond], [[], []]);
});

test('an offer with two alternatives says so, and both prices stay as written', async () => {
  const c = await setup();
  await c.add(['Al Bahrany Group', 'Quotation', 'Main offer: concealed units 30 TR, 21000 USD', 'Alternative offer: VRF 34 TR, 30000 USD'], 'AC Quotation.pdf');
  assert.equal((await c.latest('our_quotation')).alternatives, true);
  const [hit] = await searchDocuments(c.db, c.u.owner, 'alternative VRF offer');
  assert.match(hit.text, /21000/); assert.match(hit.text, /30000/); assert.doesNotMatch(hit.text, /51000/);
});

test('an archive copy is not another deal, and contracts in two currencies stay two documents as written', async () => {
  const c = await setup();
  const usd = await c.add(['Contract', 'Al Bahrany Group', 'Date: 02/12/2030', 'Total 9000 USD'], 'VRF Contract 9000 USD.pdf');
  const iqd = await c.add(['Contract', 'Al Bahrany Group', 'Date: 01/12/2030', 'Total 12000000 IQD'], 'VRF Contract 12000000 IQD.pdf');
  const copy = await c.add(['Contract', 'Al Bahrany Group', 'Date: 03/12/2030', 'Total 9000 USD', 'Archive'], 'VRF Contract 9000 Archive.pdf');
  await c.add(['Al Bahrany Group', 'Quotation', 'Date: 08/12/2030', 'Total 9500 USD'], 'VRF Quotation.pdf');
  const cur = await c.latest('draft_contract');
  assert.equal(cur.versionId, usd.versionId);
  assert.deepEqual(cur.archiveCopies.map((x) => x.versionId), [copy.versionId]);
  assert.deepEqual(cur.otherDocuments.map((x) => x.versionId), [iqd.versionId]);
});

test('latest draft, last sent and last approved are three answers, and none falls back to the newest file', async () => {
  const c = await setup();
  const q = (n, date, extra = []) => c.add(['Al Bahrany Group', 'Quotation Q-5 Revision ' + n, 'Date: ' + date, ...extra], `Quotation Q-5 Rev ${n}${extra.length ? ' draft' : ''}.pdf`);
  const r1 = await q(1, '01/12/2030'); const r2 = await q(2, '05/12/2030'); const r3 = await q(3, '09/12/2030', ['DRAFT']);
  for (const s of ['sent', 'approved']) assert.equal(await c.latest('our_quotation', s), null);
  const newest = await c.latest('our_quotation'); assert.equal(newest.versionId, r3.versionId); assert.equal(newest.state, 'draft');
  assert.deepEqual(newest.olderVersions.map((x) => x.state), [null, null]);
  assert.equal((await c.latest('our_quotation', 'draft')).versionId, r3.versionId);

  await recordState(c.db, c.u.owner, r2.versionId, { state: 'sent', at: '2030-12-06', source: 'message', evidence: 'email of 6 December' });
  await recordState(c.db, c.u.owner, r1.versionId, { state: 'approved' });
  const sent = await c.latest('our_quotation', 'sent');
  assert.equal(sent.versionId, r2.versionId); assert.equal(sent.state, 'sent'); assert.match(sent.stateEvidence, /email of 6 December/); assert.match(sent.stateEvidence, /2030-12-06/);
  assert.match(sent.why, /Rev 3/);                                                       // a newer file exists, not proven sent
  const approved = await c.latest('our_quotation', 'approved');
  assert.equal(approved.versionId, r1.versionId); assert.ok(approved.stateEvidence.includes(c.u.owner.name));
  await recordState(c.db, c.u.owner, r2.versionId, { state: 'sent', withdraw: true });
  assert.equal(await c.latest('our_quotation', 'sent'), null);
  await assert.rejects(() => recordState(c.db, c.u.owner, r1.versionId, { state: 'final' }), /state/);
  await assert.rejects(() => recordState(c.db, c.u.owner, r1.versionId, { state: 'sent', source: 'message' }), /evidence/);
  await assert.rejects(() => c.latest('our_quotation', 'final'), /state/);
});

test('only who may approve can record or withdraw an approval; anyone who writes documents can record sending', async () => {
  const c = await setup();
  const q = await c.add(['Al Bahrany Group', 'Quotation'], 'Pump Quotation.pdf');
  await recordState(c.db, c.u.owner, q.versionId, { state: 'approved' });
  for (const who of [c.u.partner, c.u.staff]) {
    await assert.rejects(() => recordState(c.db, who, q.versionId, { state: 'approved' }), (e) => e.status === 403);
    await assert.rejects(() => recordState(c.db, who, q.versionId, { state: 'approved', withdraw: true }), (e) => e.status === 403);
    assert.equal((await recordState(c.db, who, q.versionId, { state: 'sent' })).versionId, q.versionId);
  }
  assert.ok((await c.latest('our_quotation', 'approved')).stateEvidence.includes(c.u.owner.name));
});

test('several sent versions: the last sending date decides, and without dates a person must confirm', async () => {
  const c = await setup();
  const r1 = await c.add(['Al Bahrany Group', 'Quotation Revision 1'], 'Pump Quotation Rev 1.pdf');
  const r2 = await c.add(['Al Bahrany Group', 'Quotation Revision 2'], 'Pump Quotation Rev 2.pdf');
  await recordState(c.db, c.u.owner, r2.versionId, { state: 'sent', at: '2030-12-02' });
  await recordState(c.db, c.u.owner, r1.versionId, { state: 'sent', at: '2030-12-04' });
  assert.equal((await c.latest('our_quotation', 'sent')).versionId, r1.versionId);
  await recordState(c.db, c.u.owner, r2.versionId, { state: 'sent' });                    // the date is not known after all
  assert.equal((await c.latest('our_quotation', 'sent')).conflict, 'order_not_provable');
});

test('names like final or stamped prove nothing, and an induced draft tower is no draft', async () => {
  const c = await setup();
  await c.add(['Al Bahrany Group', 'Quotation', 'Induced draft cooling tower'], 'Induced_Draft_Tower_Quotation_Final_Stamped.pdf');
  assert.equal((await c.latest('our_quotation')).state, null);
  for (const s of ['draft', 'sent', 'approved']) assert.equal(await c.latest('our_quotation', s), null);
  await c.add(docx(['تقرير', [['الموضوع: مراجعة الكميات والأخطاء الحسابية', 'مسودة للمراجعة']]]), 'تقرير الكميات.docx');
  assert.equal((await c.latest('report')).state, 'draft');                              // written in a cell of a long line
});

test('a file filed privately and later shared gets a shared record; the private one stays private', async () => {
  const c = await setup();
  const lines = ['Pump list for the clinic', 'Pump 7 kW'];
  const mine = await c.add(lines, 'pumps.pdf', { visibility: 'private' });
  assert.equal((await searchDocuments(c.db, c.u.partner, 'pump clinic')).length, 0);
  const shared = await c.add(lines, 'pumps.pdf');
  assert.equal(shared.duplicate, false); assert.notEqual(shared.documentId, mine.documentId);
  assert.equal((await searchDocuments(c.db, c.u.partner, 'pump clinic'))[0].versionId, shared.versionId);
  assert.equal((await c.add(lines, 'pumps.pdf', { visibility: 'private' })).duplicate, true);                 // already there
});

test('HTTP: state and differences', async () => {
  const c = await setup();
  const a = await c.add(request('Drain excluded'), 'VRF Request.pdf'); const b = await c.add(request('Drain optional'), 'VRF Request.pdf');
  const call = async (method, path, body) => {
    const url = new URL('https://hq.example' + path); const r = routes().find((x) => x.method === method && x.pattern.test(url.pathname));
    const res = await r.handler(new Request(url, { method, body: body && JSON.stringify(body) }), c.env, c.u.owner, url.pathname.match(r.pattern)); return res.json();
  };
  assert.equal((await call('POST', `/api/documents/versions/${a.versionId}/state`, { state: 'sent', at: '2030-12-01', source: 'message' })).state, 'sent');
  const pid = a.projectId;
  assert.equal((await call('GET', `/api/documents/current?projectId=${pid}&kind=price_request&state=sent`)).result.versionId, a.versionId);
  assert.equal((await call('GET', `/api/documents/current?projectId=${pid}&kind=price_request&state=approved`)).result, null);
  assert.deepEqual((await call('GET', `/api/documents/versions/${a.versionId}/differences?with=${b.versionId}`)).onlyInSecond, ['Drain optional']);
});

test('our own offer stays ours when its warranty terms say what goes back to us', () => {
  const body = Array.from({ length: 40 }, (_, i) => 'بند فني رقم ' + (i + 1));
  const offer = ['ALBAHRANY GROUP', 'عرض سعر لتجهيز وحدة تبريد', ...body, 'يجب إعادة القطع المعيبة ضمن الضمان إلى مجموعة البحراني.'].join('\n');
  const ours = classify({ fileName: 'عرض_سعر_وحدة_تبريد.pdf', text: offer });
  assert.equal(ours.kind, 'our_quotation');
  assert.equal(ours.direction, 'outgoing');

  // Without our name at the top, the same words still say that the offer came to us.
  const theirs = classify({ fileName: 'عرض_سعر_وحدة_تبريد.pdf', text: offer.replace('ALBAHRANY GROUP', 'شركة التبريد النموذجية') });
  assert.equal(theirs.kind, 'supplier_offer');
  // And an offer on a form with our name at the top, addressed to us below it, is a supplier's.
  const onForm = classify({ fileName: 'offer.pdf', text: 'ALBAHRANY GROUP\nPrice offer\nTo: Al Bahrany Group\n' + body.join('\n') });
  assert.equal(onForm.kind, 'supplier_offer');
});

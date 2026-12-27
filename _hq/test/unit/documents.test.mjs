import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { pdf, docx, xlsx, fakeR2 } from './documents.fixtures.mjs';
import { ingestFile, searchDocuments, currentVersion, getFile, listDocuments, correctDocument, reclassifyDocuments, MAX_BYTES } from '../../src/lib/documents/index.js';
import { routes } from '../../src/api/documents.js';

const P = 'Blue Valley Cold Store';
const supplierOffer = () => pdf([['Northwind Cooling Ltd', 'To: Al Bahrany Group', 'Price Offer No 55', 'Date: 01/12/2026', 'Compressor 30 HP 9000 USD']]);
const ours = (rev, date, price) => pdf([['Al Bahrany Group', 'Quotation Q-77 Revision ' + rev, 'To: Blue Valley Stores', 'Date: ' + date, 'Freezing rooms supply and install'], ['Total ' + price + ' USD']]);

async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const r2 = fakeR2();
  return { db, u, r2, env: { HQ_DB: db, HQ_FILES: r2 } };
}
// The roles are equal today (D-038); these rules must still hold if the owner narrows one.
const narrowRoles = (db) => db.batch([
  db.prepare("UPDATE permissions SET scope = 'shared' WHERE role = 'partner' AND action LIKE 'document.%'"),
  db.prepare("DELETE FROM permissions WHERE role = 'staff' AND action = 'document.write'"),
]);
const events = async (db, type) => (await db.prepare('SELECT * FROM events WHERE type = ?').bind(type).all()).results;
async function blueValley(ctx) {
  const { env, u } = ctx;
  const add = (bytes, fileName) => ingestFile(env, u.owner, { bytes, fileName, sourcePath: `Projects/${P}/${fileName}`, projectHint: P, createProject: true });
  return {
    rev2: await add(ours(2, '12/12/2026', 15500), 'Quotation Q-77 Rev 2.pdf'),
    rev1: await add(ours(1, '05/12/2026', 14000), 'Quotation Q-77 Rev 1.pdf'),   // loaded after Rev 2 on purpose
    supplier: await add(supplierOffer(), 'Northwind offer 55.pdf'),
  };
}

test('Test 1: among a supplier offer and two revisions, our latest quotation is named with evidence', async () => {
  const ctx = await setup(); const f = await blueValley(ctx);
  const cur = await currentVersion(ctx.db, ctx.u.partner, { project: 'blue valley', kind: 'our_quotation' });
  assert.equal(cur.versionId, f.rev2.versionId); assert.equal(cur.fileName, 'Quotation Q-77 Rev 2.pdf');
  assert.equal(cur.docDate, '2026-12-12'); assert.equal(cur.confidence, 'from_document');
  assert.match(cur.why, /Rev 2/); assert.match(cur.why, /Rev 1/);
  assert.deepEqual(cur.olderVersions.map((v) => v.versionId), [f.rev1.versionId]);
  assert.ok(cur.kindEvidence.length);
  const sup = await currentVersion(ctx.db, ctx.u.owner, { projectId: cur.projectId, kind: 'supplier_offer' });
  assert.equal(sup.versionId, f.supplier.versionId);
  assert.equal(f.rev1.documentId, f.rev2.documentId); assert.notEqual(f.supplier.documentId, f.rev1.documentId);
});

test('an unknown project or a missing kind returns nothing instead of a guess', async () => {
  const ctx = await setup(); await blueValley(ctx);
  assert.equal(await currentVersion(ctx.db, ctx.u.owner, { project: 'Harbour Tower', kind: 'our_quotation' }), null);
  assert.equal(await currentVersion(ctx.db, ctx.u.owner, { project: P, kind: 'signed_contract' }), null);
  assert.deepEqual(await searchDocuments(ctx.db, ctx.u.owner, 'Harbour Tower quotation'), []);
  assert.deepEqual(await searchDocuments(ctx.db, ctx.u.owner, 'compressor', { projectId: 'ent_none' }), []);
  await assert.rejects(() => currentVersion(ctx.db, ctx.u.owner, { kind: 'our_quotation' }), /project/);
  await assert.rejects(() => currentVersion(ctx.db, ctx.u.owner, { project: P, kind: 'nonsense' }), /kind/);
});

test('search returns the passage with its document, version and page; old versions only on request', async () => {
  const ctx = await setup(); const f = await blueValley(ctx);
  const [hit, ...rest] = await searchDocuments(ctx.db, ctx.u.owner, 'total USD', { kind: 'our_quotation' });
  assert.equal(rest.length, 0);
  assert.equal(hit.versionId, f.rev2.versionId); assert.equal(hit.page, 2); assert.match(hit.text, /15500/);
  assert.equal(hit.projectName, P); assert.equal(hit.kind, 'our_quotation'); assert.equal(hit.isCurrent, true);
  const all = await searchDocuments(ctx.db, ctx.u.owner, 'total USD', { kind: 'our_quotation', includeOld: true });
  assert.deepEqual(all.map((h) => h.isCurrent).sort(), [false, true]);
});

test('Arabic search meets spelling variants, and finds a file by its name', async () => {
  const { env, db, u } = await setup();
  await ingestFile(env, u.owner, { bytes: docx(['شروط التبريد في الإتفاقية', 'الضاغط الإيطالي']), fileName: 'شروط.docx' });
  assert.equal((await searchDocuments(db, u.owner, 'ضاغط ايطالي')).length, 1);
  const scan = await ingestFile(env, u.owner, { bytes: pdf([[]]), fileName: 'كفالة المصرف.pdf' });
  assert.equal(scan.textStatus, 'needs_ocr');
  const [hit] = await searchDocuments(db, u.owner, 'كفالة المصرف');
  assert.equal(hit.versionId, scan.versionId); assert.equal(hit.textStatus, 'needs_ocr'); assert.equal(hit.text, null);
  assert.deepEqual((await listDocuments(db, u.owner, { textStatus: 'needs_ocr' })).map((d) => d.versionId), [scan.versionId]);
});

test('the same file twice is stored and indexed once, and both places are remembered', async () => {
  const { env, db, u, r2 } = await setup();
  const a = await ingestFile(env, u.owner, { bytes: supplierOffer(), fileName: 'offer.pdf', sourcePath: 'A/offer.pdf' });
  const b = await ingestFile(env, u.owner, { bytes: supplierOffer(), fileName: 'offer (1).pdf', sourcePath: 'B/offer (1).pdf' });
  assert.equal(a.duplicate, false); assert.equal(b.duplicate, true); assert.equal(b.versionId, a.versionId);
  assert.equal(r2.store.size, 1);
  assert.equal((await searchDocuments(db, u.owner, 'compressor')).length, 1);
  const src = (await db.prepare('SELECT source_path FROM document_sources ORDER BY source_path').all()).results.map((r) => r.source_path);
  assert.deepEqual(src, ['A/offer.pdf', 'B/offer (1).pdf']);
});

test('generic names from unknown suppliers are not merged into versions of one offer', async () => {
  const { env, u } = await setup();
  const add = (who, price) => ingestFile(env, u.owner, { bytes: pdf([[who, 'To: Al Bahrany Group', 'Price Offer', 'Pump ' + price]]), fileName: 'offer.pdf', projectHint: P, createProject: true });
  const a = await add('Northwind Cooling', 100); const b = await add('Eastgate Pumps', 120);
  assert.notEqual(a.documentId, b.documentId);
});

test('when the evidence conflicts the answer says so', async () => {
  const { env, db, u } = await setup();
  const add = (rev, date) => ingestFile(env, u.owner, { bytes: ours(rev, date, 100 + rev), fileName: `Quotation Q-77 Rev ${rev}.pdf`, projectHint: P, createProject: true });
  await add(1, '20/12/2026'); await add(2, '10/12/2026');
  const cur = await currentVersion(db, u.owner, { project: P, kind: 'our_quotation' });
  assert.equal(cur.versionLabel, 'Rev 2'); assert.equal(cur.confidence, 'unverified'); assert.ok(cur.conflict);
});

test('a different quotation in the same project is listed, not hidden', async () => {
  const ctx = await setup(); await blueValley(ctx);
  const other = await ingestFile(ctx.env, ctx.u.owner, { bytes: pdf([['Al Bahrany Group', 'Quotation Q-90', 'Date: 01/11/2026', 'Fire pumps']]), fileName: 'Quotation Q-90 fire.pdf', projectHint: P });
  const cur = await currentVersion(ctx.db, ctx.u.owner, { project: P, kind: 'our_quotation' });
  assert.equal(cur.versionLabel, 'Rev 2');
  assert.deepEqual(cur.otherDocuments.map((d) => d.documentId), [other.documentId]);
});

test('the same quotation as Word and PDF is one version pair, and the PDF is named', async () => {
  const { env, db, u } = await setup();
  const add = (bytes, fileName) => ingestFile(env, u.owner, { bytes, fileName, projectHint: P, createProject: true });
  const a = await add(ours(2, '12/12/2026', 5), 'Quotation Q-77 Rev 2.pdf');
  const b = await add(docx(['Al Bahrany Group', 'Quotation Q-77 Revision 2', 'Date: 12/12/2026']), 'Quotation Q-77 Rev 2.docx');
  assert.equal(a.documentId, b.documentId);
  const cur = await currentVersion(db, u.owner, { project: P, kind: 'our_quotation' });
  assert.equal(cur.versionId, a.versionId); assert.equal(cur.confidence, 'from_document');
});

test('links go only to entities the company already knows', async () => {
  const { env, db, u } = await setup();
  const at = new Date().toISOString();
  await db.prepare("INSERT INTO entities (id, kind, name, aliases, created_at) VALUES ('ent_s','supplier','Northwind Cooling','[\"Northwind\"]',?), ('ent_p','project',?, '[\"مخازن الوادي\"]',?)").bind(at, P, at).run();
  const r = await ingestFile(env, u.owner, { bytes: supplierOffer(), fileName: 'offer.pdf', sourcePath: 'Projects/blue valley cold store/offer.pdf' });
  assert.equal(r.projectId, 'ent_p');
  assert.deepEqual(r.links.map((l) => l.entityId), ['ent_s']);
  const un = await ingestFile(env, u.owner, { bytes: xlsx({ A: [['Fan', 1]] }), fileName: 'list.xlsx', projectHint: 'Harbour Tower' });
  assert.equal(un.projectId, null); assert.equal(un.unresolvedProject, 'Harbour Tower');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind = 'project'").first()).n, 1);
});

test('permissions: restricted and private documents stay hidden everywhere, including through duplicates', async () => {
  const { env, db, u } = await setup();
  await narrowRoles(db);
  const a = await ingestFile(env, u.owner, { bytes: ours(1, '01/12/2026', 1), fileName: 'Quotation Q-77 Rev 1.pdf', projectHint: P, createProject: true, visibility: 'restricted' });
  const mine = await ingestFile(env, u.partner, { bytes: supplierOffer(), fileName: 'offer.pdf', visibility: 'private' });
  assert.deepEqual(await searchDocuments(db, u.partner, 'freezing rooms'), []);
  assert.deepEqual(await searchDocuments(db, u.owner, 'compressor'), []);
  assert.equal(await currentVersion(db, u.partner, { project: P, kind: 'our_quotation' }), null);
  await assert.rejects(() => getFile(env, u.partner, a.versionId), /not_found/);
  await assert.rejects(() => getFile(env, u.owner, mine.versionId), /not_found/);
  const again = await ingestFile(env, u.partner, { bytes: ours(1, '01/12/2026', 1), fileName: 'x.pdf' });
  assert.equal(again.duplicate, false);                                      // reveals nothing about the hidden copy
  await assert.rejects(() => ingestFile(env, u.staff, { bytes: supplierOffer(), fileName: 'o.pdf' }), /not allowed/);
  await assert.rejects(() => ingestFile(env, u.partner, { bytes: supplierOffer(), fileName: 'o.pdf', visibility: 'restricted' }), /visibility/);
});

test('the original file comes back unchanged, and reading it is logged', async () => {
  const { env, db, u } = await setup();
  const bytes = supplierOffer();
  const r = await ingestFile(env, u.owner, { bytes, fileName: 'offer.pdf' });
  const f = await getFile(env, u.partner, r.versionId);
  assert.deepEqual(f.bytes, bytes); assert.equal(f.name, 'offer.pdf'); assert.equal(f.mime, 'application/pdf');
  assert.equal((await events(db, 'document.opened')).length, 1); assert.equal((await events(db, 'document.ingested')).length, 1);
});

test('a person can correct the kind and project; the correction is verified and regroups nothing silently', async () => {
  const { env, db, u } = await setup();
  const r = await ingestFile(env, u.owner, { bytes: pdf([['Quotation for a cold store']]), fileName: 'quotation.pdf', projectHint: P, createProject: true });
  assert.equal(r.kind, 'unknown');
  const cur0 = await listDocuments(db, u.owner, { project: P }); assert.equal(cur0.length, 1);
  await correctDocument(db, u.owner, r.documentId, { kind: 'our_quotation' });
  const cur = await currentVersion(db, u.owner, { project: P, kind: 'our_quotation' });
  assert.equal(cur.versionId, r.versionId); assert.equal(cur.kindConfidence, 'verified');
  assert.equal((await events(db, 'document.corrected')).length, 1);
  await narrowRoles(db);
  await assert.rejects(() => correctDocument(db, u.staff, r.documentId, { kind: 'boq' }), /not allowed/);
});

test('unclassified offers in the project are mentioned beside the answer', async () => {
  const ctx = await setup(); await blueValley(ctx);
  await ingestFile(ctx.env, ctx.u.owner, { bytes: pdf([['Quotation for a cold store']]), fileName: 'new quotation.pdf', projectHint: P });
  const cur = await currentVersion(ctx.db, ctx.u.owner, { project: P, kind: 'our_quotation' });
  assert.deepEqual(cur.unclassified.map((d) => d.fileName), ['new quotation.pdf']);
});

test('a long document is indexed completely', async () => {
  const { env, db, u } = await setup();
  const rows = Array.from({ length: 6000 }, (_, i) => ['Part ' + i, 'code' + i + 'z', i]);
  await ingestFile(env, u.owner, { bytes: xlsx({ Parts: rows }), fileName: 'parts.xlsx' });
  assert.match((await searchDocuments(db, u.owner, 'code5999z'))[0].text, /code5999z/);
});

test('HTTP routes: upload, search, current, file', async () => {
  const { env, u } = await setup();
  const list = routes();
  const call = (method, path, body) => {
    const request = new Request('https://hq.test' + path, { method, body });
    const hits = list.map((r) => [r, r.method === method && new URL(request.url).pathname.match(r.pattern)]).filter(([, m]) => m);
    assert.equal(hits.length, 1, path);
    return hits[0][0].handler(request, env, u.owner, hits[0][1]);
  };
  const q = `name=${encodeURIComponent('Quotation Q-77 Rev 1.pdf')}&project=${encodeURIComponent(P)}&createProject=1`;
  const up = await call('POST', '/api/documents?' + q, ours(1, '01/12/2026', 70));
  assert.equal(up.status, 201); const { versionId, documentId } = await up.json();
  assert.equal((await (await call('GET', '/api/documents/search?q=freezing')).json()).results.length, 1);
  assert.equal((await (await call('GET', '/api/documents/current?kind=our_quotation&project=blue%20valley')).json()).result.versionId, versionId);
  const file = await call('GET', `/api/documents/versions/${versionId}/file`);
  assert.match(file.headers.get('Content-Disposition'), /^attachment;/); assert.equal(file.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), ours(1, '01/12/2026', 70));
  assert.equal((await (await call('GET', '/api/documents')).json()).results.length, 1);
  assert.equal((await (await call('POST', '/api/documents/' + documentId, JSON.stringify({ kind: 'boq' }))).json()).kind, 'boq');
  await assert.rejects(() => call('POST', '/api/documents?name=x.pdf', new Uint8Array(0)), /empty/);
  assert.ok(list.every((r) => !r.public));
});

const sha = async (b) => Buffer.from(await crypto.subtle.digest('SHA-256', b)).toString('hex');
const call = async (env, user, method, path, body, headers = {}) => {
  const request = new Request('https://hq.test' + path, { method, body, headers, duplex: 'half' });
  for (const r of routes()) { const m = r.method === method && new URL(request.url).pathname.match(r.pattern); if (m) return r.handler(request, env, user, m); }
};

test('a file too large to read is stored as a stream, checked, found by name and returned whole', async () => {
  const { env, u, r2, db } = await setup();
  const big = new Uint8Array(MAX_BYTES + 5).fill(7); const sum = await sha(big);
  const size = { 'Content-Length': String(big.length) };
  const to = (q) => '/api/documents?name=plans.zip&project=' + encodeURIComponent(P) + '&createProject=1' + q;
  await assert.rejects(() => call(env, u.owner, 'POST', to(''), big, size), (e) => e.status === 413 && /sha256/.test(e.message));
  await assert.rejects(() => call(env, u.owner, 'POST', to('&sha256=' + 'a'.repeat(64)), big, size), (e) => e.status === 400);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM documents').first()).n, 0); assert.equal(r2.store.size, 0);
  const doc = await (await call(env, u.owner, 'POST', to('&sha256=' + sum), big, size)).json();
  assert.equal(doc.textStatus, 'unsupported'); assert.match(doc.textNote, /30 MB/); assert.equal(doc.size, big.length);
  assert.equal((await searchDocuments(db, u.owner, 'plans blue valley'))[0].versionId, doc.versionId);
  const back = await call(env, u.owner, 'GET', `/api/documents/versions/${doc.versionId}/file`);
  assert.equal(await sha(await back.arrayBuffer()), sum);
  await assert.rejects(() => getFile(env, u.owner, doc.versionId), (e) => e.status === 413);
  assert.equal((await (await call(env, u.owner, 'POST', to('&sha256=' + sum), big, size)).json()).duplicate, true);
});

test('naming the checksum of a hidden file does not open it', async () => {
  const { env, u } = await setup();
  const big = new Uint8Array(MAX_BYTES + 5).fill(9);
  const sum = await sha(big);
  await ingestFile(env, u.owner, { stream: new Response(big).body, size: big.length, sha256: sum, fileName: 'mine.zip', visibility: 'private' });
  await assert.rejects(() => ingestFile(env, u.partner, { stream: new Response(new Uint8Array(MAX_BYTES + 5)).body, size: big.length, sha256: sum, fileName: 'x.zip' }), (e) => e.status === 400);
});

test('stored documents are judged again by better rules; what a person confirmed stays', async () => {
  const { env, u, db } = await setup();
  const rfq = pdf([['Al Bahrany Group', 'Request for quotation', 'One cooling tower']]);
  const add = (bytes, fileName) => ingestFile(env, u.owner, { bytes, fileName, projectHint: P, createProject: true });
  const a = await add(rfq, 'tower.pdf'); const b = await add(ours(1, '05/12/2026', 1), 'Quotation Q-77 Rev 1.pdf'); const c = await add(supplierOffer(), 'offer.pdf');
  await db.prepare("UPDATE documents SET kind = 'our_quotation' WHERE id = ?").bind(a.documentId).run();       // as the first rules had it
  await correctDocument(db, u.owner, c.documentId, { kind: 'other' });
  const first = await reclassifyDocuments(db, u.owner, { limit: 1 });
  assert.equal(first.checked, 1); assert.ok(first.next);
  const rest = await reclassifyDocuments(db, u.owner, { after: first.next });
  const changed = [...first.changed, ...rest.changed];
  assert.deepEqual(changed.map((x) => [x.documentId, x.from, x.to]), [[a.documentId, 'our_quotation', 'price_request']]);
  assert.equal(rest.next, null); assert.equal(first.checked + rest.checked, 2);
  const kind = async (d) => (await db.prepare('SELECT kind FROM documents WHERE id = ?').bind(d.documentId).first()).kind;
  assert.equal(await kind(b), 'our_quotation'); assert.equal(await kind(c), 'other');
  assert.equal((await events(db, 'document.reclassified')).length, 1);
  assert.equal((await (await call(env, u.owner, 'POST', '/api/documents/reclassify', '{}')).json()).changed.length, 0);
});

test('a search in Arabic and English together finds the file of each language', async () => {
  const ctx = await setup(), add = (bytes, fileName) => ingestFile(ctx.env, ctx.u.owner, { bytes, fileName });
  await add(docx(['المطلوب وحدات مناولة الهواء عدد 4']), 'arabic.docx'); await add(docx(['AHU air handling unit, 2 units']), 'english.docx'); await add(docx(['وحدات سكنية']), 'other.docx');
  const found = (await searchDocuments(ctx.db, ctx.u.owner, 'وحدات مناولة الهواء AHU air handling unit')).map((r) => r.fileName).sort();
  assert.deepEqual(found, ['arabic.docx', 'english.docx']);
});

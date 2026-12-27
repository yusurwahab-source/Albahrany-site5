import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeDb, seedUsers } from '../helpers.mjs';
import { pdf, fakeR2 } from './documents.fixtures.mjs';
import { unreadable, restoreCodes, soundFonts } from '../../src/lib/documents/extract.js';
import { ingestFile, searchDocuments, storeOcr, rereadVersion, correctDocument } from '../../src/lib/documents/index.js';
import { routes } from '../../src/api/documents.js';
import { read, send, twice } from '../../scripts/ocr-folder.mjs';

const P = 'Blue Valley Cold Store';
const ENGINE = 'tesseract.js 7.0.0';
const codes = (s) => [...s].map((c) => String.fromCharCode(c.charCodeAt(0) - 29)).join('');
async function setup() {
  const db = makeDb(); const u = await seedUsers(db);
  const env = { HQ_DB: db, HQ_FILES: fakeR2() };
  const fetch = async (url, init = {}) => {
    const request = new Request(url, init);
    for (const r of routes()) { const m = r.method === request.method && new URL(url).pathname.match(r.pattern); if (m) { try { return await r.handler(request, env, u.owner, m); } catch (e) { return new Response(e.message, { status: e.status || 500 }); } } }
    return new Response('', { status: 404 });
  };
  const add = (bytes, fileName, more = {}) => ingestFile(env, u.owner, { bytes, fileName, sourcePath: 'Blue Valley/' + fileName, projectHint: P, createProject: true, ...more });
  return { db, u, env, fetch, add };
}
const scan = (n) => pdf(Array.from({ length: n }, () => []));

test('PDF fonts without a letter table: shifted codes become the letters they stand for', () => {
  const item = (str, fontName = 'f1') => ({ str, fontName });
  const out = restoreCodes([[item(codes('Car and door 1100 x 2400 mm')), item('شركة', 'f2')], [item(codes('Wall opening 1330'))]]);
  assert.deepEqual(out.flat().map((i) => i.str), ['Car and door 1100 x 2400 mm', 'شركة', 'Wall opening 1330']);
});

test('PDF fonts: a normal font, or codes that follow another order, are left alone', () => {
  const same = (...strs) => { const items = [strs.map((str) => ({ str, fontName: 'f1' }))]; assert.deepEqual(restoreCodes(items).flat().map((i) => i.str), strs); };
  same('Quotation 12', 'Total 9500 USD');
  same('\u0001\u0002\u0003\u0004\u0005\u0006\u0007\u0008', '\u0003\u0005\u0009\u000b\u000e\u000f');   // numbered in order of use: guessing would invent figures
  same('\u0014\u0015');                                                                            // too little to tell
});

test('letters of scripts we never use are font codes, not text', () => {
  assert.ok(unreadable('ᓜᓑ՟ᒨ 12 ᓜᓑ՟ᒨ') > 0.5); assert.ok(unreadable('ƗƛƖƖ v ɏ') > 0.5);
  for (const s of ['عرض سعر رقم 55', 'EXAMPLE ASANSÖR SANAYİ LİMİTED ŞİRKETİ ğı', 'Φ28.6 ΔT 5°C µm', '冷却塔 250 RT', 'نرخی کۆتایی ڕێژە', 'Привет']) assert.equal(unreadable(s), 0, s);
});

test('a file with mostly broken fonts keeps the text of its sound fonts only', () => {
  const it = (fontName, str) => ({ fontName, str });
  const pages = [[it('good', 'Lift 1600 kg, 3 stops, 2500 mm'), it('codes', '$VDQV|U \u0013\u0014\u0015 3'), it('tiny', '3')], [it('good', 'Pit 1500'), it('codes', '\u0011\u0012\u0013\u0014')]];
  // "3" in a font of codes is a letter, not a figure; a font with too little text proves nothing
  assert.deepEqual(soundFonts(pages).map((p) => p.map((x) => x.str)), [['Lift 1600 kg, 3 stops, 2500 mm'], ['Pit 1500']]);
});

test('OCR text: found by search, marked as OCR with its confidence, never as the text of the file', async () => {
  const { db, u, add } = await setup();
  const doc = await add(scan(2), 'scan 7.pdf');
  assert.equal(doc.textStatus, 'needs_ocr');
  const r = await storeOcr(db, u.owner, doc.versionId, { engine: ENGINE, pages: [
    { page: 1, text: 'Al Bahrany Group\nQuotation Q-9\nFreezing room compressor 9500 USD', confidence: 91.4 },
    { page: 2, text: 'x1 ~~ kk zz qq ww pp rr', confidence: 31 }] });
  assert.equal(r.textStatus, 'needs_ocr'); assert.equal(r.textSource, 'ocr');
  assert.match(r.textNote, /OCR/); assert.match(r.textNote, /not read: 2/);
  assert.equal(r.kind, 'our_quotation'); assert.equal(r.kindConfidence, 'inferred');
  const [hit] = await searchDocuments(db, u.owner, 'freezing compressor');
  assert.equal(hit.versionId, doc.versionId); assert.equal(hit.page, 1); assert.equal(hit.ocrConfidence, 91.4);
  assert.equal(hit.partial, true);                                                      // page 2 could not be read
  await add(pdf([['Valve list for the store', 'Valve 40 mm brass']]), 'valves.pdf');
  assert.equal((await searchDocuments(db, u.owner, 'valve brass'))[0].partial, false);
  assert.deepEqual(await searchDocuments(db, u.owner, 'zz qq ww'), []);
  const done = await storeOcr(db, u.owner, doc.versionId, { engine: ENGINE, pages: [{ page: 2, text: 'Delivery within twelve weeks to site', confidence: 80 }] });
  assert.equal(done.textStatus, 'extracted'); assert.equal(done.textSource, 'ocr');
  assert.equal((await searchDocuments(db, u.owner, 'freezing compressor')).length, 1);
  await storeOcr(db, u.owner, doc.versionId, { engine: ENGINE, pages: [{ page: 2, text: 'Delivery within thirteen weeks to site', confidence: 85 }] });   // read again: replaced, not doubled
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM document_chunks WHERE version_id = ?').bind(doc.versionId).first()).n, 2);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM document_search WHERE version_id = ?').bind(doc.versionId).first()).n, 3);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'document.ocr_added'").first()).n, 3);
});

test('OCR text: a file that has its own text is refused, and so are pages it does not have', async () => {
  const { db, u, add } = await setup();
  const own = await add(pdf([['Quotation No 12', 'Compressor 30 HP']]), 'q.pdf');
  const page = (n, more) => ({ engine: ENGINE, pages: [{ page: n, text: 'some words that were read', confidence: 90, ...more }] });
  await assert.rejects(() => storeOcr(db, u.owner, own.versionId, page(1)), (e) => e.status === 409);
  const s = await add(scan(1), 'scan.pdf');
  await assert.rejects(() => storeOcr(db, u.owner, s.versionId, page(2)), (e) => e.status === 400);
  await assert.rejects(() => storeOcr(db, u.owner, s.versionId, page(1, { confidence: 'high' })), (e) => e.status === 400);
  await assert.rejects(() => storeOcr(db, u.owner, s.versionId, { pages: page(1).pages }), (e) => e.status === 400);
  await assert.rejects(() => storeOcr(db, u.owner, 'ver_none', page(1)), (e) => e.status === 404);
  const mine = await add(scan(3), 'private.pdf', { visibility: 'private' });
  await assert.rejects(() => storeOcr(db, u.partner, mine.versionId, page(1)), (e) => e.status === 404);
});

test('OCR text: a kind confirmed by a person stays; a picture has one page', async () => {
  const { db, u, add } = await setup();
  const pic = await add(new Uint8Array([0xFF, 0xD8, 1, 2]), 'IMG_1.jpg');
  await correctDocument(db, u.owner, pic.documentId, { kind: 'other' });
  const r = await storeOcr(db, u.owner, pic.versionId, { engine: ENGINE, pages: [{ page: null, text: 'Al Bahrany Group\nQuotation for two pumps', confidence: 77 }] });
  assert.equal(r.kind, 'other'); assert.equal(r.kindConfidence, 'verified'); assert.equal(r.textStatus, 'extracted');
  const [hit] = await searchDocuments(db, u.owner, 'two pumps'); assert.equal(hit.page, null); assert.equal(hit.ocrConfidence, 77);
});

test('reading a stored file again replaces its text by what the improved reader finds', async () => {
  const { db, u, env, add } = await setup();
  const doc = await add(pdf([['Compressor 30 HP', 'Wall opening 1330']]), 'sheet.pdf');
  await db.prepare("UPDATE document_versions SET text_status = 'needs_ocr', text_note = 'old' WHERE id = ?").bind(doc.versionId).run();
  await db.prepare("UPDATE document_chunks SET text = '???' WHERE version_id = ?").bind(doc.versionId).run();
  const r = await rereadVersion(env, u.owner, doc.versionId);
  assert.equal(r.textStatus, 'extracted'); assert.equal(r.textNote, null); assert.equal(r.textSource, 'file');
  const [hit] = await searchDocuments(db, u.owner, 'wall opening'); assert.match(hit.text, /1330/); assert.equal(hit.ocrConfidence, null);
  const s = await add(scan(1), 'scan.pdf');
  await storeOcr(db, u.owner, s.versionId, { engine: ENGINE, pages: [{ page: 1, text: 'some words that were read', confidence: 90 }] });
  await assert.rejects(() => rereadVersion(env, u.owner, s.versionId), (e) => e.status === 409);     // would throw the OCR text away
});

test('OCR script: two readings are compared, and figures they disagree on are named', async () => {
  const say = (...answers) => { const used = []; return [async (method) => { used.push(method); return answers[used.length - 1]; }, used]; };
  let [run, used] = say({ text: 'pump 30 HP 9,500 USD', confidence: 92 }, { text: 'pump 30 HP 9,500 USD', confidence: 90 });
  assert.deepEqual(await twice(run), { text: 'pump 30 HP 9,500 USD', confidence: 92, check: [] }); assert.equal(used.length, 2);
  [run, used] = say({ text: '', confidence: 0 }, { text: 'pump 0 HP 9,500 USD', confidence: 92 }, { text: 'pump 30 HP 9,500 USD', confidence: 86 });
  const r = await twice(run); assert.equal(r.confidence, 92); assert.deepEqual(r.check, ['0', '30']); assert.equal(used.length, 3);
  [run] = say({ text: '', confidence: 0 }, { text: 'pump 7', confidence: 80 }, { text: '', confidence: 0 });
  assert.deepEqual((await twice(run)).check, ['7']);                                    // nothing to compare with: every figure is open
});

test('OCR text: pages whose figures are in doubt are named in the note', async () => {
  const { db, u, add } = await setup();
  const s = await add(scan(2), 'scan.pdf');
  const page = (n, check) => ({ page: n, text: 'pump 30 HP for the valley', confidence: 90, check });
  const r = await storeOcr(db, u.owner, s.versionId, { engine: ENGINE, pages: [page(1, []), page(2, ['0', '30'])] });
  assert.match(r.textNote, /check the figures on pages: 2$/);
});

test('OCR script: reading sends nothing; sending needs confirmation and can be repeated', async () => {
  const s = await setup();
  const root = mkdtempSync(join(tmpdir(), 'hq-src-')); const out = join(mkdtempSync(join(tmpdir(), 'hq-out-')), 'load');
  mkdirSync(join(root, 'Blue Valley'));
  const files = { 'scan.pdf': scan(2), 'changed.pdf': scan(3), 'own.pdf': pdf([['Compressor 30 HP and more']]) };
  for (const [n, b] of Object.entries(files)) { writeFileSync(join(root, 'Blue Valley', n), b); await s.add(b, n); }
  writeFileSync(join(root, 'Blue Valley', 'changed.pdf'), 'edited since');
  const calls = []; const seen = [];
  const opts = { url: 'https://hq.test', getToken: () => 'tok', log: () => {}, wait: async () => {},
    fetch: (url, init = {}) => { calls.push([init.method || 'GET', init.headers['Cf-Access-Jwt-Assertion']]); return s.fetch(url, init); },
    engine: { name: ENGINE, async close() {}, async* pages(bytes, name) { seen.push(name); yield { page: 1, text: 'Freezing room for the valley', confidence: 88 }; yield { page: 2, text: '~', confidence: 12 }; } } };
  const r = await read(root, out, opts);
  assert.deepEqual(seen, ['scan.pdf']); assert.deepEqual(r.missing.map((m) => m.path), ['Blue Valley/changed.pdf']);
  assert.ok(calls.every(([m, t]) => m === 'GET' && t === 'tok'));
  await assert.rejects(() => send(out, opts), /confirmed/);
  const list = JSON.parse(readFileSync(join(out, 'ocr.json'), 'utf8'));
  assert.equal(list.confirmed, false); assert.equal(list.files[0].pages[0].confidence, 88);
  writeFileSync(join(out, 'ocr.json'), JSON.stringify({ ...list, confirmed: true }));
  assert.deepEqual(await send(out, opts), { sent: 1, already: 0, failed: [] });
  assert.equal((await searchDocuments(s.db, s.u.owner, 'freezing valley'))[0].ocrConfidence, 88);
  assert.deepEqual(await send(out, opts), { sent: 0, already: 1, failed: [] });
  await assert.rejects(() => read(root, join(root, 'x'), opts), /outside/);
});

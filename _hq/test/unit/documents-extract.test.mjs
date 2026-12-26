import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pdf, docx, xlsx } from './documents.fixtures.mjs';
import { extractText, linesFromItems } from '../../src/lib/documents/extract.js';
import { normalizeText, searchTerms, findDate, findRevision, groupKey, chunkUnits } from '../../src/lib/documents/text.js';
import { classify } from '../../src/lib/documents/classify.js';
import { strToU8 } from 'fflate';

test('PDF: text is read page by page', async () => {
  const r = await extractText(pdf([['Quotation No 12', 'Compressor 30 HP'], ['Total 9500 USD including delivery']]), 'q.pdf');
  assert.equal(r.status, 'extracted'); assert.equal(r.pages, 2);
  assert.deepEqual(r.units.map((u) => u.page), [1, 2]);
  assert.match(r.units[0].text, /Quotation No 12\nCompressor 30 HP/);
  assert.match(r.units[1].text, /Total 9500 USD/);
});

test('PDF: a scan needs OCR; a partly scanned file names the unread pages', async () => {
  const scan = await extractText(pdf([[], []]), 'scan.pdf');
  assert.equal(scan.status, 'needs_ocr'); assert.equal(scan.pages, 2); assert.equal(scan.units.length, 0);
  const part = await extractText(pdf([['Contract between two parties for supply'], []]), 'c.pdf');
  assert.equal(part.status, 'extracted'); assert.match(part.note, /2/);
});

test('PDF: Arabic stored glyph by glyph in visual order comes out readable', () => {
  // "عرض سعر 77" drawn left to right on the page as: 77, space, then the letters from last to first
  const it = (str, x, width) => ({ str, dir: 'rtl', width, height: 10, transform: [10, 0, 0, 10, x, 700] });
  const items = [it('77', 0, 12), it(' ', 12, 3), it('ﺮ', 15, 5), it('ﻌ', 20, 5), it('ﺳ', 25, 5), it(' ', 30, 3), it('ض', 33, 5), it('ﺮ', 38, 5), it('ﻋ', 43, 5)];
  assert.equal(linesFromItems(items), 'عرض سعر 77');
  const mixed = [it('9,500', 0, 25), it('ﺮ', 100, 5), it('ﻌ', 105, 5), it('ﺳ', 110, 5)];
  assert.equal(linesFromItems(mixed), 'سعر | 9,500');            // columns stay apart, right one first
  const en = [it('Unit', 0, 20), it('price', 23, 25)];
  assert.equal(linesFromItems(en), 'Unit price');
});

test('Word: header, paragraphs and tables are read, deleted text is not', async () => {
  const r = await extractText(docx(['Scope of supply', [['Item', 'Qty'], ['Valve & seat', '4']]], { header: ['Northwind Cooling Ltd'], raw: '<w:p><w:del><w:r><w:delText>old price</w:delText></w:r></w:del></w:p>' }), 'a.docx');
  assert.equal(r.status, 'extracted');
  const t = r.units.map((u) => u.text).join('\n');
  assert.match(t, /^Northwind Cooling Ltd/); assert.match(t, /Valve & seat \| 4/); assert.doesNotMatch(t, /old price/);
  assert.equal((await extractText(docx([''], { media: true }), 'photo.docx')).status, 'needs_ocr');
});

test('Excel: every sheet is read with names, numbers, dates and calculated values', async () => {
  const r = await extractText(xlsx({ 'BOQ': [['Item', 'Qty', 'Price'], ['Fan coil', 12, { formula: 'B2*10', value: 120 }]], 'ملاحظات': [['Date', { date: 46368 }]] }), 'b.xlsx');
  assert.equal(r.status, 'extracted'); assert.equal(r.pages, 2);
  assert.match(r.units[0].text, /BOQ/); assert.match(r.units[0].text, /Fan coil \| 12 \| 120/);
  assert.match(r.units[1].text, /ملاحظات/); assert.match(r.units[1].text, /2026-12-12/);
});

test('other files: honest status, never a crash', async () => {
  assert.equal((await extractText(strToU8('%PDF-1.4 broken'), 'x.pdf')).status, 'failed');
  assert.equal((await extractText(new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]), 'x.docx')).status, 'failed');
  assert.equal((await extractText(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'x.jpg')).status, 'needs_ocr');
  assert.equal((await extractText(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), 'old.doc')).status, 'unsupported');
  assert.equal((await extractText(strToU8('AC1032 dwg'), 'plan.dwg')).status, 'unsupported');
  assert.match((await extractText(strToU8('ملاحظة بسيطة'), 'n.txt')).units[0].text, /ملاحظة/);
  assert.match((await extractText(new Uint8Array([0xda, 0xd1, 0xd6]), 'old.txt')).units[0].text, /عرض/);   // Windows-1256
});

test('search terms: spelling variants, the article and digits meet', () => {
  assert.equal(normalizeText('الإتّفاقيّة ٣٠'), 'الاتفاقيه 30');
  assert.deepEqual(searchTerms('الضاغط والتبريد'), searchTerms('ضاغط تبريد'));
  assert.deepEqual(searchTerms('شنو سعر'), ['سعر']);
});

test('dates: the document date is found, validity and delivery dates are not taken for it', () => {
  assert.equal(findDate('Quotation\nDate: 05/12/2026\nValid until 30/12/2026'), '2026-12-05');
  assert.equal(findDate('Valid until: 30/12/2026'), null);
  assert.equal(findDate('التاريخ: ٣/١١/٢٠٢٦'), '2026-11-03');
  assert.equal(findDate('بغداد 7 كانون الأول 2026'), '2026-12-07');
  assert.equal(findDate('December 9, 2026'), '2026-12-09');
  assert.equal(findDate('Offer_2026-11-20.pdf'), '2026-11-20');
  assert.equal(findDate('Tel 12/34/5678'), null);
});

test('revisions: read from names, not from refrigerants or voltages', () => {
  const rev = (s) => findRevision(s)?.rank ?? null;
  assert.equal(rev('Quotation Rev 2.pdf'), 2); assert.equal(rev('Quotation-R1.pdf'), 1); assert.equal(rev('offer_v3.xlsx'), 3);
  assert.equal(rev('عرض سعر مراجعة 2.pdf'), 2); assert.equal(rev('عرض تعديل ٣.pdf'), 3);
  assert.equal(rev('Chiller R32 220V.pdf'), null); assert.equal(rev('Unit R410A.pdf'), null); assert.equal(rev('offer.pdf'), null);
  assert.ok(rev('Q Rev A.pdf') < rev('Q Rev B.pdf')); assert.ok(rev('Q Rev B.pdf') < rev('Q Rev 0.pdf'));
});

test('grouping: revisions of one file share a key, different files do not', () => {
  assert.equal(groupKey('Quotation Q-77 Rev 1.pdf').key, groupKey('Q-77 quotation rev2 (1).docx').key);
  assert.equal(groupKey('عرض سعر التبريد 2026-12-01.pdf').key, groupKey('عرض سعر تبريد نهائي.pdf').key);
  assert.notEqual(groupKey('Quotation Q-77.pdf').key, groupKey('Quotation Q-78.pdf').key);
  assert.equal(groupKey('offer.pdf').generic, true); assert.equal(groupKey('Quotation Q-77.pdf').generic, false);
});

test('chunks keep their page and lose no text', () => {
  const long = Array.from({ length: 200 }, (_, i) => 'line ' + i + ' of the specification').join('\n');
  const chunks = chunkUnits([{ page: 1, text: 'short' }, { page: 2, text: long }]);
  assert.equal(chunks[0].page, 1); assert.ok(chunks.length > 3);
  assert.ok(chunks.every((c) => c.text.length <= 1500));
  for (let i = 0; i < 200; i++) assert.ok(chunks.some((c) => c.page === 2 && c.text.includes('line ' + i + ' of')), 'line ' + i);
  assert.ok(chunkUnits([{ page: 1, text: 'x'.repeat(5000) }]).every((c) => c.text.length <= 1500));
});

test('classification: whose offer it is, with evidence and a stated confidence', () => {
  const k = (fileName, text = '', sourcePath = '') => classify({ fileName, text, sourcePath });
  const sup = k('offer 55.pdf', 'Northwind Cooling Ltd\nTo: Al Bahrany Group\nPrice Offer No 55');
  assert.equal(sup.kind, 'supplier_offer'); assert.equal(sup.confidence, 'from_document'); assert.ok(sup.evidence.length);
  assert.equal(k('عرض.pdf', 'شركة نسيم الشمال\nالسادة مجموعة البحراني المحترمون\nعرض سعر').kind, 'supplier_offer');
  const our = k('Quotation.pdf', 'Al Bahrany Group\nQuotation\nTo: Blue Valley Stores');
  assert.equal(our.kind, 'our_quotation'); assert.equal(our.confidence, 'from_document');
  assert.equal(k('q.pdf', 'مجموعة البحراني\nعرض سعر\nالسادة مخازن الوادي الأزرق المحترمون').kind, 'our_quotation');
  const vague = k('quotation.pdf', 'Quotation for cold store');
  assert.equal(vague.kind, 'unknown'); assert.equal(vague.confidence, 'unverified'); assert.match(vague.evidence.join(' '), /issuer/);
  assert.equal(k('offer.pdf', '', 'Projects/Blue/Supplier offers/offer.pdf').kind, 'supplier_offer');
});

test('classification: contracts are signed only on evidence', () => {
  const k = (fileName, text = '') => classify({ fileName, text });
  assert.equal(k('Contract signed.pdf', 'Supply contract').kind, 'signed_contract');
  assert.equal(k('عقد موقّع.pdf').kind, 'signed_contract');
  assert.equal(k('عقد موقع المشروع.pdf').kind, 'draft_contract');       // "site", not "signed"
  assert.equal(k('Contract unsigned.pdf').kind, 'draft_contract');
  const plain = k('Contract.docx', 'Contract\nSignature: ______');
  assert.equal(plain.kind, 'draft_contract'); assert.equal(plain.confidence, 'unverified');
});

test('classification: the other kinds', () => {
  const k = (fileName, text = '') => classify({ fileName, text }).kind;
  assert.equal(k('BOQ cooling.xlsx'), 'boq'); assert.equal(k('جدول الكميات.xlsx'), 'boq');
  assert.equal(k('Technical specification.pdf'), 'spec'); assert.equal(k('A-101.dwg'), 'drawing');
  assert.equal(k('Site report.docx'), 'report'); assert.equal(k('IMG_2231.jpg'), 'unknown');
});

// Found with real files written by LibreOffice and Chromium.
test('PDF: joined lam-alef that comes out swapped is repaired, and search tolerates the rest', () => {
  const it = (str, x, width) => ({ str, dir: 'rtl', width, height: 10, transform: [10, 0, 0, 10, x, 700] });
  assert.equal(linesFromItems([it('السادة مخازن الوادي األزرق واالتفاقية', 0, 200)]), 'السادة مخازن الوادي الأزرق والاتفاقية');
  assert.deepEqual(searchTerms('دوالر ثالجات'), searchTerms('دولار ثلاجات'));   // swapped inside a word: cannot be told apart, so both meet
});

test('PDF: numbers in neighbouring table cells do not merge', () => {
  const it = (str, x, width) => ({ str, dir: 'ltr', width, height: 10, transform: [10, 0, 0, 10, x, 700] });
  assert.equal(linesFromItems([it('دولار', 21, 23), it(' ', 44, 4), it('9,500', 48, 30), it('4', 83, 7), it('ضاغط', 95, 25)]), 'ضاغط 4 | 9,500 دولار');
});

test('Excel: a formula with no saved result is left out, not read as zero', async () => {
  const r = await extractText(xlsx({ S: [['Total', { formula: 'B2*2', value: '' }]] }), 'a.xlsx');
  assert.equal(r.units[0].text, 'S\nTotal');
});

test('classification: a slogan beside our name does not turn our quotation into a supplier offer', () => {
  const r = classify({ fileName: 'Quotation.pdf', text: 'Al Bahrany Group, committed to quality\nClient focus\nQuotation\nTo: Blue Valley Stores' });
  assert.equal(r.kind, 'our_quotation');
  assert.equal(classify({ fileName: 'Quotation.pdf', text: 'Northwind\nQuotation\nTo:\nAl Bahrany Group' }).kind, 'supplier_offer');
});

// Found while loading real files; the texts here are invented.
test('classification: a request for prices is not a quotation', () => {
  const k = (fileName, text = '') => classify({ fileName, text }).kind;
  assert.equal(k('Tower_RFQ.pdf', 'Al Bahrany Group\nRequest for quotation\nOne pump'), 'price_request');
  assert.equal(k('Tower.pdf', 'MANUFACTURING / QUOTATION REQUEST\nTo: Pump Manufacturer\nAl Bahrany Group'), 'price_request');
  assert.equal(k('lifts.pdf', 'السادة شركات المصاعد المحترمين\nطلب عرض سعر لتجهيز مصعد\nمجموعة البحراني'), 'price_request');
  assert.equal(k('Q-9.pdf', 'Al Bahrany Group\nQuotation Q-9\nRef: your RFQ 12\nTo: Blue Valley'), 'our_quotation');
  // A supplier that answers on our own request form: the file name says what it is.
  assert.equal(k('NORTHWIND PUMPS QUOTE-1.pdf', 'Northwind Ltd.\nTerms\nREQUEST FOR QUOTATION (RFQ)\nPump 9 USD'), 'supplier_offer');
});

test('classification: an offer that never names us and names another company is a supplier offer, as an inference', () => {
  const k = (fileName, text) => classify({ fileName, text });
  for (const text of ['NORTHWIND LİFT SANAYİ LİMİTED ŞİRKETİ\nProforma Invoice', 'شركـــة نسيم الشمال للتبريد\nعرض فني / تجاري\nالى: الحاج سالم', 'Cooling Tower Offer\nPrepared by Northwind for Air Conditioning']) {
    const r = k('x.pdf', text); assert.equal(r.kind, 'supplier_offer', text); assert.equal(r.confidence, 'inferred');
  }
  assert.equal(k('x.pdf', 'Quotation\nTo: Blue Valley Company').kind, 'unknown');                       // only the client is named
  assert.equal(k('offer AlBahrany.pdf', 'Northwind Ltd\nQuotation').kind, 'unknown');                    // our name in the file name: unclear
  const sister = k('378.pdf', 'سـمـا الابـراج الهندسي\nعرض تجهيز وتشغيل مصعد');
  assert.equal(sister.kind, 'our_quotation'); assert.equal(sister.confidence, 'unverified');
  assert.equal(k('379.pdf', 'سـمـا الابـراج الهندسي\nإلى/ شركة البحراني كروب\nعرض تجهيز وتشغيل مصعد').kind, 'supplier_offer');
});

test('classification: drawing sheets by name, calculations, and drawings only mentioned in a sentence', () => {
  const k = (fileName, text = '') => classify({ fileName, text }).kind;
  for (const n of ['House ELEC-GF POWER LAYOUT.pdf', 'House ELEC-LEGEND.pdf', 'House ELEC-01-Model9.pdf', 'M-03_refrigerant_schematics_revB.pdf', 'Blue_HVAC_R5_Plan.png', 'House-SITE PLAN.pdf']) assert.equal(k(n), 'drawing', n);
  assert.notEqual(k('Business plan.pdf'), 'drawing');
  assert.equal(k('حساب_الأحمال_مخزن.pdf'), 'report'); assert.equal(k('المذكرة_الحسابية.pdf'), 'report');
  assert.equal(k('calcs.xlsx', 'README\nHouse - calculation workbook\nPrepared from the electrical drawing set and the data given by the owner of the building.'), 'report');
  assert.equal(k('briefing.pdf', 'Update\nOn 8 December we sent the drawings and the list of quantities to the factory in Italy for review'), 'unknown');
  assert.equal(k('list.pdf', 'جدول كميات ومواصفات منظومة التكييف وسحب الرطوبة لمسبح مدرسة الوادي الأزرق\nملاحظة عامة'), 'boq');   // a long title
  assert.equal(k('update.pdf', 'مستجدات المصنع\n8 كانون الأول: أرسلنا الملفات وجدول الكميات إلى المصنع في إيطاليا لغرض الدراسة والتسعير'), 'unknown');
});

test('PDF: text with unreadable letters is kept for its numbers but waits for OCR', async () => {
  const r = await extractText(new TextEncoder().encode('Pump 45 kW \u0012\u001a\u0010 9000 USD \u0015\u0013 total'), 'x.txt');
  assert.equal(r.status, 'needs_ocr'); assert.match(r.units[0].text, /9000 USD/); assert.match(r.note, /letters/);
});

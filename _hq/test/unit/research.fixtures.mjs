// One invented research record, used by the sandbox script's tests and by the Worker's.
export const RECORD = {
  question: 'ما كفاءة المبرد التجريبي؟', language: 'ar', as_of: '2026-12-20',
  answer: 'الكفاءة المعلنة 5.2 حسب المصنع.',
  sources: [
    { id: 'S1', title: 'Test chiller data sheet', publisher: 'Invented Maker', url: 'https://maker.example.com/sheet', published: '2025-03', accessed: '2026-12-20' },
    { id: 'S2', title: 'Climate note', publisher: 'Invented Institute', url: 'https://climate.example.org/note', published: null, accessed: '2026-12-20' },
  ],
  statements: [
    { id: 'F1', section: 'الكفاءة', kind: 'fact', text: 'المعامل المعلن 5.2 عند 35 درجة', evidence: [{ source: 'S1', quote: 'a declared COP of 5.2 at 35 °C ambient' }] },
    { id: 'F2', section: 'المناخ', kind: 'fact', text: 'أدنى درجة مسجلة -15', evidence: [{ source: 'S2', quote: 'the lowest recorded temperature was −15 °C' }] },
    { id: 'I1', section: 'المناخ', kind: 'inference', text: 'الكفاءة الصيفية أقل من المعلنة', from: ['F1', 'F2'], basis: 'الحرارة أعلى من شرط القياس' },
    { id: 'A1', section: 'المناخ', kind: 'assumption', text: 'ساعات التشغيل 3000 بالسنة', basis: 'لم نجد قياساً' },
  ],
  gaps: ['سعر الوحدة غير منشور'],
};
/** [what is wrong, how to break the record, what the message must name] */
export const BROKEN = [
  ['a fact without evidence', (r) => { r.statements[0].evidence = []; }, 'F1'],
  ['evidence from a source that is not listed', (r) => { r.statements[0].evidence[0].source = 'S9'; }, 'S9'],
  ['a quote too short to prove anything', (r) => { r.statements[0].evidence[0].quote = 'COP 5.2'; }, 'F1'],
  ['a figure the quote does not contain', (r) => { r.statements[0].text = 'المعامل المعلن 5.8'; }, '5.8'],
  ['a lost minus sign', (r) => { r.statements[1].text = 'أدنى درجة مسجلة 15'; }, 'F2'],
  ['an inference that rests on nothing', (r) => { r.statements[2].from = []; }, 'I1'],
  ['an assumption without its reason', (r) => { r.statements[3].basis = ''; }, 'A1'],
  ['an unknown kind', (r) => { r.statements[3].kind = 'opinion'; }, 'A1'],
  ['the same id twice', (r) => { r.statements[1].id = 'F1'; }, 'F1'],
  ['a source without the day it was read', (r) => { r.sources[0].accessed = null; }, 'S1'],
  ['a missing publication date that is not said', (r) => { delete r.sources[0].published; }, 'S1'],
  ['an address that is not a web page', (r) => { r.sources[1].url = 'http://127.0.0.1/note'; }, 'S2'],
  ['a source nothing uses', (r) => { r.sources.push({ ...r.sources[0], id: 'S3', url: 'https://unused.example.com/' }); }, 'S3'],
  ['more evidence than anyone would check', (r) => { r.statements[0].evidence = Array(20).fill(r.statements[0].evidence[0]); }, 'F1'],
  ['no gaps list', (r) => { delete r.gaps; }, 'gaps'],
];
export const broken = (change) => { const r = structuredClone(RECORD); change(r); return r; };
export const PAGES = {
  'https://maker.example.com/sheet': '<html><head><style>.a{}</style><script>var x = "a declared COP of 9.9"</script></head><body><p>It has a declared <b>COP</b> of&nbsp;5.2 at 35&#160;&deg;C ambient.</p></body></html>',
  'https://climate.example.org/note': '<p>In winter the lowest recorded temperature was &minus;15 °C.</p>',
};

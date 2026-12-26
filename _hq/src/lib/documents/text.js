// Text rules for documents: normalising Arabic and Latin text, search terms, dates, revisions,
// file-name grouping and chunking. Pure functions, no I/O.

/** Folds spelling variants so the same word written two ways is one word. For matching, never for display. */
export function normalizeText(s) {
  return String(s || '').normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/[ىی]/g, 'ي').replace(/ة/g, 'ه').replace(/ک/g, 'ك')
    .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6F0)
    .replace(/(\d)[,٬](?=\d{3}(?!\d))/g, '$1')
    .toLowerCase();
}

const STOP = new Set(('the of and for in on at to by is are was what which our with from this that '
  + 'في من على عن الى ما هل هو هي هذا هذه ذلك التي الذي مع او ان شنو شكد وين يا كم ماهو ماهي').split(' ').map(normalizeText));

const stripArticle = (w) => { const m = w.match(/^(?:[وبكف]ال|لل|ال)(\p{L}{3,})$/u); return m ? m[1] : w; };
const tokens = (s) => normalizeText(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stripArticle);

// PDFs often give "لا" as "ال" (ثلاجة, ثالجة). In the index both spellings are one.
const foldLamAlef = (w) => w.replace(/لا/g, 'ال');
/** The words of a text as they are stored in the search index. */
export const indexText = (s) => tokens(s).map(foldLamAlef).join(' ');
/** The words of a question worth searching for, once each. */
export const searchTerms = (s) => [...new Set(tokens(s).filter((w) => (w.length > 1 || /\d/.test(w)) && !STOP.has(w)).map(foldLamAlef))];

const MONTHS = [['jan', 'كانون الثاني', 'يناير'], ['feb', 'شباط', 'فبراير'], ['mar', 'اذار', 'مارس'], ['apr', 'نيسان', 'ابريل'], ['may', 'ايار', 'مايو'],
  ['jun', 'حزيران', 'يونيو'], ['jul', 'تموز', 'يوليو'], ['aug', 'اب', 'اغسطس'], ['sep', 'ايلول', 'سبتمبر'], ['oct', 'تشرين الاول', 'اكتوبر'],
  ['nov', 'تشرين الثاني', 'نوفمبر'], ['dec', 'كانون الاول', 'ديسمبر']];
const EN = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
const AR = MONTHS.flatMap((m) => m.slice(1)).join('|');
const monthNo = (w) => MONTHS.findIndex((m) => w.startsWith(m[0]) || m.includes(w)) + 1;
const DATE = new RegExp([
  '(?<!\\d)(20\\d\\d)[-/._](\\d{1,2})[-/._](\\d{1,2})(?!\\d)',
  '(?<!\\d)(\\d{1,2})\\s?[-/._]\\s?(\\d{1,2})\\s?[-/._]\\s?(20\\d\\d)(?!\\d)',
  `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-_./,]*(${EN}|${AR})[\\s\\-_./,]*(20\\d\\d)(?!\\d)`,
  `(?<![a-z])(${EN})\\.?[\\s\\-_]*(\\d{1,2})(?:st|nd|rd|th)?[\\s,\\-_]+(20\\d\\d)(?!\\d)`].join('|'), 'g');

function iso(y, m, d) {
  [y, m, d] = [Number(y), Number(m), Number(d)];
  const t = new Date(Date.UTC(y, m - 1, d));
  return m >= 1 && m <= 12 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}
const toIso = (g) => (g[1] ? iso(g[1], g[2], g[3])
  : g[4] ? iso(g[6], g[5], g[4]) || iso(g[6], g[4], g[5])        // day first, as written in Iraq
    : g[7] ? iso(g[9], monthNo(g[8]), g[7]) : iso(g[12], monthNo(g[10]), g[11]));

/** The date a document carries: a labelled one first, else one near its top. Validity and delivery dates never count. */
export function findDate(text) {
  const t = normalizeText(String(text || '').slice(0, 6000));
  let top = null;
  for (const g of t.matchAll(DATE)) {
    const value = toIso(g);
    if (!value) continue;
    const before = t.slice(Math.max(0, g.index - 40), g.index).split('\n').pop();
    if (/valid|until|expir|deliver|before|صالح|صلاحيه|لغايه|حتي|نافذ|تسليم|انتهاء/.test(before)) continue;
    if (/(?:date|dated|تاريخ)[^\d]*$/.test(before)) return value;
    if (!top && g.index < 600) top = value;
  }
  return top;
}

const REVISIONS = [
  /(?<![a-z])rev(?:ision|\.)?[\s._#:-]*(\d{1,2})(?!\d)/,
  /(?<![a-z])rev(?:ision|\.)?[\s._#:-]+([a-z])(?![a-z0-9])/,
  /(?<!\p{L})(?:ال)?(?:مراجعه|تعديل|نسخه|اصدار)\s*(?:رقم)?[\s._:-]*(\d{1,2})(?!\d)/u,
];
const NAME_REVISIONS = [...REVISIONS, /(?<![a-z])ver(?:sion|\.)?[\s._-]*(\d{1,2})(?!\d)/, /(?<![a-z0-9])v\.?(\d{1,2})(?![\da-z])/, /(?<![a-z0-9])r0?(\d)(?![\da-z])/];

/** Revision written in a file name (or, with inText, in a document's heading): {rank, label} or null. */
export function findRevision(s, { inText = false } = {}) {
  const t = normalizeText(s);
  for (const re of inText ? REVISIONS : NAME_REVISIONS) {
    const v = t.match(re)?.[1];
    // Letters are used before numbers (Rev A, Rev B, then Rev 0).
    if (v) return /\d/.test(v) ? { rank: Number(v), label: 'Rev ' + Number(v) } : { rank: v.charCodeAt(0) - 123, label: 'Rev ' + v.toUpperCase() };
  }
  return null;
}

export const baseName = (name) => String(name || '').replace(/\.[a-z0-9]{1,5}$/i, '');
const NOISE = new Set(('final copy draft signed unsigned revised latest new updated نهائي نهائيه نسخه معدل معدله مسوده موقع اخير اخيره جديد جديده').split(' ').map((w) => indexText(w)));
const GENERIC = new Set(('quotation quote offer price proposal proforma boq bill quantities contract agreement specification specifications spec report drawing scan document file '
  + 'عرض سعر اسعار عقد اتفاقيه جدول كميات مواصفات تقرير مخطط ملف مشروع project').split(' ').map((w) => indexText(w)));

/** What stays of a file name when revision, date and filler words are gone. generic: nothing specific is left. */
export function groupKey(fileName, projectName = '') {
  let t = normalizeText(baseName(fileName)).replace(DATE, ' ').replace(/\(\d+\)/g, ' ');
  for (const re of NAME_REVISIONS) t = t.replace(re, ' ');
  const project = new Set(searchTerms(projectName));
  const words = searchTerms(t).filter((w) => !NOISE.has(w) && !GENERIC.has(w) && !project.has(w)).sort();
  return { key: words.join(' ') || 'generic', generic: !words.length };
}

const CHUNK = 1200;
const OVERLAP = 200;
/** Splits page or sheet texts into passages. A short last line is repeated at the start of the next passage. */
export function chunkUnits(units) {
  const out = [];
  for (const u of units) {
    let cur = [];
    let size = 0;
    const flush = () => { if (size) out.push({ page: u.page ?? null, text: cur.join('\n') }); };
    for (const line of u.text.split('\n').flatMap((l) => (l.length > CHUNK ? l.match(new RegExp(`[^]{1,${CHUNK}}`, 'g')) : [l]))) {
      if (size && size + line.length > CHUNK) {
        flush();
        const last = cur[cur.length - 1];
        cur = last.length <= OVERLAP ? [last] : [];
        size = cur.length ? last.length + 1 : 0;
      }
      cur.push(line); size += line.length + 1;
    }
    flush();
  }
  return out.filter((c) => c.text.trim());
}

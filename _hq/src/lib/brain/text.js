// Arabic-aware text helpers. No rules about the business live here.

const DIGITS = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';
const FOLD = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ئ': 'ي', 'ؤ': 'و', 'ة': 'ه', 'گ': 'ك', 'ک': 'ك', 'ی': 'ي', 'چ': 'ج', 'پ': 'ب', 'ڤ': 'ف' };

/** Text without diacritics and stretching, spaces tidied. Keeps the original letters. */
export const clean = (s) => String(s || '').normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0640\u200B-\u200F\u202A-\u202E]/g, '').replace(/[ \t\u00A0]+/g, ' ').trim();

/** Spelling-insensitive form of clean text. Same length as its input, so positions match. */
export function fold(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const d = DIGITS.indexOf(c);
    const low = c.toLowerCase();
    out += d >= 0 ? String(d % 10) : FOLD[c] || (low.length === 1 ? low : c);
  }
  return out;
}
export const norm = (s) => fold(clean(s));

/** Sentences and comma-separated parts. A comma or point between digits is part of the number. */
export const clauses = (s) => s.split(/[!؟?؛;\n]+|[.,،](?!\d)/).map((x) => x.trim()).filter(Boolean);

export const words = (s) => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

const STOP = new Set(['شنو', 'شكد', 'منو', 'وين', 'شوكت', 'ليش', 'شلون', 'هل', 'بخصوص', 'عن', 'علي', 'في', 'من', 'الي', 'مع', 'هذا', 'هذه', 'هاي', 'اللي', 'التي', 'الذي', 'هو', 'هي', 'كان', 'مال', 'ما', 'لا', 'او', 'ان', 'انه', 'كم', 'the', 'is', 'what', 'of', 'a', 'an', 'to', 'for', 'how', 'our', 'and']);
export const contentWords = (s) => words(s).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)).map((w) => (w.startsWith('ال') && w.length > 4 ? w.slice(2) : w));
/** The words of a question worth searching for, in their original spelling. */
export const searchTerms = (s) => clean(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(fold(w))).join(' ');

// 166.745,00 as European suppliers write it. Only this full form is certain: 20.670 alone may be a decimal.
const EURO = /^\d{1,3}(?:(?:\.\d{3})+,\d{2}|,00)$/;
const AMOUNT = String.raw`(?:\d{1,3}(?:(?:\.\d{3})+,\d{2}|,00)(?![\d,.]\d|\d)|\d+(?:,\d{3})*(?:\.\d+)?)`;
// A number stands alone or directly after a joined particle: بـ2,500 is 2500.
const NUMBER = new RegExp(String.raw`(?<![\p{L}\p{N}_.])${AMOUNT}|(?<=(?<![\p{L}\p{N}])(?:[وف]?[بلك]|و)ـ*)${AMOUNT}`, 'gu');
/** Numbers in a text as canonical strings with their positions. Digits inside ids are not numbers. */
export function numbers(s) {
  const t = norm(s).replace(/٬/g, ',').replace(/٫/g, '.');
  const out = [];
  for (const m of t.matchAll(NUMBER)) out.push({ value: String(Number(m[0].replace(EURO, (x) => x.replace(/\./g, '').replace(',', '.')).replace(/,/g, ''))), start: m.index, end: m.index + m[0].length, text: t });
  return out;
}

const MONEY = /^\s*(?:%|٪|\$|€|دولار|دينار|يورو|مليون|مليار|الف|usd|iqd|eur|percent|بالميه)/;
export const isMoney = (n) => MONEY.test(n.text.slice(n.end)) || /(?:[$€]|(?:usd|iqd|eur))\s*$/.test(n.text.slice(0, n.start));
/** The figures of a date or a time. They may name the day or the hour, but they support no amount and no quantity. */
export const nowFigures = (now) => new Set(numbers(String(now || '').replace('T', ' ')).map((n) => n.value));
const WEEKDAYS = ['الأحد Sunday', 'الاثنين Monday', 'الثلاثاء Tuesday', 'الأربعاء Wednesday', 'الخميس Thursday', 'الجمعة Friday', 'السبت Saturday'];
/** Today and the days after it, so that "on Tuesday" is looked up and never reckoned or asked about: [{ name, date }]. */
export function comingDays(now, count = 14) {
  const from = Date.parse(`${String(now || '').slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(from) ? [] : Array.from({ length: count }, (_, i) => new Date(from + i * 864e5)).map((d) => ({ name: WEEKDAYS[d.getUTCDay()], date: d.toISOString().slice(0, 10) }));
}
/** Figures in a reply that appear in none of the supporting texts. List markers and small counts are not figures. */
export function unsupportedNumbers(reply, supported, { moneyOnly = false, now = '' } = {}) {
  const clock = nowFigures(now);
  return numbers(reply).filter((n) => {
    if (supported.has(n.value) || (clock.has(n.value) && !isMoney(n))) return false;
    if (moneyOnly) return isMoney(n);
    if (/(?:^|\n)\s*$/.test(n.text.slice(0, n.start)) && /^\s*[.)-]/.test(n.text.slice(n.end))) return false;
    return !(Number(n.value) < 10 && Number.isInteger(Number(n.value)) && !isMoney(n));
  }).map((n) => n.value);
}

const ARABIC = /[\u0621-\u064A\u0671-\u06D3]/;
const latinWords = (s) => (String(s || '').match(/\p{Script=Latin}{2,}/gu) || []).length;
/** 'ar' for text with Arabic letters, 'other' for a sentence in Latin letters, null when it is too short to tell. */
export const languageOf = (s) => (ARABIC.test(s || '') ? 'ar' : latinWords(s) >= 4 ? 'other' : null);
/** Words, and none of them Arabic. */
export const noArabic = (s) => !ARABIC.test(s || '') && latinWords(s) >= 2;
export const namesLanguage = (s) => /english|arabic|انكليزي|انجليزي|عربي|كردي|تركي|فارسي|ترجم|translat/.test(norm(s));

/** E-mail addresses in a text, lower case, each once. */
export const addresses = (s) => [...new Set((String(s || '').match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || []).map((a) => a.toLowerCase()))];

/** + - * / and brackets, worked out by code. Throws on anything else. */
export function calculate(expression) {
  const src = norm(expression).replace(/,/g, '').replace(/×/g, '*').replace(/÷/g, '/');
  const tok = src.match(/\d+(?:\.\d+)?|[-+*/()]/g) || [];
  if (!tok.length || tok.join('') !== src.replace(/\s+/g, '') || tok.length > 200) throw new Error('bad expression');
  let i = 0;
  const atom = () => {
    const t = tok[i++];
    if (t === '-') return -atom();
    if (t === '(') { const v = sum(); if (tok[i++] !== ')') throw new Error('bad expression'); return v; }
    if (t === undefined || !/^\d/.test(t)) throw new Error('bad expression');
    return Number(t);
  };
  const product = () => { let v = atom(); while (tok[i] === '*' || tok[i] === '/') v = tok[i++] === '*' ? v * atom() : v / atom(); return v; };
  const sum = () => { let v = product(); while (tok[i] === '+' || tok[i] === '-') v = tok[i++] === '+' ? v + product() : v - product(); return v; };
  const v = sum();
  if (i !== tok.length || !Number.isFinite(v)) throw new Error('bad expression');
  return Math.round(v * 1e4) / 1e4;
}

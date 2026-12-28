// Units, currencies and the fields a figure can belong to. Conversions are exact factors only: a conversion that needs
// rounding or an assumption is not in the table, and currencies are never converted.
import { norm, numbers } from './text.js';

const L = '(?![\\p{L}\\p{N}])';
// [name, family, factor to the family's base unit, how it is written (folded)]
const UNITS = [
  ['kW', 'power', 1000, `(?:كيلو ?واط|ك\\.?و|kw)`], ['MW', 'power', 1e6, `(?:مي[غكج]ا ?واط|mw)`], ['W', 'power', 1, `(?:واط|watts?|w)`],
  ['m3/h', 'flow', 1, `(?:m3/h|m³/h|م3/ساعه|متر مكعب (?:ب|في )?(?:ال)?ساعه)`], ['L/s', 'flow', 3.6, `(?:l/s|لتر/ثانيه|لتر (?:ب|في )?(?:ال)?ثانيه)`],
  ['kPa', 'pressure', 1000, `(?:kpa|كيلو ?باسكال)`], ['Pa', 'pressure', 1, `(?:pa|باسكال)`], ['bar', 'pressure', 1e5, `(?:bar|بار)`],
  ['m2', 'area', 1, `(?:m2|m²|م2|متر مربع)`], ['m3', 'volume', 1000, `(?:m3|m³|م3|متر مكعب)`], ['L', 'volume', 1, `(?:liters?|litres?|لتر|l)`],
  ['mm', 'length', 1, `(?:mm|ملم|مليمتر)`], ['cm', 'length', 10, `(?:cm|سم|سنتيمتر)`], ['m', 'length', 1000, `(?:meters?|metres?|متر|م|m)`],
  ['kg', 'mass', 1, `(?:kg|كغم|كيلو ?غرام|كيلو ?جرام)`],
  ['TR', 'cooling', 1, `(?:tr|rt|طن تبريد(?:ي)?|tons? of refrigeration)`], ['ton', 'ton', 1, `(?:tons?|طن)`],
  ['year', 'months', 12, `(?:years?|سنه|سنين|سنوات|سنتين|عام|اعوام)`], ['month', 'months', 1, `(?:months?|شهر|اشهر|شهور)`],
  ['week', 'days', 7, `(?:weeks?|اسبوع|اسابيع)`], ['day', 'days', 1, `(?:days?|يوم|ايام)`],
  ['%', 'percent', 1, `(?:%|٪|percent|بالميه|بالمئه)`],
].map(([name, family, factor, re]) => ({ name, family, factor, re: new RegExp(`^\\s*${re}${L}`, 'u') }));
export const unitNamed = (name) => UNITS.find((u) => u.name.toLowerCase() === String(name || '').trim().toLowerCase()) || UNITS.find((u) => u.re.test(norm(name || ''))) || null;
/** The unit written right after a figure (from numbers()), or null. */
export const unitOf = (n) => UNITS.find((u) => u.re.test(n.text.slice(n.end))) || null;

const CURRENCY = [['USD', '(?:\\$|us ?\\$|usd|دولار(?:ات)?|dollars?)'], ['EUR', '(?:€|eur|يورو|euros?)'], ['IQD', '(?:iqd|دينار|دنانير|د\\.ع|dinars?)']]
  .map(([name, re]) => ({ name, after: new RegExp(`^\\s*(?:الف|مليون|مليار)?\\s*${re}(?!\\p{L})`, 'u'), before: new RegExp(`(?<!\\p{L})${re}\\s*$`, 'u'), any: new RegExp(`(?<!\\p{L})${re}(?!\\p{L})`, 'u') }));
export const currencyOf = (n) => (CURRENCY.find((c) => c.after.test(n.text.slice(n.end))) || CURRENCY.find((c) => c.before.test(n.text.slice(0, n.start))))?.name || null;
/** Every currency named in a text. */
export const currenciesIn = (text) => { const t = norm(text); return CURRENCY.filter((c) => c.any.test(t)).map((c) => c.name); };

const SCALE = [[/^\s*(?:الف|thousand|k)(?!\p{L})/u, 1e3], [/^\s*(?:مليون|million)(?!\p{L})/u, 1e6], [/^\s*(?:مليار|billion)(?!\p{L})/u, 1e9]];
/** The value a figure stands for: "12.5 ألف" is 12500. */
export const fullValue = (n) => { const s = SCALE.find(([re]) => re.test(n.text.slice(n.end))); return s ? String(Math.round(Number(n.value) * s[1] * 1e6) / 1e6) : n.value; };

const tidy = (x) => Math.round(x * 1e9) / 1e9;
/** value in `from`, written in `to`. Throws when the two do not measure the same thing. */
export function convert(value, from, to) {
  const a = unitNamed(from), b = unitNamed(to);
  if (!a || !b || a.family !== b.family || !Number.isFinite(value)) throw new Error('bad conversion');
  return { result: tidy((value * a.factor) / b.factor), from: a.name, to: b.name };
}

/** What a figure says. [name, how the reader is told, words (folded)]. */
const FIELDS = [
  ['count', 'العدد', 'عدد|العدد|qty|quantity|count|number of'], ['power', 'القدرة', 'قدره|power'], ['capacity', 'السعة', 'سعه|capacity'],
  ['price', 'السعر', 'سعر|اسعار|سعرنا|مجموع|اجمالي|مبلغ|كلفه|قيمه|price|total|amount|cost'], ['warranty', 'الضمان', 'ضمان|كفاله|warranty|guarantee'],
  ['delivery', 'مدة التسليم', 'تسليم|delivery|lead time'], ['payment', 'الدفعات', 'دفعه|دفعات|payment|advance'], ['pressure', 'الضغط', 'ضغط|رفع|هيد|pressure|head'],
  ['flow', 'التصريف', 'تصريف|جريان|تدفق|flow'], ['temperature', 'درجة الحرارة', 'حراره|temperature'],
].map(([name, label, re]) => ({ name, label, re: new RegExp(`(?<!\\p{L})(?:و|ب|ل)?(?:ال|لل)?(?:${re})(?!\\p{L})`, 'gu') }));
export const fieldLabel = (name) => FIELDS.find((f) => f.name === name)?.label || null;
/** The field words of a folded text with their positions. */
export const fieldsIn = (t) => FIELDS.flatMap((f) => [...t.matchAll(f.re)].map((m) => ({ name: f.name, at: m.index })));
/** The field a figure belongs to: the nearest one named before it, else the first after it in the same clause. */
export function fieldOf(n) {
  const from = Math.max(...['،', '؛', ';', '\n', '|', '. '].map((c) => n.text.lastIndexOf(c, n.start - 1))) + 1;
  const tail = n.text.slice(n.end), stop = tail.search(/[،؛;\n|]|\.\s/);
  const before = fieldsIn(n.text.slice(from, n.start)).sort((a, b) => b.at - a.at)[0];
  return before?.name || fieldsIn(tail.slice(0, stop < 0 ? 40 : Math.min(stop, 40))).sort((a, b) => a.at - b.at)[0]?.name || null;
}
export { numbers };

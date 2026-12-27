// Checks a reply claim by claim against what was really read in this turn. A figure is right only together with what it
// says: its currency, its unit, whose offer it is, which version, and which field. Finding the same number somewhere is
// not enough. What the person said is a hypothesis or an input to a calculation, never evidence.
import { norm, clean, numbers, isMoney, nowFigures, comingDays } from './text.js';
import { unitOf, currencyOf, currenciesIn, fullValue, fieldOf, fieldsIn, fieldLabel } from './units.js';

/** Sentences of a reply with the line each stands on. A point between digits does not end one. */
export function sentences(reply) {
  return String(reply || '').split('\n').flatMap((line, i) => (line.match(/(?:[^.؟?!؛]|\.(?=[\d٠-٩]|\p{L}))+[.؟?!؛]*\s*/gu) || [line]).map((text) => ({ line: i, text })));
}

const OURS = /(?<!\p{L})(?:و|ب|ل|من|عن)?(?:عرضنا|عروضنا|سعرنا|اسعارنا|قدمنا\p{L}*|our (?:offer|quotation|price))(?!\p{L})/gu;
const THEIRS = /(?<!\p{L})(?:و|ب|ل)?(?:ال|لل)?(?:مورد|مجهز|موردين|مجهزين|suppliers?(?:'s)?)(?!\p{L})/gu;
const LATEST = /(?<!\p{L})(?:ال)?(?:اخر|احدث|حالي|حاليه|latest|current|newest)(?!\p{L})/u;
const SAID = /(?<!\p{L})(?:ذكرت|كتبت|تقول|تكول|كلت|قلت|تتوقع|توقعت|سالت|طلبت|طلبك|كلامك|سوالك|تقصد|تقصدين|اذا|لو|افترض|علي فرض|you (?:said|asked|wrote)|if|assuming)(?:ي|ين|ه|ها|يه|لي)?(?!\p{L})/u;
const DENIED_BEFORE = /(?<!\p{L})(?:و)?(?:مو|مش|ليس|ليست|not|بدل|غير)\s+(?:[^\s\d]+\s+){0,2}$/u;
const DENIED_AFTER = /^\s*(?:\p{L}+\s+){0,3}(?:غلط|خطا|مو صح|مو صحيح|غير صحيح|ما موجود|ما مذكور|wrong|incorrect)(?!\p{L})/u;
/** Counts of the answer's own parts, not of anything in a document. */
const OWN_PARTS = /^\s*(?:ال)?(?:نقاط|نقطه|ملاحظات|ملاحظه|بنود|خطوات|خطوه|اسباب|خيارات|اقسام|اجزاء|ملفات|ملف|عروض|نسخ|نسخه|مستندات|مستند|صفحات|جهات|احتمالات|points?|steps?|options?|files?|items?|reasons?)(?!\p{L})/u;
const OWN_PLACE = /(?<!\p{L})(?:نقطه|خطوه|خيار|رقم|اولا|step|point|option)\s*$/u;
/** The place a statement was taken from, "(page 1, clause 2)": it says where, not how much, whatever the sentence is about. */
const PLACE = /(?<![\p{L}\d])(?:و|ب|بال|ال)?(صفحه|الصفحه|ص|page|p\.?|بند|البند|فقره|الفقره|ماده|الماده|clause|section|item)\s*(?:\d+\s*(?:و|,|،|-|and)\s*)*$/u, PAGE = /صفحه|^ص$|^p/;
const MONTH = /^\s*(?:كانون|شباط|اذار|نيسان|ايار|حزيران|تموز|اب|ايلول|تشرين|يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر|الصبح|صباحا|الظهر|العصر|المغرب|مساء|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/u;
const NOUN = /^\s*(?:x\s*)?\p{L}{3,}/u;
const DATE = /(?<!\d)(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4}|\d{1,2}:\d{2})(?!\d)/g;

const lastBefore = (t, re, at) => { let hit = null; for (const m of t.matchAll(re)) if (m.index < at || hit === null) hit = m.index; return hit; };
/** "... and the offer of ACME": an offer named by its owner, after ours was spoken of. */
const NAMED_OFFER = /(?<!\p{L})(?:و|ب|ل)?(?:عرض|offer (?:of|from))\s+([\p{L}\p{N}][\p{L}\p{N}&.'-]*)/gu, PLAIN_OFFER = /^(?:سعر|اسعار|رقم|خاص|جديد|قديم|سابق|واحد|ثاني|اخر|رسمي|مبدئي|فني|تجاري|ال?بحراني)/u;
const BEFORE_THAT = /(?<!\p{L})(?:و|ب|ال|بال|وال)*(?:سابق|سابقه|قديم|قديمه|كان|كانت|جان|جانت|previous|old|earlier|was)(?!\p{L})/gu, FROM = /(?<!\p{L})(?:من|from)\s*(?:usd|eur|iqd|[$€])?\s*$/u;
/** Whether the words before a figure call it the latest, and nothing nearer says it is the one before. */
function calledLatest(n) {
  const before = n.text.slice(0, n.start), all = (re) => [...before.matchAll(re)].map((m) => m.index), at = all(new RegExp(LATEST, 'gu')).pop();
  return at !== undefined && !(all(BEFORE_THAT).pop() > at) && !FROM.test(before);
}
function partyOf(n, items = []) {
  const a = lastBefore(n.text, OURS, n.start), b = lastBefore(n.text, THEIRS, n.start);
  const named = a === null ? null : [...n.text.matchAll(NAMED_OFFER)].filter((m) => m.index > a && m.index < n.start && !(b > m.index && b < n.start) && !PLAIN_OFFER.test(m[1])).pop();
  if (named) return items.some((i) => i.docKind === 'supplier_offer' && norm(`${i.fileName || ''} ${i.text || ''}`).includes(named[1])) ? 'supplier_offer' : null;
  if (a === null || b === null) return a !== null ? 'our_quotation' : b !== null ? 'supplier_offer' : null;
  const close = (x) => (x < n.start ? n.start - x : 1e4 + x);
  return close(a) < close(b) ? 'our_quotation' : 'supplier_offer';
}

/** Where a value is written in what was read: the figure in its line, with its currency, unit and field. */
export function occurrences(ctx, value) {
  const out = [];
  for (const item of ctx.evidence.values()) {
    if (!item.text) continue;
    for (const line of item.text.split('\n')) for (const n of numbers(line)) {
      if (n.value !== value && fullValue(n) !== value) continue;
      const near = currencyOf(n), inLine = near ? [near] : currenciesIn(line), all = inLine.length ? inLine : currenciesIn(item.text);
      out.push({ item, unit: unitOf(n)?.name || null, currency: near || (all.length === 1 ? all[0] : null), noCurrency: !all.length, field: fieldOf(n), fields: fieldsIn(n.text).map((f) => f.name) });
    }
  }
  return out;
}
/** A figure in another unit of the same measure: 7.5 kW where the file says 7,500 W. Exact, or it does not count. */
function converted(ctx, n, unit) {
  for (const item of ctx.evidence.values()) for (const m of numbers(item.text || '')) {
    const u = unitOf(m);
    if (u && u.name !== unit.name && u.family === unit.family && Math.abs(Number(m.value) * u.factor - Number(n.value) * unit.factor) < 1e-9 * Math.max(1, Number(m.value) * u.factor)) return true;
  }
  return false;
}

/** Why one figure of a reply may not be shown: { code, value, field }, or null. */
function judge(ctx, n, { basis, inDate }) {
  const value = fullValue(n), money = isMoney(n), currency = currencyOf(n), unit = unitOf(n), field = fieldOf(n), small = Number.isInteger(Number(n.value)) && Number(n.value) < 10;
  const bad = (code) => ({ code, value: n.value, field: field || (money ? 'price' : null) });
  const before = n.text.slice(0, n.start), after = n.text.slice(n.end);
  if (/(?:^|\n)\s*(?:[-*•]\s*)?$/.test(before) && /^\s*[.)\-:](?:\s|$)/.test(after)) return null;          // a list marker
  if (DENIED_BEFORE.test(before) || DENIED_AFTER.test(after)) return null;
  const known = (v) => ctx.sourced().has(v) || ctx.earlier().has(v), said = ctx.figures().has(n.value) || ctx.figures().has(value);
  const place = !money && !unit && before.match(PLACE);
  if (place) {
    const items = [...ctx.evidence.values()], pages = items.flatMap((i) => [i.page, ...(i.passages || []).map((p) => p.page)]).filter((p) => p != null);
    if (PAGE.test(place[1]) ? !pages.length || pages.includes(Number(n.value)) : known(value) || occurrences(ctx, value).length) return null;
    return basis === 'company' ? bad('UNSUPPORTED_NUMBER') : null;
  }
  if (basis === 'general') return money && !known(value) && !said && !ctx.calc.has(value) ? bad('UNSUPPORTED_NUMBER') : null;
  if (small && !money && (OWN_PARTS.test(after) || OWN_PLACE.test(before))) return null;
  const clock = nowFigures(ctx.now).has(n.value);
  // a day of the coming two weeks may be named when a task or a reminder is spoken of, never as something a file says
  if (basis !== 'company' && !money && !unit && (inDate || MONTH.test(after)) && comingDays(ctx.now).some((d) => nowFigures(d.date).has(n.value))) return null;
  if (inDate || (clock && !money && !unit && (MONTH.test(after) || !NOUN.test(after)) && field !== 'count')) return clock || known(value) || said ? null : bad('UNSUPPORTED_NUMBER');

  const worked = ctx.calc.get(value);
  if (worked) return currency && worked.currency && worked.currency !== currency ? bad('FACT_CONFLICT') : unit && worked.unit && worked.unit !== unit.name ? bad('FACT_CONFLICT') : null;
  const found = occurrences(ctx, value);
  if (!found.length) {
    if (unit && converted(ctx, n, unit)) return null;
    if (small && !money && !unit && !NOUN.test(after) && field !== 'count') return null;
    if (small && !money && !unit) return known(value) || said || basis !== 'company' ? null : bad('UNSUPPORTED_NUMBER');
    if (known(value)) return null;                       // a count or a date the tools gave, or something already shown with its source
    return said && (basis !== 'company' || SAID.test(n.text) || ctx.inputs.has(n.value)) ? null : bad('UNSUPPORTED_NUMBER');
  }
  // the value is there; does it say the same thing there?
  let left = found;
  const narrow = (keep) => { const k = left.filter(keep); if (k.length) left = k; return k.length > 0; };
  if (currency && !narrow((o) => o.currency === currency)) return left.some((o) => o.currency) ? bad('FACT_CONFLICT') : left.every((o) => o.noCurrency) ? bad('UNSUPPORTED_NUMBER') : null;
  if (unit && !narrow((o) => o.unit === unit.name) && left.every((o) => o.unit)) return converted(ctx, n, unit) ? null : bad('FACT_CONFLICT');
  const party = basis === 'company' ? partyOf(n, [...ctx.evidence.values()]) : null;
  if (party && (money || field === 'price') && !narrow((o) => o.item.docKind === party) && left.every((o) => ['our_quotation', 'supplier_offer'].includes(o.item.docKind))) return bad('FACT_CONFLICT');
  const named = [...ctx.evidence.values()].filter((i) => i.kind === 'document' && i.fileName).map((i) => ({ i, at: before.lastIndexOf(norm(i.fileName).replace(/\.[a-z0-9]{1,5}$/, '')) })).filter((x) => x.at >= 0).sort((a, b) => b.at - a.at)[0];
  if (named?.i.text && !narrow((o) => norm(o.item.fileName) === norm(named.i.fileName))) return bad('FACT_CONFLICT');
  if (calledLatest(n) && (money || field === 'price') && left.every((o) => o.item.old)) return bad('FACT_CONFLICT');
  if (field && !narrow((o) => o.field === field || o.fields.includes(field)) && left.every((o) => o.field)) return bad('FACT_CONFLICT');
  return null;
}

const FOLLOWS = /^\s*[-*•]?\s*(?:و|ف)?(?:لذلك|لهذا|بالتالي|يعني|عليه|اذن|so|therefore|hence)(?!\p{L})/u;
/** Every claim that may not be shown, with its place and its code. What rests on such a claim goes with it. */
export function checkClaims(ctx, reply, basis) {
  const list = sentences(reply), bad = [];
  const blocked = new Set();
  list.forEach((s, i) => {
    const t = norm(s.text), dates = [...t.matchAll(DATE)].map((m) => [m.index, m.index + m[0].length]);
    const asks = /[؟?]\s*$/.test(s.text);
    let hit = null;
    if (!(asks && basis !== 'company')) for (const n of numbers(s.text)) {
      hit = judge(ctx, n, { basis, inDate: dates.some(([a, b]) => n.start >= a && n.end <= b) });
      const from = ctx.calc.get(fullValue(n));
      if (!hit && from && from.inputs.some((v) => blocked.has(v))) hit = { code: 'UNSUPPORTED_NUMBER', value: n.value, field: fieldOf(n) };
      if (hit) break;
    }
    if (!hit && FOLLOWS.test(t) && bad.some((b) => b.index === i - 1)) hit = { code: bad[bad.length - 1].code, value: null, field: null };
    if (hit) { bad.push({ ...hit, index: i, text: s.text.trim() }); if (hit.value) blocked.add(hit.value); }
  });
  return bad;
}

/** The reply without its bad claims, and with a line that says what is missing. Null when nothing worth showing is left. */
export function withoutClaims(reply, bad) {
  const drop = new Set(bad.map((b) => b.index)), lines = [];
  sentences(reply).forEach((s, i) => { (lines[s.line] ||= { kept: '', cut: false }); if (drop.has(i)) lines[s.line].cut = true; else lines[s.line].kept += s.text; });
  let out = lines.filter((l) => l && !(l.cut && clean(l.kept).split(/\s+/).filter((w) => /\p{L}{2}/u.test(w)).length < 2)).map((l) => l.kept.trimEnd());
  // a heading whose list is gone says nothing
  out = out.filter((l, i) => !(/[:：]\s*$/.test(l) && !(out[i + 1] || '').trim()));
  const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (clean(text).split(/\s+/).filter((w) => /\p{L}{2}/u.test(w)).length < 4) return null;
  const fields = [...new Set(bad.map((b) => fieldLabel(b.field)).filter(Boolean))];
  return `${text}\n(شلت من الجواب ${bad.length === 1 ? 'جزء' : `${bad.length} أجزاء`} ما كدرت أثبته من المصدر${fields.length ? `: ${fields.join('، ')}` : ''}.)`;
}

const TELL = {
  FACT_CONFLICT: 'the source has this figure, but with another currency, unit, party, version or field. Look at the source again and state it as written there',
  UNSUPPORTED_NUMBER: 'this figure is in nothing that was read. A figure that only the user gave is their claim, not evidence; a derived figure needs calculate or convert',
};
/** What the model is told about the claims to repair. */
export const repairText = (bad) => bad.map((b) => `- "${b.text.slice(0, 160)}"${b.value ? ` (figure ${b.value})` : ''}: ${b.tell || TELL[b.code] || b.code}`).join('\n');

/** Items the reply names by id, document id or file name; and when it names none, the one thing it can only be from. */
export function citedItems(ctx, r) {
  const all = [...ctx.evidence.values()], named = (id) => ctx.evidence.get(id) || all.find((i) => i.documentId === id || (i.fileName && norm(i.fileName) === norm(id)));
  const usable = (i) => i && !(i.kind === 'document' && ctx.unread.has(i.id) && !i.text);
  const cited = [...new Set((Array.isArray(r.sources) ? r.sources : []).map((id) => named(String(id))).filter(usable))];
  if (cited.length || r.basis !== 'company') return cited;
  const read = all.filter((i) => usable(i) && i.text);
  if (read.length === 1) return read;
  // the figures of the reply can say where they come from
  const from = new Set(numbers(r.reply).filter((n) => Number(n.value) >= 10).flatMap((n) => occurrences(ctx, fullValue(n)).map((o) => o.item)));
  return [...from];
}

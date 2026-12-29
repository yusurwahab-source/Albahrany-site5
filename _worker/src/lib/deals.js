// Transactions («المعاملات»): one line of work with a client and its steps. STEPS is only the
// suggested list a new transaction starts from: people rename, add, remove and reorder the steps
// of each transaction. No step is ever recorded by the system itself.
import { cleanLine } from './util.js';

export const STEPS = [
  { key: 'request', label: 'استلام طلب الزبون', short: 'طلب' },
  { key: 'study', label: 'دراسة أو تصميم أولي', short: 'دراسة' },
  { key: 'supplier_offer', label: 'عرض المورد', short: 'عرض مورد' },
  { key: 'group_offer', label: 'تسعير شركة المجموعة', short: 'تسعير' },
  { key: 'our_offer', label: 'عرض البحراني', short: 'عرض' },
  { key: 'approved', label: 'اعتماد العرض وختمه', short: 'عرض معتمد' },
  { key: 'sent', label: 'إرسال العرض للزبون', short: 'أُرسل العرض' },
  { key: 'contract_draft', label: 'مسودة العقد', short: 'مسودة عقد' },
  { key: 'signed', label: 'توقيع العقد', short: 'عقد موقّع' },
  { key: 'payment', label: 'استلام الدفعة الأولى', short: 'دفعة أولى' },
  { key: 'purchase', label: 'عقد الشراء من المورد', short: 'عقد شراء' },
  { key: 'delivery', label: 'التوريد والتنصيب', short: 'تنفيذ' },
  { key: 'handover', label: 'الاستلام النهائي', short: 'استلام نهائي' },
];
const STD = new Map(STEPS.map((s) => [s.key, s]));
export const LIMITS = { title: 80, ref: 40, by_name: 60, note: 300, label: 60, owner: 60, tags: 5, tag: 24, items: 40 };

/** A real calendar date written YYYY-MM-DD, or null. */
export function cleanDate(v) {
  const s = String(v == null ? '' : v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

/** The furthest recorded step of a transaction's own list (ordered by pos), or null. */
export function stageOf(items) {
  let best = null;
  for (const s of items) if (s.recorded_at && (best === null || s.pos > best.pos)) best = s;
  return best;
}
/** The short name shown for a step: the suggested step's short name while it keeps its name. */
export function shortLabel(item) {
  const std = item.std && STD.get(item.std);
  return std && std.label === item.label ? std.short : item.label;
}

/** Tags as typed ("#عاجل، مالية") in one stored form: "#عاجل #مالية", or false when there are too many. */
export function cleanTags(v) {
  const seen = new Set(), out = [];
  for (const raw of String(v == null ? '' : v).split(/[\s,،;؛#]+/)) {
    const t = cleanLine(raw, LIMITS.tag).replace(/[^\p{L}\p{N}_-]/gu, '');
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push('#' + t);
  }
  return out.length > LIMITS.tags ? false : out.join(' ');
}

/** A step's own fields from a request body: { label?, owner?, tags? } or { error }. */
export function readItem(b, partial) {
  const out = {};
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'invalid' };
  if (b.label !== undefined || !partial) {
    out.label = cleanLine(b.label, LIMITS.label);
    if (!out.label) return { error: 'label' };
  }
  if (b.owner !== undefined) out.owner = cleanLine(b.owner, LIMITS.owner);
  if (b.tags !== undefined) {
    out.tags = cleanTags(b.tags);
    if (out.tags === false) return { error: 'tags' };
  }
  return out;
}

/** Title and reference of a transaction from a request body: { title?, ref? } or { error }. */
export function readDeal(b, partial) {
  const out = {};
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'invalid' };
  if (b.title !== undefined || !partial) {
    out.title = cleanLine(b.title, LIMITS.title);
    if (!out.title) return { error: 'title' };
  }
  if (b.ref !== undefined) out.ref = cleanLine(b.ref, LIMITS.ref);
  if (b.owner !== undefined) out.owner = cleanLine(b.owner, LIMITS.owner);
  return out;
}

/** What a person states about a step: { on_date, by_name, note } or { error }. */
export function readStep(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'invalid' };
  let on_date = null;
  if (b.on_date != null && b.on_date !== '') {
    on_date = cleanDate(b.on_date);
    if (!on_date) return { error: 'date' };
  }
  return { on_date, by_name: cleanLine(b.by_name, LIMITS.by_name), note: cleanLine(b.note, LIMITS.note) };
}

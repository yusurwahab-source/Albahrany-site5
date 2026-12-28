// Transactions («المعاملات»): the steps of one line of work with a client, in the order they
// usually happen. Any step may be skipped; none is ever recorded by the system itself.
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
const ORDER = new Map(STEPS.map((s, i) => [s.key, i]));
export const isStep = (key) => ORDER.has(key);
export const LIMITS = { title: 80, ref: 40, by_name: 60, note: 300 };

/** A real calendar date written YYYY-MM-DD, or null. */
export function cleanDate(v) {
  const s = String(v == null ? '' : v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

/** The furthest recorded step, or null when nothing is recorded yet. */
export function stageOf(steps) {
  let best = null;
  for (const s of steps) if (isStep(s.step) && (best === null || ORDER.get(s.step) > ORDER.get(best))) best = s.step;
  return best;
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

// Supplier register («الموردون»): a profile for each supplier and a log of what was exchanged with
// it. The state shown beside a supplier is worked out from the log entries people wrote, never from
// mail or files: «ننتظر رده» means a price request is logged with no offer, reply, refusal or
// returned message logged after it for the same subject.
import { cleanLine, cleanText } from './util.js';
import { cleanDate, cleanTags } from './deals.js';

export const MARKS = [
  { key: '', label: 'بلا تقييم' },
  { key: 'preferred', label: 'مفضّل' },
  { key: 'good', label: 'جيد' },
  { key: 'new', label: 'جديد لم نتعامل معه' },
  { key: 'slow', label: 'بطيء الرد' },
  { key: 'avoid', label: 'لا نتعامل معه' },
];
export const KINDS = [
  { key: 'rfq', label: 'طلب تسعير أُرسل له', dir: 'out' },
  { key: 'followup', label: 'متابعة أو تذكير منا', dir: 'out' },
  { key: 'reply', label: 'رد منه بلا عرض', dir: 'in' },
  { key: 'offer', label: 'عرض وصل منه', dir: 'in' },
  { key: 'declined', label: 'اعتذر عن التسعير', dir: 'in' },
  { key: 'bounced', label: 'العنوان خطأ أو لم تصل الرسالة', dir: 'in' },
  { key: 'note', label: 'ملاحظة', dir: '' },
];
export const STATES = [
  { key: 'waiting', label: 'ننتظر رده' },
  { key: 'offered', label: 'أرسل عرضاً' },
  { key: 'replied', label: 'ردّ بلا عرض' },
  { key: 'declined', label: 'اعتذر' },
  { key: 'bounced', label: 'العنوان خطأ' },
  { key: 'none', label: 'لم نراسله بعد' },
];
export const LIMITS = { name: 120, supplies: 200, country: 40, city: 60, person: 80, phone: 64, email: 200, website: 200, note: 1000, subject: 120, log_note: 500 };
const MARK_KEYS = new Set(MARKS.map((m) => m.key)), KIND_KEYS = new Set(KINDS.map((k) => k.key));
const ENDS = new Set(['rfq', 'offer', 'reply', 'declined', 'bounced']);
const LINES = ['name', 'supplies', 'country', 'city', 'person', 'phone', 'email', 'website'];

/** A supplier's fields from a request body: the given fields cleaned, or { error }. */
export function readSupplier(b, partial) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'invalid' };
  const out = {};
  for (const k of LINES) if (b[k] !== undefined || (!partial && k === 'name')) out[k] = cleanLine(b[k], LIMITS[k]);
  if (out.name !== undefined && !out.name) return { error: 'name' };
  if (out.website && !/^https:\/\/[^\s"'<>]+$/i.test(out.website)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(out.website) && !/^http:\/\//i.test(out.website)) return { error: 'website' };
    out.website = 'https://' + out.website.replace(/^http:\/\//i, '');
    if (!/^https:\/\/[^\s"'<>]+$/i.test(out.website)) return { error: 'website' };
  }
  if (b.tags !== undefined) {
    out.tags = cleanTags(b.tags);
    if (out.tags === false) return { error: 'tags' };
  }
  if (b.mark !== undefined) {
    if (!MARK_KEYS.has(b.mark)) return { error: 'mark' };
    out.mark = b.mark;
  }
  if (b.note !== undefined) out.note = cleanText(b.note, LIMITS.note);
  return out;
}

/** A log entry from a request body: { kind, subject, on_date, note, project_id } or { error }. */
export function readEntry(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'invalid' };
  if (!KIND_KEYS.has(b.kind)) return { error: 'kind' };
  const subject = cleanLine(b.subject, LIMITS.subject);
  if (!subject) return { error: 'subject' };
  const on_date = cleanDate(b.on_date);
  if (!on_date) return { error: 'date' };
  let project_id = null;
  if (b.project_id != null && b.project_id !== '') {
    project_id = Number(b.project_id);
    if (!Number.isSafeInteger(project_id) || project_id <= 0) return { error: 'project' };
  }
  return { kind: b.kind, subject, on_date, note: cleanText(b.note, LIMITS.log_note), project_id };
}

/**
 * The state of a supplier from its log (any order): per subject (and project) the last request,
 * offer, reply, refusal or returned message decides. Waiting on any subject wins, then an offer,
 * a reply, a refusal, a wrong address.
 * Returns { state, last, waiting: [subjects], requests, offers }.
 */
export function stateOf(entries) {
  const sorted = [...entries].sort((a, b) => (a.on_date < b.on_date ? -1 : a.on_date > b.on_date ? 1 : a.id - b.id));
  const threads = new Map();
  let requests = 0, offers = 0;
  for (const e of sorted) {
    if (e.kind === 'rfq') requests++;
    if (e.kind === 'offer') offers++;
    if (!ENDS.has(e.kind)) continue;
    threads.set((e.project_id || 0) + '|' + e.subject.toLowerCase(), e);
  }
  const ends = [...threads.values()];
  const waiting = ends.filter((e) => e.kind === 'rfq').map((e) => e.subject);
  const has = (k) => ends.some((e) => e.kind === k);
  const state = waiting.length ? 'waiting' : has('offer') ? 'offered' : has('reply') ? 'replied' : has('declined') ? 'declined' : has('bounced') ? 'bounced' : 'none';
  return { state, last: sorted.length ? sorted[sorted.length - 1].on_date : null, waiting, requests, offers };
}

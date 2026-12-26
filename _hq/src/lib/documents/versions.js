// Which version is the latest, and on what evidence. Pure functions over version rows.
import { extOf } from './extract.js';
import { baseName, groupKey, normalizeText } from './text.js';

const sign = (a, b) => (a > b ? 1 : a < b ? -1 : 0);

/** Compares two versions of one document: order > 0 when a is newer; basis says why. */
export function compareVersions(a, b) {
  const dates = a.doc_date && b.doc_date ? sign(a.doc_date, b.doc_date) : 0;
  const revs = sign(a.revision ?? -100, b.revision ?? -100);       // unmarked comes before any marked revision
  if (revs) return { order: revs, basis: 'revision', conflict: dates === -revs };
  if (dates) return { order: dates, basis: 'date' };
  const sameIssue = (a.revision !== null && a.revision !== undefined) || (a.doc_date && a.doc_date === b.doc_date);
  if (sameIssue && extOf(a.file_name) !== extOf(b.file_name)) {
    const pdf = sign(extOf(a.file_name) === 'pdf', extOf(b.file_name) === 'pdf');
    if (pdf) return { order: pdf, basis: 'format' };               // the same issue in two formats: the PDF is what was sent
  }
  return byFileTime(a, b);
}
function byFileTime(a, b) {
  const files = a.modified_at && b.modified_at ? sign(a.modified_at, b.modified_at) : 0;
  if (files) return { order: files, basis: 'modified' };
  return { order: sign(a.created_at, b.created_at) || sign(a.id, b.id), basis: 'none' };
}
/** Different documents have unrelated revision numbers, so only dates count between them. */
export function compareDocuments(a, b) {
  const dates = a.doc_date && b.doc_date ? sign(a.doc_date, b.doc_date) : 0;
  return dates ? { order: dates, basis: 'date' } : byFileTime(a, b);
}
export const newestFirst = (versions, compare = compareVersions) => [...versions].sort((a, b) => compare(b, a).order);

/** Confidence that `best` is the latest, given every other candidate and how they compare. */
export function judge(best, older, others, compare = null) {
  const all = [...older.map((v) => (compare || compareVersions)(best, v)), ...others.map((v) => (compare || compareDocuments)(best, v))];
  const conflict = all.some((c) => c.conflict) ? 'revision_and_date_disagree' : all.some((c) => ['none', 'modified'].includes(c.basis)) ? 'order_not_provable' : null;
  const weak = all.some((c) => c.basis === 'date') && best.date_source === 'file_name';
  return { conflict, confidence: conflict ? 'unverified' : weak ? 'inferred' : 'from_document' };
}

const describe = (v) => [v.version_label, v.doc_date && 'بتاريخ ' + v.doc_date].filter(Boolean).join(' ') || 'بدون رقم مراجعة أو تاريخ';
const BASIS = {
  revision: 'رقم المراجعة أعلى', date: 'التاريخ أحدث', format: 'نفس الإصدار بصيغة أخرى، واعتمدنا PDF',
  modified: 'بس وقت حفظ الملف أحدث، وهذا مو دليل، يحتاج تأكيد', sent: 'تاريخ إثباته أحدث', none: 'ماكو دليل يرتبهم، يحتاج تأكيد',
};
/** One short Arabic explanation for the person who asked. */
export function explain(best, older, others, conflict, compare = null) {
  const parts = [`«${best.file_name}» (${describe(best)}) هو الأحدث`];
  for (const v of older) parts.push(`مقابل «${v.file_name}» (${describe(v)}): ${BASIS[(compare || compareVersions)(best, v).basis]}`);
  for (const v of others) parts.push(`مقابل مستند ثاني «${v.file_name}» (${describe(v)}): ${BASIS[(compare || compareDocuments)(best, v).basis]}`);
  if (conflict === 'revision_and_date_disagree') parts.push('تنبيه: رقم المراجعة والتاريخ متعارضين، لازم أحد يأكد');
  if (!older.length && !others.length) parts.push('ماكو نسخة ثانية منه عندنا');
  return parts.join('. ') + '.';
}

// ---- draft, sent, approved ----
export const STATES = ['draft', 'sent', 'approved'];
/** Records that prove a state, newest first. */
export const proofs = (v, state) => JSON.parse(v.states || '[]').filter((s) => s.state === state).sort((a, b) => sign(b.at || '', a.at || ''));
// "Induced draft" is a fan arrangement of a cooling tower, not a state of a document.
const DRAFT = /(?<!(?:induced|forced|natural|mechanical)[\s_-]*)(?<![a-z])draft(?![a-z])|(?<![a-z])(?:unsigned|not signed)(?![a-z])|غير موقع|(?<!\p{L})(?:ال)?مسوده(?!\p{L})/u;
/** Where a version itself says that it is a draft: in its name, or on a short line near its top. */
function draftWords(v) {
  const name = DRAFT.exec(normalizeText(v.file_name).replace(/_/g, ' '));
  if (name) return `اسم الملف يكول «${name[0]}»`;
  const line = normalizeText(v.head || '').split(/[\n|]/).find((l) => l.trim().length <= 30 && DRAFT.test(l));
  return line ? `مكتوب بيه «${line.trim()}»` : null;
}
/** Approved, sent or draft with its evidence; null when nothing proves any of them. */
export function stateOf(v, wanted = null) {
  for (const state of wanted ? [wanted] : ['approved', 'sent', 'draft']) {
    if (state === 'draft') { const why = draftWords(v); if (why) return { state, evidence: why }; continue; }
    const [p] = proofs(v, state);
    if (p) return { state, at: p.at, evidence: [p.evidence, p.at && 'بتاريخ ' + p.at].filter(Boolean).join('، ') };
  }
  return null;
}
/** Compares two versions by when they were sent or approved. */
export const compareStates = (state) => (a, b) => {
  const [x, y] = [proofs(a, state)[0]?.at, proofs(b, state)[0]?.at];
  const order = x && y ? sign(x, y) : 0;
  return order ? { order, basis: 'sent' } : { order: compareVersions(a, b).order, basis: 'none' };
};

// ---- the same document in another language, and archive copies ----
const LANGUAGE = /(?<![a-z])(ar|en|ku|arabic|english|kurdish)(?![a-z])|(?<!\p{L})(?:ال)?(عربي|عربيه|انكليزي|انكليزيه|انجليزي|انجليزيه)(?!\p{L})/gu;
function language(fileName) {
  const name = normalizeText(baseName(fileName)).replace(/_/g, ' ');
  const found = new Set([...name.matchAll(LANGUAGE)].map((m) => (m[1] ? m[1].slice(0, 2) : m[2].startsWith('عرب') ? 'ar' : 'en')));
  return found.size === 1 ? { is: [...found][0], rest: groupKey(name.replace(LANGUAGE, ' ')).key } : null;
}
/** One document in two languages: the same name but for the language, and no other issue date or revision. */
export function sameInOtherLanguage(a, b) {
  const [x, y] = [language(a.file_name), language(b.file_name)];
  return !!x && !!y && x.is !== y.is && x.rest === y.rest && !['date', 'revision'].includes(compareVersions(a, b).basis);
}
export const isArchiveCopy = (v) => /(?<![a-z])archived?(?![a-z])|(?<!\p{L})(?:ال|لل)?(?:ارشيف|ارشفه)(?!\p{L})/u.test(normalizeText(baseName(v.file_name)).replace(/_/g, ' '));

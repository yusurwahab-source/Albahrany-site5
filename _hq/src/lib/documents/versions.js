// Which version is the latest, and on what evidence. Pure functions over version rows.
import { extOf } from './extract.js';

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
export function judge(best, older, others) {
  const all = [...older.map((v) => compareVersions(best, v)), ...others.map((v) => compareDocuments(best, v))];
  const conflict = all.some((c) => c.conflict) ? 'revision_and_date_disagree' : all.some((c) => c.basis === 'none') ? 'order_not_provable' : null;
  const weak = all.some((c) => c.basis === 'modified') || (all.some((c) => c.basis === 'date') && best.date_source === 'file_name');
  return { conflict, confidence: conflict ? 'unverified' : weak ? 'inferred' : 'from_document' };
}

const describe = (v) => [v.version_label, v.doc_date && 'بتاريخ ' + v.doc_date].filter(Boolean).join(' ') || 'بدون رقم مراجعة أو تاريخ';
const BASIS = {
  revision: 'رقم المراجعة أعلى', date: 'التاريخ أحدث', format: 'نفس الإصدار بصيغة أخرى، واعتمدنا PDF',
  modified: 'الملف نفسه أحدث تعديلاً، بدون تاريخ مكتوب للمقارنة', none: 'ماكو دليل يرتبهم، يحتاج تأكيد',
};
/** One short Arabic explanation for the person who asked. */
export function explain(best, older, others, conflict) {
  const parts = [`«${best.file_name}» (${describe(best)}) هو الأحدث`];
  for (const v of older) parts.push(`مقابل «${v.file_name}» (${describe(v)}): ${BASIS[compareVersions(best, v).basis]}`);
  for (const v of others) parts.push(`مقابل مستند ثاني «${v.file_name}» (${describe(v)}): ${BASIS[compareDocuments(best, v).basis]}`);
  if (conflict === 'revision_and_date_disagree') parts.push('تنبيه: رقم المراجعة والتاريخ متعارضين، لازم أحد يأكد');
  if (!older.length && !others.length) parts.push('ماكو نسخة ثانية منه عندنا');
  return parts.join('. ') + '.';
}

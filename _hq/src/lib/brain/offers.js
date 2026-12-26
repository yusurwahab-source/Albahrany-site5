// What may be said about offers, contracts and their figures (D-048): past figures are history, a difference
// is not profit, alternatives are never added up, an annex stands apart, and "the latest" is three questions.
import { norm, numbers, isMoney } from './text.js';
import { documentItem } from './tools.js';

const KIND_AR = { supplier_offer: 'عرض مورد', our_quotation: 'عرضنا', price_request: 'طلب تسعير', draft_contract: 'مسودة عقد', signed_contract: 'عقد', boq: 'جدول كميات', spec: 'مواصفات', drawing: 'مخطط', report: 'تقرير', annex: 'ملحق', comparison: 'مقارنة داخلية' };
export const kindName = (k) => KIND_AR[k] || 'مستند نوعه غير محدد';
const passagesOf = (item) => item.passages || (item.text ? [{ page: item.page ?? null, text: item.text }] : []);

const CURRENCY = [[/\$|دولار|usd|dollar/, 'دولار'], [/€|يورو|eur/, 'يورو'], [/دينار|iqd|د\.ع/, 'دينار']];
/** Lines that say where the money figures of an answer come from: old documents, not today's prices. */
export function provenance(items, reply) {
  const all = numbers(reply), said = new Set(all.map((n) => n.value)), priced = new Set(all.filter(isMoney).map((n) => n.value));
  const lines = [];
  for (const item of items) {
    if (item.kind !== 'document') continue;
    const hits = passagesOf(item).map((p) => ({ page: p.page, text: p.text, found: numbers(p.text).filter((n) => priced.has(n.value) || (said.has(n.value) && isMoney(n))) })).filter((p) => p.found.length);
    if (!hits.length) continue;
    const near = hits.map((p) => p.found.map((n) => n.text.slice(Math.max(0, n.start - 12), n.end + 12)).join(' ')).join(' ');
    const currencies = CURRENCY.filter(([re]) => re.test(near)).map(([, name]) => name);
    const pages = [...new Set(hits.map((p) => p.page).filter((p) => p != null))];
    lines.push([`${kindName(item.docKind)} «${item.fileName}»`, item.projectName ? `مشروع ${item.projectName}` : 'المشروع غير محدد', item.versionLabel || 'رقم النسخة غير مكتوب',
      item.docDate ? `بتاريخ ${item.docDate}` : 'بدون تاريخ مكتوب', ...(pages.length ? [`صفحة ${pages.join('، ')}`] : []), currencies.length ? `العملة: ${currencies.join('، ')}` : 'العملة غير مكتوبة يم الرقم'].join(' · '));
  }
  return lines.length ? `(أرقام من مستندات سابقة، مو أسعار حالية:\n${lines.join('\n')})` : '';
}

const PROFIT = /(?<!\p{L})(?:و|ب|ال|بال|وال)?(?:ربح(?:نا|ك|كم|ها|ه)?|نربح|ارباح(?:نا)?|هامش|مكسب(?:نا)?|profits?|margin)(?!\p{L})/u;
const NOT_CLAIMED = /(?<!\p{L})(?:مو|ليس|ليست|ما|لا|قبل|not|before|cannot|can't)(?!\p{L})/u;
/** True when a reply calls the difference between two offers profit although no source does. */
export function claimsProfit(ctx, reply, cited) {
  const docs = [...ctx.evidence.values()].filter((i) => i.kind === 'document');
  if (!ctx.subtracted && !(docs.some((d) => d.docKind === 'supplier_offer') && docs.some((d) => d.docKind === 'our_quotation'))) return false;
  if (cited.some((i) => PROFIT.test(norm(i.text || '')))) return false;
  return norm(reply).split(/[؛;\n]+|[.،](?!\d)/).some((s) => PROFIT.test(s) && !NOT_CLAIMED.test(s));
}

const OPTION = /(?<!\p{L})(?:ال)?(?:خيار|بديل|option|alternative)(?!\p{L})/gu;
/** For each figure of a text, the option it is written under (0 = before any option). */
function byOption(text) {
  const marks = [...norm(text).matchAll(OPTION)].map((m) => m.index);
  const out = new Map();
  if (marks.length) for (const n of numbers(text)) out.set(n.value, (out.get(n.value) || new Set()).add(marks.filter((m) => m < n.start).length));
  return out;
}
export const isAnnex = (i) => i.docKind === 'annex' || /ملحق|annex|supplement|addendum/.test(norm(`${i.fileName || ''} ${i.title || ''}`));
const ASKED_SUM = /مجموع|اجمع|جمع|الكلي|سوا|total|sum/;
/** Why an addition may not be made, or null. */
export function refuseSum(ctx, expression) {
  if (!norm(expression).includes('+')) return null;
  const used = [...new Set(numbers(expression).map((n) => n.value))].filter((v) => Number(v) >= 100);
  const docs = [...ctx.evidence.values()].filter((i) => i.kind === 'document' && i.text);
  for (const d of docs) for (const p of passagesOf(d)) {
    const at = byOption(p.text), here = used.filter((v) => at.has(v));
    for (const a of here) for (const b of here) {
      if (a !== b && ![...at.get(a)].some((s) => s === 0 || at.get(b).has(s)) && !at.get(b).has(0)) return 'these figures belong to alternatives of one offer; alternatives are never added up. Report each by itself';
    }
  }
  if (ASKED_SUM.test(norm(ctx.asked || ''))) return null;
  const holders = used.map((v) => docs.filter((d) => numbers(d.text).some((n) => n.value === v))).filter((h) => h.length);
  if (holders.some((h) => h.every(isAnnex)) && holders.some((h) => !h.some(isAnnex))) return 'one figure is from an annex and the other from another document; report them apart, each with its own terms';
  return null;
}

/** The newest file of a kind, and separately what is proven to be a draft, sent, or approved. A state counts only when the library itself says so. */
export async function versionStates(ctx, projectId, kind) {
  const newest = await ctx.documents.currentVersion(ctx.db, ctx.user, { projectId, kind });
  const states = {};
  if (newest) for (const state of ['draft', 'sent', 'approved']) {
    const v = await ctx.documents.currentVersion(ctx.db, ctx.user, { projectId, kind, state });
    const item = v?.state === state ? await documentItem(ctx, v) : null;
    states[state] = item ? { item, evidence: v.stateEvidence || null, date: item.docDate } : null;
  }
  return { newest, states };
}
const STATE_AR = { draft: 'آخر مسودة', sent: 'آخر نسخة مرسلة', approved: 'آخر نسخة معتمدة' };
export const stateLine = (state, s) => `${STATE_AR[state]}: ${s ? `«${s.item.fileName}»${s.date ? ` بتاريخ ${s.date}` : ''}${s.evidence ? `. الدليل: ${s.evidence}` : ''}` : 'ماكو دليل مسجل'}`;
export const statesNote = (states) => ['draft', 'sent', 'approved'].map((k) => stateLine(k, states[k])).join('\n');

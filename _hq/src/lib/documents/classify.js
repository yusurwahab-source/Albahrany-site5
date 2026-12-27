// What a document is, decided by rules, with the evidence kept.
// confidence: from_document (read in its text), inferred (file or folder name only), unverified (a guess to confirm).
import { normalizeText, baseName } from './text.js';

export const KINDS = ['supplier_offer', 'our_quotation', 'price_request', 'draft_contract', 'signed_contract', 'boq', 'spec', 'drawing', 'report', 'annex', 'comparison', 'other', 'unknown'];

const OFFER = 'quotation|(?<![a-z])quote(?![a-z])|price offer|(?<![a-z])offer(?![a-z])|proforma|pro-forma|proposal|عرض سعر|عرض اسعار|عرض السعر|عرض الاسعار|عرض فني|عرض تجاري|عرض تجهيز|تسعيره';
const PATTERNS = {
  // First, so that "request for quotation" is a request and not a quotation.
  price_request: 'request for (?:a |price )?(?:quot|proposal|offer)|quotation request|(?<![a-z])rfq(?![a-z])|طلب (?:عرض|عروض|اسعار|تسعير)',
  offer: OFFER,
  contract: '(?<![a-z])contract(?![a-z])|agreement|(?<!\\p{L})(?:ال)?عقد(?!\\p{L})|اتفاقيه',
  boq: '(?<![a-z])b\\.?o\\.?q(?![a-z])|bills? of quantit|(?:جدول|كشف|جداول) (?:ال)?كميات',
  spec: 'specification|(?<![a-z])specs?(?![a-z])|مواصفات|data ?sheet',
  drawing: '(?<![a-z])drawings?(?![a-z])|(?<!\\p{L})(?:ال)?مخططا?ت?(?!\\p{L})',
  annex: '(?<![a-z])(?:annex(?:e|ure)?|addendum|supplement)(?![a-z])|(?<!\\p{L})(?:ال)?ملحق(?!\\p{L})',
  comparison: '(?<![a-z])comparison(?![a-z])|(?<!\\p{L})(?:ال)?مقارنه(?!\\p{L})',
  report: '(?<![a-z])report(?![a-z])|(?<![a-z])calculations?(?![a-z])|(?:المذكره|مذكره) (?:ال)?حسابيه|حساب (?:ال)?احمال|(?<!\\p{L})(?:ال)?تقرير(?!\\p{L})',
};
// In a file name the bare word "عرض" means an offer; in running text it is too common.
// Sheet names ("layout", "Model9", "M-03 ...") say "drawing" in a file name only.
const NAME_PATTERNS = {
  ...PATTERNS,
  offer: OFFER + '|(?<!\\p{L})عرض(?!\\p{L})',
  drawing: PATTERNS.drawing + '|(?<![a-z])(?:layout|legend|schematics?|elevations?|overlay)(?![a-z])|-model\\d*$|^[a-z]{1,2}-\\d{2,3} |(?<![a-z])(?:site|floor|ground|roof|ceiling|hvac|vrf)(?![a-z]).*(?<![a-z])plans?(?![a-z])',
};

function firstMatch(patterns, text) {
  let best = null;
  for (const [type, src] of Object.entries(patterns)) {
    const m = new RegExp(src, 'u').exec(text);
    if (m && (!best || m.index < best.at)) best = { type, at: m.index, word: m[0] };
  }
  return best;
}

const US = /al[\s-]*bahran[iy]|البحراني/;
// "To: us" before our name on its line or alone on the line above, or "المحترمون" after it.
const TO = '(?:^|[^\\p{L}])(?:to|attn|attention|messrs|m/s|dear|client|customer|buyer|الساده|السيد|الي|ايل|حضره|الزبون|العميل|المشتري)';
const TO_NEAR = new RegExp(TO + '(?:[^\\p{L}][^\\n]{0,40})?$', 'u');
const TO_ALONE = new RegExp(TO + '\\s*[:.،,/-]*$', 'u');
// A supplier's form often names us in a customer field. That counts only when another company's address stands in the text.
const CUSTOMER_FIELD = /^(?:company(?: name)?|firm|firma|اسم الشركه)[\s|:.]*$/;
const PUBLIC_MAIL = /^(?:gmail|yahoo|hotmail|outlook|live|icloud)\./;
const foreignAddress = (text) => [...text.matchAll(/(?:www\.|@)([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g)].some((m) => !m[1].startsWith('albahranygroup.') && !PUBLIC_MAIL.test(m[1]));
const isAddressed = (line, above) => {
  const m = US.exec(line);
  return TO_NEAR.test(line.slice(0, m.index)) || /المحترم/.test(line.slice(m.index)) || (above.length < 25 && TO_ALONE.test(above));
};

// Another company of the group; its offers are not Al Bahrany's own.
const SISTER = /سما الابراج/;
const COMPANY = /(?<![a-z])(?:ltd|llc|inc|gmbh|limited|sanayi|company|prepared by)(?![a-z])|(?<!\p{L})شركه \p{L}/u;
const OTHER_PARTY = new RegExp(TO + '(?!\\p{L})', 'u');

const ADDRESS_LINES = 30;

/** Who issued an offer, from where our own name stands in it. */
function issuer(lines) {
  const at = lines.map((l, i) => (US.test(l) ? i : -1)).filter((i) => i >= 0);
  const foreign = foreignAddress(lines.join('\n'));
  // Under our own letterhead, "to us" far down the text is a term (returned parts, a notice), not an address.
  const top = at.find((i) => i < 10);
  const ownTop = top !== undefined && !isAddressed(lines[top], lines[top - 1] || '');
  const addressed = at.filter((i) => !ownTop || i < ADDRESS_LINES).find((i) => isAddressed(lines[i], lines[i - 1] || '') || (foreign && CUSTOMER_FIELD.test(lines[i].slice(0, US.exec(lines[i]).index))));
  if (addressed !== undefined) return { who: 'supplier', why: 'it is addressed to us: "' + lines[addressed].slice(0, 80) + '"' };
  const letterhead = at.find((i) => i < 10 || i >= lines.length - 5);
  if (letterhead !== undefined) return { who: 'us', why: 'our name stands as the issuer: "' + lines[letterhead].slice(0, 80) + '"' };
  return null;
}

/** An offer that never names us: whose company does its top name? */
function otherIssuer(lines, name) {
  if (US.test(name) || lines.some((l) => US.test(l))) return null;
  const sister = lines.slice(0, 3).find((l) => SISTER.test(l));
  if (sister) return { kind: 'our_quotation', confidence: 'unverified', why: 'issued by a company of the group: "' + sister.slice(0, 80) + '"' };
  const company = lines.slice(0, 8).find((l) => COMPANY.test(l) && !OTHER_PARTY.test(l));
  return company ? { kind: 'supplier_offer', confidence: 'inferred', why: 'it never names us and its heading names another company: "' + company.slice(0, 80) + '"' } : null;
}

/** The kind of a document, and for price documents whether it goes out from us or comes in to us (null: not known). */
export function classify(input) {
  const r = decide(input);
  const by = r.kind === 'price_request' ? issuer(normalizeText(input.text || '').split('\n').map((l) => l.trim()).filter(Boolean)) : null;
  const direction = r.kind === 'our_quotation' ? 'outgoing' : r.kind === 'supplier_offer' ? 'incoming' : by ? (by.who === 'us' ? 'outgoing' : 'incoming') : null;
  return { ...r, direction };
}
function decide({ fileName, text = '', sourcePath = '' }) {
  const name = normalizeText(baseName(fileName)).replace(/_/g, ' ');
  const lines = normalizeText(text).split('\n').map((l) => l.trim()).filter(Boolean);
  if (/\.(dwg|dxf|rvt|dwf)$/i.test(fileName)) return { kind: 'drawing', confidence: 'inferred', evidence: ['CAD file type'] };

  const heading = lines.join('\n').slice(0, 800);
  // A sentence that mentions drawings or a bill of quantities does not make the document one;
  // a long line counts only by how it starts, as a long title does.
  const { drawing, boq, annex, comparison, ...others } = PATTERNS;
  const inHeading = firstMatch(others, heading);
  const title = firstMatch({ drawing, boq, annex, comparison }, heading.split('\n').map((l) => (l.length > 60 ? l.slice(0, 20).padEnd(l.length) : l)).join('\n'));
  const inText = title && (!inHeading || title.at < inHeading.at) ? title : inHeading;
  const inName = firstMatch(NAME_PATTERNS, name);
  // Suppliers often answer on the request form itself: then the file name decides.
  // An annex names the document it belongs to in its heading: there too the file name decides.
  const found = (inText?.type === 'price_request' && inName?.type === 'offer') || inName?.type === 'annex' ? inName : inText || inName;
  if (!found) return { kind: 'unknown', confidence: 'unverified', evidence: ['neither the name nor the heading says what this is'] };

  const evidence = [];
  if (inText) evidence.push('heading says "' + inText.word + '"');
  if (inName) evidence.push('file name says "' + inName.word + '"');
  const differ = inText && inName && inText.type !== inName.type;
  const confidence = differ ? 'unverified' : inText ? 'from_document' : 'inferred';

  if (found.type === 'offer') {
    const by = issuer(lines);
    if (by) return { kind: by.who === 'us' ? 'our_quotation' : 'supplier_offer', confidence, evidence: [...evidence, by.why] };
    const other = otherIssuer(lines, name);
    if (other) return { kind: other.kind, confidence: other.confidence, evidence: [...evidence, other.why] };
    const place = normalizeText(sourcePath + ' ' + fileName);
    const folder = place.match(/suppliers?|vendors?|مورد\p{L}*/u) ? 'supplier_offer' : /our (?:quot|offer)|عروضنا|عرضنا/.test(place) ? 'our_quotation' : null;
    if (folder) return { kind: folder, confidence: 'inferred', evidence: [...evidence, 'the folder or file name says whose it is'] };
    return { kind: 'unknown', confidence: 'unverified', evidence: [...evidence, 'an offer, but its issuer is not clear'] };
  }
  if (found.type === 'contract') {
    const draft = /unsigned|not signed|غير موقع|draft|مسوده/.test(name);
    // "موقع" is both "signed" and "site": it counts as signed only when no word follows it.
    const signed = !draft && (/(?<![a-z])(?:signed|executed)(?![a-z])/.test(name) || /(?<!\p{L})موقعه?(?!\s*\p{L})/u.test(name));
    if (signed) return { kind: 'signed_contract', confidence: 'inferred', evidence: [...evidence, 'the file name says it is signed; the signature itself was not checked'] };
    return { kind: 'draft_contract', confidence: draft ? 'inferred' : 'unverified', evidence: [...evidence, draft ? 'the file name says it is a draft or not signed' : 'no sign that it was signed'] };
  }
  return { kind: found.type, confidence, evidence };
}

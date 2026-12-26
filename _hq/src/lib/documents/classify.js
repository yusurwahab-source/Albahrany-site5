// What a document is, decided by rules, with the evidence kept.
// confidence: from_document (read in its text), inferred (file or folder name only), unverified (a guess to confirm).
import { normalizeText, baseName } from './text.js';

export const KINDS = ['supplier_offer', 'our_quotation', 'draft_contract', 'signed_contract', 'boq', 'spec', 'drawing', 'report', 'other', 'unknown'];

const OFFER = 'quotation|(?<![a-z])quote(?![a-z])|price offer|(?<![a-z])offer(?![a-z])|proforma|pro-forma|proposal|عرض سعر|عرض اسعار|عرض السعر|عرض الاسعار|عرض فني|عرض تجاري|تسعيره';
const PATTERNS = {
  offer: OFFER,
  contract: '(?<![a-z])contract(?![a-z])|agreement|(?<!\\p{L})(?:ال)?عقد(?!\\p{L})|اتفاقيه',
  boq: '(?<![a-z])b\\.?o\\.?q(?![a-z])|bills? of quantit|(?:جدول|كشف|جداول) (?:ال)?كميات',
  spec: 'specification|(?<![a-z])specs?(?![a-z])|مواصفات|data ?sheet',
  drawing: '(?<![a-z])drawings?(?![a-z])|(?<!\\p{L})(?:ال)?مخططا?ت?(?!\\p{L})',
  report: '(?<![a-z])report(?![a-z])|(?<!\\p{L})(?:ال)?تقرير(?!\\p{L})',
};
// In a file name the bare word "عرض" means an offer; in running text it is too common.
const NAME_PATTERNS = { ...PATTERNS, offer: OFFER + '|(?<!\\p{L})عرض(?!\\p{L})' };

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
const TO = '(?:^|[^\\p{L}])(?:to|attn|attention|messrs|m/s|dear|client|customer|buyer|الساده|السيد|الي|حضره|الزبون|العميل|المشتري)';
const TO_NEAR = new RegExp(TO + '(?:[^\\p{L}][^\\n]{0,40})?$', 'u');
const TO_ALONE = new RegExp(TO + '\\s*[:.،,/-]*$', 'u');
const isAddressed = (line, above) => {
  const m = US.exec(line);
  return TO_NEAR.test(line.slice(0, m.index)) || /المحترم/.test(line.slice(m.index)) || (above.length < 25 && TO_ALONE.test(above));
};

/** Who issued an offer, from where our own name stands in it. */
function issuer(lines) {
  const at = lines.map((l, i) => (US.test(l) ? i : -1)).filter((i) => i >= 0);
  const addressed = at.find((i) => isAddressed(lines[i], lines[i - 1] || ''));
  if (addressed !== undefined) return { who: 'supplier', why: 'it is addressed to us: "' + lines[addressed].slice(0, 80) + '"' };
  const letterhead = at.find((i) => i < 10 || i >= lines.length - 5);
  if (letterhead !== undefined) return { who: 'us', why: 'our name stands as the issuer: "' + lines[letterhead].slice(0, 80) + '"' };
  return null;
}

export function classify({ fileName, text = '', sourcePath = '' }) {
  const name = normalizeText(baseName(fileName)).replace(/_/g, ' ');
  const lines = normalizeText(text).split('\n').map((l) => l.trim()).filter(Boolean);
  if (/\.(dwg|dxf|rvt|dwf)$/i.test(fileName)) return { kind: 'drawing', confidence: 'inferred', evidence: ['CAD file type'] };

  const inText = firstMatch(PATTERNS, lines.join('\n').slice(0, 800));
  const inName = firstMatch(NAME_PATTERNS, name);
  const found = inText || inName;
  if (!found) return { kind: 'unknown', confidence: 'unverified', evidence: ['neither the name nor the heading says what this is'] };

  const evidence = [];
  if (inText) evidence.push('heading says "' + inText.word + '"');
  if (inName) evidence.push('file name says "' + inName.word + '"');
  const differ = inText && inName && inText.type !== inName.type;
  const confidence = differ ? 'unverified' : inText ? 'from_document' : 'inferred';

  if (found.type === 'offer') {
    const by = issuer(lines);
    if (by) return { kind: by.who === 'us' ? 'our_quotation' : 'supplier_offer', confidence, evidence: [...evidence, by.why] };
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

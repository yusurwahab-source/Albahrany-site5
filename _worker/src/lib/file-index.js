// The workspace file index (docs/workspace-v2/concepts_brief.md D2b): fixed document categories,
// a category suggested from the file name by simple rules (never an AI call), and the checks for
// the index fields. The page gets the list from GET /api/workspace/me.

// `dir` is the paper's direction for the company: 'in' (received, «وارد»), 'out' (issued by us,
// «صادر») or 'own' (internal work). Papers with no fixed direction carry none. `quotation` and
// `letter` are kept for papers whose direction nobody stated yet.
export const CATEGORIES = [
  { key: 'client_request', label: 'طلبات الزبون ومستنداته', dir: 'in' },
  { key: 'rfq', label: 'طلبات التسعير للموردين', dir: 'out' },
  { key: 'supplier_offer', label: 'عروض الموردين', dir: 'in' },
  { key: 'our_offer', label: 'عروض البحراني', dir: 'out' },
  { key: 'quotation', label: 'عروض أسعار (الجهة غير محددة)' },
  { key: 'contract', label: 'العقود' },
  { key: 'invoice', label: 'الفواتير والوصولات' },
  { key: 'study', label: 'الدراسات والحسابات', dir: 'own' },
  { key: 'drawing', label: 'المخططات الهندسية' },
  { key: 'spec', label: 'المواصفات الفنية' },
  { key: 'boq', label: 'جداول الكميات' },
  { key: 'letter_in', label: 'الكتب الواردة', dir: 'in' },
  { key: 'letter_out', label: 'الكتب الصادرة', dir: 'out' },
  { key: 'letter', label: 'مراسلات أخرى' },
  { key: 'report', label: 'التقارير' },
  { key: 'image', label: 'الصور' },
  { key: 'catalogue', label: 'الكتالوجات' },
  { key: 'other', label: 'أخرى' },
];
const KEYS = new Set(CATEGORIES.map((c) => c.key));
export const DESCRIPTION_MAX = 300;

/** Arabic and Latin text in one comparable form: no tashkeel or tatweel, أ إ آ → ا, ة → ه, ى → ي,
 *  Latin in lower case, separators as spaces. */
export function normalise(s) {
  return String(s || '')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .toLowerCase()
    .replace(/[_\-.()[\]{}+,،؛;:]+/g, ' ');
}

const BY_EXT = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'bmp', 'tif', 'tiff'],
  drawing: ['dwg', 'dxf', 'dwf', 'rvt', 'ifc', 'skp'],
};
// Checked in this order; the first match wins. Words are matched on the normalised name. Latin
// words must stand alone (so "plan" does not match "explanation"); Arabic stems may carry prefixes
// such as ال / و / ب.
const RULES = [
  ['rfq', ['طلب تسعير', 'طلبات التسعير', 'طلب عرض سعر', 'طلب تصنيع'], ['rfq', 'request for quotation']],
  ['supplier_offer', ['عرض مورد', 'عرض المورد', 'عروض الموردين', 'فاتوره اوليه'], ['proforma', 'supplier offer']],
  ['our_offer', ['عرض البحراني', 'عروض البحراني'], []],
  ['study', ['حساب الاحمال', 'مذكره حسابيه', 'تصميم اولي', 'دراسه'], ['calcs', 'calculation', 'calculations', 'load calculation']],
  ['quotation', ['عرض سعر', 'عروض اسعار', 'عرض فني', 'تسعير'], ['quotation', 'quote', 'offer']],
  ['boq', ['جدول الكميات', 'جداول الكميات', 'كميات'], ['boq', 'bill of quantities', 'quantities']],
  ['invoice', ['فاتوره', 'فواتير'], ['invoice', 'inv', 'receipt']],
  ['contract', ['عقد', 'عقود', 'اتفاقيه', 'ملحق عقد'], ['contract', 'agreement', 'subcontract', 'po', 'purchase order']],
  ['spec', ['مواصفات', 'مواصفه', 'داتا شيت'], ['spec', 'specs', 'specification', 'specifications', 'datasheet', 'data sheet', 'submittal']],
  ['catalogue', ['كتالوج', 'كاتلوج', 'بروشور'], ['catalog', 'catalogue', 'brochure']],
  ['drawing', ['مخطط', 'مخططات', 'خارطه', 'خرائط'], ['drawing', 'drawings', 'dwg', 'layout', 'shop drawing', 'as built', 'plan', 'plans', 'section', 'elevation']],
  ['report', ['تقرير', 'تقارير', 'محضر'], ['report', 'mom', 'minutes', 'inspection', 'commissioning', 'test report']],
  ['letter_in', ['كتاب وارد', 'وارد'], ['incoming']],
  ['letter_out', ['كتاب صادر', 'صادر'], ['outgoing']],
  ['letter', ['كتاب', 'رساله', 'مراسله', 'مراسلات', 'خطاب', 'مذكره'], ['letter', 'memo', 'correspondence', 'email', 'transmittal', 'rfi']],
];
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const COMPILED = RULES.map(([key, ar, en]) => [key, new RegExp(
  '(?:^|\\s)(?:ال|و|ب|لل|وال|بال)?(?:' + ar.map(esc).join('|') + ')' + (en.length ? '|(?:^|[^a-z])(?:' + en.map(esc).join('|') + ')(?![a-z])' : ''),
)]);

/** The category a file name suggests, or null when no rule matches. */
export function suggestCategory(name) {
  const n = String(name || '');
  const dot = n.lastIndexOf('.');
  const ext = dot > 0 ? n.slice(dot + 1).toLowerCase() : '';
  for (const [key, exts] of Object.entries(BY_EXT)) if (exts.includes(ext)) return key;
  const stem = normalise(dot > 0 ? n.slice(0, dot) : n);
  for (const [key, re] of COMPILED) if (re.test(stem)) return key;
  return null;
}

/** undefined = not given; null = clear it; a key = that category; false = invalid. */
export function cleanCategory(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  return KEYS.has(v) ? v : false;
}
export function cleanDescription(v) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const s = String(v).replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length > DESCRIPTION_MAX) return false;
  return s || null;
}

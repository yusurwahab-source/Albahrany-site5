// Natural-language control (D-026): turns plain instructions into settings and lookups by rule, with
// no model call. A clause counts as a command only when nothing else is left in it, so a sentence
// that merely mentions a command goes to the conversation instead of being executed.
import { fold, norm, clauses, numbers } from './text.js';

const OFF = '(?:وقفي?|اوقفي?|عطلي?|طفي|اطفي|الغي|لا تشغلي?|لا تستخدمي?|لا تسوي|بدون|stop|pause|disable|turn off|switch off)';
const ON = '(?:رجعي? شغلي?|رجعي?|شغلي?|فعلي?|كملي?|استانفي?|enable|turn on|switch on|resume|start)';
const WHO = '(?:(?:كل|جميع|اي|موظف|موظفين|قسم|وظيفه|all|the) )*';

/** Optional functions a person can switch. */
export const FEATURES = [
  { key: 'work.background_paused', label: 'الشغل بالخلفية', inverted: true, re: '(?:ال)?(?:شغل|عمل|اعمال) (?:ب|في )(?:ال)?خلفيه|background work' },
  { key: 'feature.heavy_tasks', label: 'الأعمال الثقيلة', re: '(?:ال)?(?:اعمال|مهام|شغل) (?:ال)?ثقيله?|heavy (?:tasks|work)' },
  { key: 'feature.automations', label: 'المهام المجدولة', re: '(?:ال)?(?:مهام|اعمال) (?:ال)?(?:مجدوله|تلقاييه)|(?:ال)?اتمته|automations|scheduled tasks' },
  { key: 'feature.auto_followups', label: 'المتابعة', re: '(?:ال)?متابع(?:ه|ات)(?: التلقاييه)?|follow-?ups?' },
  { key: 'feature.notifications', label: 'الإشعارات', re: '(?:ال)?(?:اشعارات|تنبيهات)|notifications' },
  { key: 'feature.deep_research', label: 'البحث المعمق', re: '(?:ال)?بحث (?:ال)?(?:معمق|عميق)|deep research' },
  { key: 'feature.internet_research', label: 'البحث بالإنترنت', re: '(?:ال)?بحث (?:ب|في |علي )(?:ال)?(?:انترنت|نت)|(?:ال)?بحث (?:ال)?خارجي|(?:ال)?انترنت|internet(?: research)?' },
  { key: 'feature.ocr', label: 'قراءة الملفات المصورة', re: 'قراءه (?:ال)?(?:صور|ملفات المصوره)|ocr' },
  { key: 'feature.virtual_computer', label: 'الكمبيوتر الافتراضي', re: '(?:ال)?كمبيوتر (?:ال)?افتراضي|virtual computer' },
  { key: 'feature.parallel_agents', label: 'العمل المتوازي', re: '(?:ال)?(?:عمل|شغل) (?:ال)?متوازي|parallel agents' },
  { key: 'feature.early_alerts', label: 'التنبيه المبكر', re: '(?:ال)?(?:تنبيه|تنبيهات) (?:ال)?مبكر(?:ه)?|early alerts?' },
  { key: 'feature.internal_review', label: 'المراجعة الداخلية', re: '(?:ال)?مراجعه (?:ال)?داخليه(?: (?:ال)?(?:مجدوله|اسبوعيه))?|internal review' },
  { key: 'feature.extra_reviews', label: 'المراجعات الإضافية', re: '(?:ال)?مراجعات (?:ال)?اضافيه|additional reviews' },
];
/** Everyday names for digital employees, and the requests that need each one. Other roles are matched by
 *  their registry title. "Cancel the contracts" is about contracts, so ambiguous nouns need the word employee. */
export const ROLES = [
  { name: 'quotation_specialist', re: '(?:موظف|قسم) (?:ال)?عروض(?: (?:ال)?اسعار)?|(?:ال)?تسعير|quotations?', asks: /عرض سعر|عرض اولي|عروض اسعار|quotation|proposal/ },
  { name: 'marketing_agent', re: '(?:ال)?تسويق|marketing', asks: /تسويق|اعلان|marketing/ },
  { name: 'procurement_specialist', re: '(?:موظف|قسم) (?:ال)?(?:مشتريات|موردين)|procurement', asks: /قارن.*(?:موردين|مجهزين)|مقارنه (?:ال)?(?:موردين|مجهزين)|compare suppliers/ },
  { name: 'financial_analyst', re: '(?:موظف|قسم) (?:ال)?ماليه|(?:ال)?تحليل (?:ال)?مالي', asks: /تحليل مالي|دراسه ماليه|هامش|financial analysis/ },
  { name: 'contract_reviewer', re: '(?:موظف|قسم) (?:ال)?عقود', asks: /(?:راجع|دقق|لخص).* (?:ال)?عقد|contract review/ },
];
/** Work that would look like engineering by its words ("design a poster for the HVAC department"), so it is asked first. */
const MAKERS = [
  { name: 'quality_assurance', asks: /(?<!\p{L})(?:دقق|راجع|افحص|تاكد من)(?!\p{L}).*قبل (?:ما )?(?:ا|ن)?(?:دز|رسل)|final check/u },
  { name: 'presentation_specialist', asks: /عرض تقديمي|بوربوينت|باوربوينت|(?<!\p{L})(?:بروفايل|نبذه) (?:ال)?شركه|presentation|powerpoint|company profile/u },
  { name: 'graphic_designer', asks: /(?<!\p{L})(?:صمم|صممي|صمملي|تصميم|design)(?!\p{L}).*(?<!\p{L})(?:ال)?(?:بوستر|بنر|شعار|لوكو|لوغو|بروشور|فلاير|غلاف|بطاقه|poster|banner|logo|brochure|flyer)(?!\p{L})/u },
  { name: 'content_creator', asks: /(?<!\p{L})(?:اكتب|اكتبي|اكتبلي|كتابه|جهز|جهزلي|صياغه|write)(?!\p{L}).*(?<!\p{L})(?:ال)?(?:منشور|منشورات|بوست|مقال|مقاله|كابشن|محتوي|post|article|caption)(?!\p{L})/u },
];
/** Research, development and governance, after the engineers. */
const SPECIALISTS = [
  { name: 'deep_researcher', asks: /(?<!\p{L})(?:ال)?بحث (?:ال)?(?:معمق|عميق)(?!\p{L})|deep research/u },
  { name: 'business_developer', asks: /(?<!\p{L})فرص (?:ال)?(?:عمل|استثمار|جديده)|(?<!\p{L})(?:ال)?جدوي(?!\p{L})|feasibility|business opportunit/u },
  { name: 'market_intelligence', asks: /(?<!\p{L})(?:ال)?منافسين(?!\p{L})|(?<!\p{L})مناقصات(?!\p{L})|(?<!\p{L})(?:اسعار|دراسه|ادرس|وضع|حاله) (?:ال)?سوق(?!\p{L})|competitors|new tenders|market (?:study|prices)/u },
  { name: 'automation_engineer', asks: /(?<!\p{L})(?:ال)?(?:اتمته|نوتمت|اتمت)(?!\p{L})|automat(?:e|ion)/u },
  { name: 'software_developer', asks: /(?<!\p{L})(?:سكربت|سكريبت|برمجلي|برمج)(?!\p{L})|(?<!\p{L})اكتب(?:لي)? (?:كود|برنامج)(?!\p{L})|write (?:a |some )?(?:script|code)/u },
  { name: 'skills_developer', asks: /(?<!\p{L})مهاره جديده(?!\p{L})|new skill/u },
  { name: 'risk_analyst', asks: /(?<!\p{L})(?:ال)?مخاطر(?!\p{L})|(?<!\p{L})risks?(?!\p{L})/u },
  { name: 'security_reviewer', asks: /(?<!\p{L})(?:ال)?امن (?:ال)?(?:معلومات|بيانات)(?!\p{L})|(?<!\p{L})(?:ال)?صلاحيات(?!\p{L})|information security|who has access/u },
];
/** Engineering work: a word that asks for engineering, and the discipline it is about, the first one named. */
const ENGINEERING = /(?<!\p{L})(?:ال|لل|ب|و)*(?:معدات|اجهزه|احسب|حساب|حمل|احمال|اختار|اختيار|صمم|تصميم|مواصفات|مشابه(?:ه)?|يشبه|تشبه|equipment|sizing|design|similar|specifications?|loads?)(?!\p{L})/u;
const DISCIPLINES = [
  { name: 'hvac_engineer', re: /(?<!\p{L})(?:ال|لل|ب|و)*(?:تكييف|تبريد|تهويه|جلر|جيلر|دكت|vrf|hvac|chillers?|ahu|fcu)(?!\p{L})/u },
  { name: 'fire_engineer', re: /(?<!\p{L})(?:ال|لل|ب|و)*(?:حريق|اطفاء|مرشات|sprinklers?|fire)(?!\p{L})/u },
  { name: 'elevator_engineer', re: /(?<!\p{L})(?:ال|لل|ب|و)*(?:مصعد|مصاعد|سلالم متحركه|elevators?|lifts?|escalators?)(?!\p{L})/u },
  { name: 'bms_engineer', re: /(?<!\p{L})(?:ال|لل|ب|و)*(?:bms|اداره (?:ال)?(?:مباني|بنايات)|building management)(?!\p{L})/u },
];
function engineerFor(f) {
  if (/(?<!\p{L})(?:ال)?بحث (?:ال)?(?:فني|تقني|هندسي)(?!\p{L})|technical research/u.test(f)) return 'technical_researcher';
  if (/(?<!\p{L})(?:ال)?(?:جدول|جداول|حساب) (?:ال)?كميات(?!\p{L})|(?<!\p{L})(?:boq|bill of quantities)(?!\p{L})/u.test(f)) return 'quantity_surveyor';
  if (/(?<!\p{L})(?:راجع|دقق|مراجعه|تدقيق)(?!\p{L}).*(?:فنيا|هندسيا|(?<!\p{L})(?:ال)?(?:فنيه|هندسيه)(?!\p{L}))/u.test(f)) return 'engineering_reviewer';
  if (!ENGINEERING.test(f)) return null;
  return DISCIPLINES.map((d) => ({ name: d.name, at: f.search(d.re) })).filter((d) => d.at >= 0).sort((a, b) => a.at - b.at)[0]?.name || null;
}
/** Office work, looked at after the specialists. These roles are switched by their registry titles. */
const OFFICE = [
  { name: 'document_controller', asks: /(?<!\p{L})(?:اخر|احدث|كل) (?:ال)?(?:نسخه|نسخ|مراجعه|عرض|عقد|ملف)|(?<!\p{L})نسخ (?:ال)?(?:عرض|عقد|ملف|وثيق)|latest (?:version|revision|offer|quotation)/u },
  { name: 'coordination_officer', asks: /(?<!\p{L})(?:مهام|شغل|اعمال) (?:ال)?مكرر(?:ه)?(?!\p{L})|duplicate (?:work|tasks)/u },
  { name: 'operations_manager', asks: /(?<!\p{L})(?:ال)?(?:مهام|شغل|اعمال|طلبات) (?:ال)?(?:متاخر|واقف|معلق|متوقف)(?:ه)?(?!\p{L})|(?:overdue|stalled) (?:work|tasks)/u },
  { name: 'project_manager', asks: /(?<!\p{L})(?:حاله|وضع|موقف|تقدم) (?:ال)?(?:مشروع|مشاريع)|(?<!\p{L})(?:ال)?مشاريع (?:ال)?(?:متاخره|متوقفه|واقفه|مفتوحه|منتهيه)|project status/u },
  { name: 'executive_assistant', asks: /(?<!\p{L})(?:ذكرني|ذكريني|تذكير|رتب(?:لي)? (?:ال)?(?:مهام|مواعيد)|remind me)(?!\p{L})/u },
];
/** Commercial work without a name of its own above, last: "remind me to follow up the supplier" is a reminder. */
const COMMERCIAL = [
  { name: 'accounting_assistant', asks: /(?<!\p{L})(?:ال)?(?:دفعات|فاتوره|فواتير|مستحقات)(?!\p{L})|(?<!\p{L})(?:كشف|كشوف|كشوفات) (?:ال)?حساب|invoices?|account statement/u },
  { name: 'supplier_relations', asks: /(?<!\p{L})(?:تابع|تابعي|متابعه|منو|ياهو)(?!\p{L}).*(?<!\p{L})(?:ال|لل)?(?:مورد|موردين|مجهز|مجهزين)(?!\p{L})|follow up.*suppliers?/u },
  { name: 'sales_agent', asks: /(?<!\p{L})(?:تابع|تابعي|متابعه)(?!\p{L}).*(?<!\p{L})(?:ال|لل)?(?:زبون|زباين|عميل|عملاء)(?!\p{L})|(?<!\p{L})فرص (?:ال)?بيع(?!\p{L})|follow up.*(?:clients?|customers?)/u },
  { name: 'cost_estimator', asks: /(?<!\p{L})(?:قدر|قدري|قدرلي|تقدير|خمن|خمنلي|تخمين)(?!\p{L}).*(?<!\p{L})(?:ال)?(?:كلفه|تكلفه|كلف|تكاليف)(?!\p{L})|cost estimate|estimate the cost/u },
];
/** "Record a task: follow up the tower's specification" is office work, whatever the task is about. */
const TASK_FIRST = /^(?:و)?(?:سجل|ضيف|اضف|افتح|سوي)(?:ي|لي|يلي)?(?: لي)? (?:ال)?(?:مهمه|تذكير)(?!\p{L})|^(?:ذكرني|ذكريني)(?!\p{L})|^(?:add|create|record) (?:a |new )*(?:task|reminder)(?!\p{L})/u;
export const roleFor = (text) => { const f = fold(text); if (TASK_FIRST.test(f)) return 'executive_assistant'; return ROLES.find((r) => r.asks.test(f))?.name || MAKERS.find((r) => r.asks.test(f))?.name || engineerFor(f) || SPECIALISTS.find((r) => r.asks.test(f))?.name || OFFICE.find((r) => r.asks.test(f))?.name || COMMERCIAL.find((r) => r.asks.test(f))?.name || null; };

/** Why a request could not be thought through, in the words the person reads. */
export const REASONS = {
  no_budget_set: 'ميزانية الذكاء الاصطناعي بعدها صفر، فما أكدر أحلل.',
  monthly_budget_reached: 'وصلنا حد الميزانية الشهرية، فوقفت التحليل.',
  project_budget_reached: 'وصلنا حد ميزانية هذا المشروع، فوقفت التحليل.',
  task_budget_reached: 'وصل هذا الطلب حد ميزانيته، فوقفت التحليل.',
  no_allowed_provider: 'هاي المعلومات مو مسموح إرسالها لمزود الذكاء الحالي، فبقيت على السجلات.',
  no_provider: 'خدمة الذكاء الاصطناعي بعدها ما مربوطة، فبقيت على السجلات.',
  too_many_steps: 'الطلب أخذ خطوات أكثر من الحد المسموح، فوقفت.',
  provider_error: 'خدمة الذكاء الاصطناعي ما استجابت هسه. جرب بعد شوية.',
};

export const QUALITY = { economy: 'اقتصادي', balanced: 'متوازن', maximum: 'أعلى جودة' };
export const featureByKey = (key) => FEATURES.find((f) => f.key === key);

const W = (re) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${re})(?![\\p{L}\\p{N}])`, 'u');
const THIS_PROJECT = W('(?:ب|علي |ل)?(?:هذا المشروع|هالمشروع|هل المشروع|المشروع|للمشروع)|عليه|this project|on it');
const THIS_TOPIC = W('(?:ب|في |علي )?(?:هذا|هاي|هذه|هل)? ?(?:ال)?(?:موضوع|محادثه|طلب)|this (?:topic|subject|chat)');
const FILLER = new Set(('حاليا هسه هسا الان الحين فقط بس رجاء رجاءا لطفا كل شي الي علي ب من خلي خليه خليها خليك خليج خلينا صير استخدم اريد اريدك تكون يكون الجوده الوضع النظام الاستهلاك بالاستهلاك '
  + 'هذا هذه الشهر اليوم الذكاء الاصطناعي ذكاء اصطناعي ai اللي دا تشتغل نشتغل عليها عليهم عندي عندنا عندك الحاليه المفتوحه مشروع لمشروع now please this month on for the are you is we mode project').split(' '));

const COMMANDS = [
  { re: W(`${OFF} ${WHO}(?:ال)?(?:مراجعات|مراجعه|صلاحيات|امان|حمايه|موافقات|سجل النشاط)(?: (?:ال)?الزاميه)?`), make: () => ({ do: 'protected' }) },
  { re: W('(?:لا تبحثي?|لا تدوري?) (?:ب|في |علي )?(?:ال)?(?:انترنت|نت)|(?:استخدمي? )?ملفاتنا(?: فقط| بس)|no internet|(?:use )?our files only'), make: () => ({ do: 'set', key: 'feature.internet_research', value: false, modifier: 'بدون إنترنت' }) },
  ...FEATURES.flatMap((f) => [
    { re: W(`${OFF} ${WHO}(?:${f.re})`), make: () => ({ do: 'set', key: f.key, value: !!f.inverted }) },
    { re: W(`${ON} ${WHO}(?:${f.re})`), make: () => ({ do: 'set', key: f.key, value: !f.inverted }) },
  ]),
  { re: W('(?:لا تسوي|لا تشتغلي?|وقفي?|اوقفي?|ما اريد)(?: اي| كل)* (?:ال)?(?:شغل|عمل|اعمال|شي)|stop all work'), make: () => ({ do: 'halt' }) },
  { re: W(`${ON}(?: كل)? (?:ال)?(?:شغل|عمل|اعمال)|resume work`), make: () => ({ do: 'resume' }) },
  { re: W('(?:علي )?(?:ال)?تسجيل (?:فقط|بس)|register only'), make: () => ({ do: 'set', key: 'work.default_level', value: 'register_only' }) },
  { re: W('اقتصادي|economy'), make: () => ({ do: 'set', key: 'quality.mode', value: 'economy', modifier: 'اقتصادي' }) },
  { re: W('افضل (?:امكانياتك|امكانيات|ما عندك)|(?:ب)?اعلي (?:جوده|شي)|maximum quality|best quality'), make: () => ({ do: 'set', key: 'quality.mode', value: 'maximum', modifier: 'أفضل إمكانياتك' }) },
  { re: W('متوازن|(?:ال)?وضع (?:ال)?(?:عادي|طبيعي)|balanced'), make: () => ({ do: 'set', key: 'quality.mode', value: 'balanced' }) },
  { re: W('(?:رجعي? |خلي )?(?:اختيار )?(?:ال)?موديل (?:ال)?تلقايي(?:ا)?|automatic model'), make: () => ({ do: 'set', key: 'model.auto', value: true }) },
  { re: W('(?:شكد|كم|جم|شنو|how much)(?: did we| have we)? (?:صرفنا|صرفت|صرفتوا|كلفنا|المصروف|مصروف|التكلفه|تكلفه|spent|spend)'), make: () => ({ do: 'spend' }) },
  { re: W('(?:شنو|شكو|وين|what)(?: are| is)? (?:(?:ال)?مهام|(?:the )?(?:open )?tasks|(?:you )?working on)|شنو دا تسوي'), make: () => ({ do: 'tasks' }) },
  { re: W('(?:شنو|كم|شكد) (?:ال)?(?:اعدادات|ميزانيه(?: (?:ال)?شهريه)?)|(?:show )?settings'), make: () => ({ do: 'settings' }) },
];

const roleCommands = (roles) => [...ROLES, ...roles.map((r) => ({ name: r.name, re: fold(r.title).split(' ').map((w) => `(?:ال)?${w.replace(/^ال/, '')}`).join(' ') }))].flatMap((r) => [
  { re: W(`${OFF} ${WHO}(?:${r.re})`), make: () => ({ do: 'role', name: r.name, value: false }) },
  { re: W(`${ON} ${WHO}(?:${r.re})`), make: () => ({ do: 'role', name: r.name, value: true }) },
]);

const JOINED = '(?:(?:ل|ب|و)?(?:ال)?مشروع |ل|ب|و)?', exact = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** What people call a project: "برج النخيل، بغداد (Palm Tower)" is also «برج النخيل» and «Palm Tower». A part of one word counts only between brackets. */
function namesOf(name) {
  const full = fold(name), [, before = full, inside = ''] = full.match(/^(.*?)\s*\(([^)]*)\)\s*$/) || [];
  return [...new Set([full, before, inside, ...before.split(/\s*[،,]\s*/).filter((x) => x.includes(' '))].map((x) => x.trim()))].filter((x) => x.length >= 3);
}
/** The project a text names: a registered name or a part people call it by, or "this project" for the one being discussed. */
export function findProject(foldedText, projects, focusId) {
  const known = projects.flatMap((p) => namesOf(p.name).map((n) => ({ p, n })));
  for (const { p, n } of known.sort((a, b) => b.n.length - a.n.length)) {
    if (known.some((k) => k.p !== p && k.n === n)) continue;      // two projects are called that: nobody guesses which
    const m = foldedText.match(new RegExp(`(?<![\\p{L}\\p{N}])${JOINED}${exact(n)}(?![\\p{L}\\p{N}])`, 'u'));
    if (m) return { project: p, rest: foldedText.replace(m[0], ' ') };
  }
  const t = foldedText.match(THIS_PROJECT);
  return t ? { project: projects.find((p) => p.id === focusId) || null, missing: !focusId, rest: foldedText.replace(t[0], ' ') } : { project: null, rest: foldedText };
}

// Words that say what kind of place it is. They tell no project from another.
const PLACES = new Set(['مشروع', 'مبني', 'بنايه', 'مدينه', 'مستشفي', 'جامعه', 'كليه', 'مدرسه', 'فندق', 'مول', 'سوق', 'مصنع', 'معمل', 'مجمع', 'مكتبه', 'مطار', 'برج', 'غرف', 'غرفه', 'تجميد', 'تبريد', 'تكييف', 'مبيعات', 'مخزن', 'مخازن', 'جامع', 'حسينيه', 'project', 'building', 'hospital', 'hotel', 'rooms', 'room', 'city', 'tower', 'offer', 'cooling']);
/** The project meant by one telling word of its name after "project", "for" or "in": «مشروع زاخو», «بزاخو». Only when a single project has that word. */
export function hintedProject(foldedText, projects) {
  const bare = (w) => w.replace(/^ال(?=\p{L}{3})/u, ''), hits = new Set();
  const own = projects.map((p) => ({ p, words: new Set(fold(p.name).split(/[^\p{L}\p{N}]+/u).map(bare).filter((w) => w.length >= 3 && !PLACES.has(w))) }));
  for (const m of foldedText.matchAll(/(?<!\p{L})(?:(?:ل|ب|و)?(?:ال)?مشروع |project |ل|ب)([\p{L}\p{N}]+)/gu)) {
    const w = bare(m[1].replace(/^ل(?=\p{L}{4})/u, (x) => (m[0].startsWith('لل') ? '' : x))), of = own.filter((o) => o.words.has(w));
    if (of.length === 1) hits.add(of[0].p);
  }
  return hits.size === 1 ? [...hits][0] : null;
}

function one(clause, ctx) {
  const f = fold(clause);
  // choosing the AI model: by id or by a part of it, otherwise the choices are offered ("change the chiller's model" is not this)
  const model = f.match(/^و?(?:غيري?|بدلي?|خلي|استخدمي?|change|use)(?: the)? (?:(?:ال)?موديل|(?:default )?model)(?: (?:ال)?افتراضي)?(?: مال (?:ال)?ذكاء(?: (?:ال)?اصطناعي)?)?(?: (?:الي|علي|يصير|to))?(?:\s+(.+))?$/u);
  if (model) {
    const want = model[1] || '';
    const hits = want ? ctx.models.filter((m) => want.includes(m.id) || m.id.split(/[^a-z]+/).some((w) => w.length > 3 && w !== 'claude' && want.includes(w))) : [];
    if (hits.length === 1) return { do: 'model', id: hits[0].id };
    if (!want || hits.length) return { do: 'models' };
  }
  if (/ميزاني|budget/.test(f) && /^(?:و)?(?:خلي|حددي?|غيري?|ارفعي?|نزلي?|set)/.test(f)) {
    const n = numbers(f);
    if (n.length === 1) { const p = findProject(f, ctx.projects, ctx.focusId); return { do: 'budget', usd: Number(n[0].value), project: p.project, needsProject: p.missing, dinar: /دينار|iqd/.test(f) }; }
  }
  const p = findProject(f, ctx.projects, ctx.focusId);
  const topic = p.rest.match(THIS_TOPIC);
  const body = (topic ? p.rest.replace(topic[0], ' ') : p.rest).replace(/\s+/g, ' ').trim();
  for (const c of [...COMMANDS, ...roleCommands(ctx.roles || [])]) {
    const m = body.match(c.re);
    if (!m) continue;
    const left = body.replace(m[0], ' ').split(/[^\p{L}\p{N}]+/u).filter((w) => w && w !== 'و' && !FILLER.has(w) && !(w[0] === 'و' && FILLER.has(w.slice(1))));
    if (left.length) continue;
    return { ...c.make(), project: p.project, needsProject: !!p.missing, topic: !!topic };
  }
  return null;
}

/** Splits a message into commands and what is left for the conversation. */
export function parseControl(text, ctx) {
  const commands = []; const rest = [];
  for (const c of clauses(text)) { const cmd = one(c, ctx); if (cmd) commands.push(cmd); else rest.push(c); }
  // In "…, no internet" the instruction belongs to this request only, unless it names a project.
  const modifiers = rest.length ? commands.filter((c) => c.modifier && !c.project && !c.needsProject) : [];
  const once = new Map(commands.filter((c) => !modifiers.includes(c)).map((c) => [JSON.stringify(c), c]));
  return { commands: [...once.values()], modifiers: modifiers.map((c) => c.modifier), rest };
}

// --- how far a request goes (D-048) ------------------------------------------------------------
const END = '(?=\\s*(?:$|[.,،:؛!؟?\\n]|و ?لا ))';
const REGISTER_ONLY = new RegExp(`(?<!\\p{L})(?:سجل|احفظ|خزن)(?:ي|ه|ها|يه|يها)?(?: [^\\s.,،:]+){0,8}? (?:فقط|بس)${END}|register only`, 'u');
const INFO_ONLY = new RegExp(`(?<!\\p{L})(?:(?:ال)?معلومات|(?:ال)?استخراج) (?:فقط|بس)${END}|(?<!\\p{L})(?:فقط|بس) (?:ال)?معلومات(?!\\p{L})|information only|extract only`, 'u');
const PRELIMINARY = /(?<!\p{L})(?:ال)?(?:شرح|تصور|فكره|تخطيط|دراسه) (?:ال)?(?:مبدييه?|اوليه?)(?!\p{L})|(?<!\p{L})مبدييا(?!\p{L})|preliminary/u;
const MAIL = /(?<!\p{L})(?:اكتب|جهز|حضر|صيغ|سوي|ارسل|دز|ابعث|رد|write|draft|send)\p{L}*(?: \S+){0,3}? (?:ال|ب|بال|عال|علي ال)?(?:ايميل|بريد|رساله|email|e-mail|letter)/u;
/** What the words of a request allow: 'register' stores and stops, 'info' only reads, a mail is only ever a draft. */
export function requestLimits(text) {
  const f = fold(text);
  return { registerOnly: REGISTER_ONLY.test(f), infoOnly: INFO_ONLY.test(f), preliminary: PRELIMINARY.test(f), mail: MAIL.test(f) };
}
/** What is left to store in "register only ...": the person's words without the instruction itself. */
export function registerBody(text) {
  const kept = clauses(text).filter((c) => !/^و? ?لا ت/.test(fold(c))).join('، ');
  const f = fold(kept), lead = f.match(/^(?:و)?(?:سجل|احفظ|خزن)(?:ي|ه|ها|يه|يها)?(?= |$)(?: (?:لي|هذا|هاي|هذه|فقط|بس)(?= |$))*/u)?.[0].length || 0;
  const tail = f.match(/(?:^| )(?:فقط|بس)?(?: ?و ?لا ت.*)?$/u);
  return kept.slice(lead, Math.max(lead, tail ? tail.index : kept.length)).replace(/^[\s:：،]+/, '').trim();
}

const LATEST = /(?<!\p{L})(?:اخر|احدث|latest|last) (?:نسخه (?:من )?)?(?:ال)?(?:عرض(نا)?|عروض(نا)?|quotation|offer)(?!\p{L})/u;
export const asksLatest = (text) => LATEST.test(fold(text));
const PLAIN = new Set('شنو وين هو هي ماهو انطيني اعطيني اريد دز دزلي دزي لي جيب جيبلي شوفلي افتح اسعار سعر السعر من مال ل الي عن علي نسخه النسخه رجاء what is the our show me for of price please'.split(' '));
/** "The latest offer for project X" when nothing else is asked: { kind, state, project, missing }. */
export function parseLatest(text, projects, focusId) {
  const p = findProject(fold(text), projects, focusId);
  if (!LATEST.test(p.rest)) return null;
  let kind = 'our_quotation', state = null;
  for (const w of p.rest.replace(LATEST, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    if (/^(?:ال|لل|من)?(?:مورد|مجهز|موردين|مجهزين|supplier)$/.test(w)) kind = 'supplier_offer';
    else if (/^(?:ال)?(?:مرسل|مرسله|انرسل|انرسلت|ارسلناه|ارسلناها|دزيناه|دزيناها|sent)$/.test(w)) state = 'sent';
    else if (/^(?:ال)?(?:معتمد|معتمده|موافق|approved)$/.test(w)) state = 'approved';
    else if (/^(?:ال)?(?:مسوده|draft)$/.test(w)) state = 'draft';
    else if (!PLAIN.has(w) && !/^(?:ال|ل|لل)?مشروع$/.test(w)) return null;
  }
  return { kind, state, project: p.project || projects.find((x) => x.id === focusId) || null };
}
const SHARE = /^(?:و)?(?:شارك\p{L}*|خلي\p{L}*)(?: (?:ال)?(?:ملف|ملفات|صوره|صور))?(?: (?:ويا|مع|لل|ل))? ?(?:ال)?(?:شركه|كل|مشترك\p{L}*)$/u;
export const asksShare = (text) => SHARE.test(fold(text).replace(/[.!،]+$/, '').trim());
/** The sender says a file is for the company, not a personal one. */
export const saysShared = (text) => /(?<!\p{L})(?:للشركه|ويا الشركه|مع الشركه|للكل|مشترك|شارك\p{L}*)(?!\p{L})/u.test(fold(text));

const TYPES = { 'قرار': 'decision', decision: 'decision', 'معلومه': 'fact', 'حقيقه': 'fact', fact: 'fact', 'ملاحظه': 'note', note: 'note', 'راي': 'opinion', 'اقتراح': 'suggestion', 'درس': 'lesson', 'اجراء': 'procedure' };
/** "Record a decision: ..." -> { type, body }, the body in the person's own words. */
export function parseRecord(text) {
  const m = fold(text).match(/^(?:و)?(?:سجلي?|احفظي?|تذكري?|save|remember|record)(?: (?:لي|هاي|هذا|هذه|هل|this|a|the))*(?: (?:ال)?(قرار|معلومه|ملاحظه|حقيقه|راي|اقتراح|درس|اجراء|decision|note|fact))?(?: (?:فقط|بس)(?=\s*[:：]))?(\s*[:：]\s*| (?:انه|ان|that) |\s+)(?=\S)/u);
  if (!m || (!m[1] && !m[2].trim())) return null;
  const body = text.slice(m[0].length).trim();
  return body ? { type: TYPES[m[1]] || 'note', body } : null;
}

/** "Register project X" -> { name, rest }. name is null when the message does not say it. */
export function parseRegister(text) {
  const [first, ...others] = clauses(text);
  if (!first) return null;
  const m = fold(first).match(/^(?:و)?(?:سجلي?|ضيفي?|اضيفي?|افتحي?|register)(?: لي| new)?( هذا| هل| this)? ?(ال)?(?:مشروع|project)(?: جديد)?(?: (?:اسمه|باسم|named))?(\s*:)?(?=\s|$)\s*/u);
  if (!m) return null;
  let name = first.slice(m[0].length).trim();
  const next = fold(name).match(/ و(?=(?:جهز|انطي|راجع|ادرس|لخص|سوي|حلل|قارن|دور|ابحث|اكتب|حضر|ذكر|لا )\p{L}*)/u);
  if (next) { others.unshift(name.slice(next.index + 2).trim()); name = name.slice(0, next.index).trim(); }
  while (/(?:^|\s)(?:فقط|بس|حاليا|هسه|only)$/.test(fold(name))) name = name.replace(/\s*\S+$/, '');
  if (name && (m[1] || m[2]) && !m[3]) return null;          // "register this project with ..." is a sentence, not a name
  return { name: name.replace(/^["«]|["»]$/g, '') || null, rest: others };
}

const RETRY = /^(?:(?:please|pls|ok|now|رجاء|زين|هسه|طيب) )*(?:(?:try|do|run)(?: it| that| this)? (?:again|agian|agin|once more)|retry|again|(?:حاول|جرب)(?:ي|ها|ه|يها|يه)?(?: (?:مره ثانيه|مره اخري|من جديد|هسه))?|(?:عيد|اعد|كرر)(?:ي|ها|ه|يها|يه)?(?: (?:المحاوله|الطلب|مره ثانيه))?|مره ثانيه)(?: (?:please|pls|now|رجاء|هسه))*$/;
/** "Try again" and nothing else. */
export const asksRetry = (text) => RETRY.test(norm(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim());

const COUNTS = new Set('كم جم شكد عدد how many'.split(' ')), LISTS = new Set('شنو شنهي ياهي ياهو اسماء قايمه which what list show'.split(' '));
const HELD = new Set(('حاليا هسه الان لحد فقط بس رجاء لطفا هي هو هاي هذه اللي عدنا عندنا عندي عندك عدك موجود موجوده الموجوده مسجل مسجله المسجله محفوظ محفوظه المحفوظه بالنظام كل جميع كلها شركه عدكم لدينا لدي مجموع اجمالي كلي '
  + 'انطيني اعطيني اريد من في ب ال و تبع مال للشركه الشركه now currently please there are is do we you have stored registered saved all the of our me in names').split(' '));
const PROJECT_WORDS = ['مشروع', 'مشاريع', 'مشروعات', 'project', 'projects'], FILE_WORDS = ['ملف', 'ملفات', 'مستند', 'مستندات', 'file', 'files', 'document', 'documents'];
/** One letter changed, missing, added or swapped. */
function nearly(a, b) {
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  const x = a.slice(i), y = b.slice(i);
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}
/** "How many projects", "which files does project X have" and nothing else: { what, project, missing }. */
export function parseHoldings(text, projects, focusId) {
  const p = findProject(fold(text), projects, focusId);
  // "what is in the file" asks about one file: without a word for counting only the plural is meant
  let what = null, asks = false, plural = false;
  for (const w of p.rest.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const bare = w.replace(/^(?:ال|بال|لل)(?=.{3})/, '');
    // the word for projects is long enough to recognise when it is cut short or mistyped
    const project = PROJECT_WORDS.includes(bare) || (bare.length >= 5 && PROJECT_WORDS.some((x) => nearly(bare, x))) || (bare.length >= 2 && 'مشروع'.startsWith(bare));
    const noun = FILE_WORDS.includes(bare) ? 'files' : project ? 'projects' : null;
    if (noun) { what = what === 'files' ? what : noun; plural ||= /ات$|s$|^مشاريع$/.test(bare); } else if (COUNTS.has(w)) asks = true;
    else if (!LISTS.has(w) && !HELD.has(w) && !HELD.has(bare)) return null;
  }
  if (!what || !(asks || plural) || (what === 'projects' && (p.project || p.missing))) return null;
  return { what, project: p.project, missing: !!p.missing };
}

export const PROJECT_STATES = { open: 'شغال', on_hold: 'متوقف', done: 'منتهي', cancelled: 'ملغي' };
const STATE_WORDS = { done: 'خلص خلصت خلصنا خلصناه انتهي انتهت انتهينا منتهي اكتمل مكتمل كمل finished done completed', on_hold: 'متوقف توقف واقف موقوف معلق paused', cancelled: 'انلغي التغي ملغي لغيناه cancelled canceled', open: 'شغال مفتوح مستمر جاري بدا بدينا active open' };
const STATE_FILLER = new Set('سجل سجلي خلي اعتبر حاله حالته حالتها صار صارت رجع بعده هسه هسا حاليا الان اليوم تماما كله نهاييا من منه بيه هو ان انه مشروع المشروع is now'.split(' '));
/** "Project X is finished" and nothing else: { state, project, missing }. */
export function parseProjectState(text, projects, focusId) {
  if (text.length > 160 || /[؟?]/.test(text)) return null;
  const p = findProject(fold(text), projects, focusId);
  if (!p.project && !p.missing) return null;
  let state = null;
  for (const w of p.rest.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const hit = Object.keys(STATE_WORDS).find((k) => STATE_WORDS[k].split(' ').includes(w));
    if (hit) { if (state) return null; state = hit; } else if (!STATE_FILLER.has(w)) return null;
  }
  return state && { state, project: p.project, missing: !p.project };
}

const NOT_MORE = /^(?:و?شكرا|تسلم\p{L}*|عفوا|تمام|زين|اوكي?|اي|نعم|لا|كلا|خلص|هلو|هلا|مرحبا|سلام|ليش|شلون|مو|ok|okay|yes|no|thanks|thank|hi|hello|why|great)(?!\p{L})/u;
/** A few words that can be the end of the message before them. */
export const canComplete = (text) => { const w = norm(text).split(/\s+/); return w.length <= 3 && text.length <= 40 && !/[؟?]\s*\S/.test(text) && !NOT_MORE.test(w.join(' ')); };

const OPEN_QUESTIONS = /^(?:(?:شنو|شنهي|ياهي|عندك|عدك|اكو|هل|show|what are|any)(?: the)? )*(?:(?:ال)?(?:اسيله|اسءله|اسئله|سوال)|(?:open )?questions?)(?: (?:ال)?(?:مفتوحه|معلقه|باقيه|عندك|عدك|الي|open))*$|^(?:شنو|وين) (?:اللي )?(?:تحتاج|محتاج|ناقصك|يعوزك)(?: (?:تعرف|تعرفه|معلومات|مني|من عندي))*$/;
/** "What questions do you have for me?" and nothing else. */
export const asksOpenQuestions = (text) => OPEN_QUESTIONS.test(norm(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim());

const NOW = '(?: (?:عدنا|عندنا|عندي|حاليا|هسه|بالشركه|اليوم|now))*$';
const STILL = new RegExp(`^(?:(?:شنو|شكو|وين|اكو|انطيني|اريد|what is|show) )*(?:(?:ال)?(?:شغل|مهام|اعمال|طلبات) (?:ال)?(?:متاخر|واقف|معلق|متوقف)(?:ه)?|(?:ال)?(?:متاخر|واقف)|(?:overdue|stalled|stuck)(?: work| tasks)?)${NOW}`, 'u');
const COLLIDES = new RegExp(`^(?:(?:شنو|شكو|اكو|هل|شوف|افحص|راجع|عدنا|عندنا|any|check) )*(?:(?:ال)?تعارض(?:ات)?|(?:ال)?(?:شغل|مهام|اعمال) (?:ال)?مكرر(?:ه)?|(?:ال)?تنسيق|(?:ي|ت)حتاج (?:ال)?مراجعه|conflicts|needs review|duplicate (?:work|tasks))${NOW}`, 'u');
const ATTENTION = new RegExp(`^(?:(?:شنو|شكو|اكو شي|اكو|شي|what|anything|show) )*(?:(?:ي|ت)حتاج (?:انتباهي|قراري|قرار مني|انتباه|متابعه)|(?:ال)?تنبيهات (?:ال)?مبكره|needs my attention)${NOW}`, 'u');
const CHECKS = [
  ['security_reviewer', '(?:راجع|افحص|شوف|سجل|وضع) (?:ال)?امان|(?:راجع|افحص) (?:ال)?صلاحيات|security check'],
  ['automation_engineer', '(?:ال)?شغل (?:اللي )?(?:دا )?يتكرر|(?:ال)?(?:شغل|مهام) (?:ال)?متكرر(?:ه)?|repeated work'],
  ['skills_developer', '(?:راجع|افحص|وضع) (?:ال)?مهارات|review (?:the )?skills'],
].map(([role, re]) => [role, new RegExp(`^(?:(?:شنو|شكو|اكو|انطيني|what is|show) )*(?:${re})${NOW}`, 'u')]);
const plain = (text) => norm(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The check a short request names, and nothing else: the role that does it. */
export const parseCheck = (text) => { const t = plain(text); return CHECKS.find(([, re]) => re.test(t))?.[0] || null; };
/** "Review the risks", for the project named or being discussed. */
export const asksRisks = (text) => /^(?:راجع|افحص) (?:ال)?مخاطر(?!\p{L})/u.test(plain(text));
/** "Review the study": a second look at finished work. It costs money, so it is only prepared. */
export const asksStudyReview = (text) => new RegExp(`^(?:راجع|دقق|افحص) (?:هاي |هذه )?(?:ال)?دراسه(?: مراجعه مستقله)?${NOW}`, 'u').test(plain(text));
/** "What is late or standing still", "any conflicts", "what needs my attention" and nothing else. */
export const parseOffice = (text) => { const t = norm(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); return STILL.test(t) ? 'review' : COLLIDES.test(t) ? 'coordination' : ATTENTION.test(t) ? 'attention' : null; };

// --- learning (T-032) ---------------------------------------------------------------------------
const titleRe = (title) => fold(title).split(' ').map((w) => `(?:ال)?${w.replace(/^ال/, '')}`).join(' ');
const named = (words, roles) => roles.find((r) => new RegExp(`^(?:ل|لل)?${titleRe(r.title)}$`, 'u').test(words))?.name || null;
/** "Teach the HVAC engineer: ..." or "learn: ...": { role, line }, role null for all work, unknown when nobody has that title. */
export function parseTeach(text, roles) {
  const f = fold(text), who = f.match(/^(?:و)?(?:علمي?|دربي?|teach)(?: (?:ال)?موظف)? ([^:\n]{3,40}?) ?: ?/u);
  if (who) { const role = named(who[1].trim(), roles); return { role, unknown: !role, line: text.slice(who[0].length).trim() }; }
  const everyone = f.match(/^(?:و)?(?:تعلمي?|learn) ?: ?|^من (?:هسه|اليوم|الان)(?: و(?:رايح|طالع)| فصاعدا)?[،,:]? (?=(?:دايما|كل مره) )/u);
  return everyone ? { role: null, line: text.slice(everyone[0].length).trim(), loose: f.startsWith('من') } : null;
}
/** "Take back the instructions of the HVAC engineer": { role, unknown }. */
export function parseTakeBack(text, roles) {
  const m = plain(text).match(/^(?:رجعي?|الغي|شيلي?|undo) (?:اخر )?(?:ال)?(?:تعليمات|تعليمه|instructions)(?: (.+))?$/u);
  if (!m) return null;
  const role = m[1] ? named(m[1], roles) : null;
  return { role, unknown: !!m[1] && !role };
}
/** "Your answer is wrong", alone ('bare') or with what is right ('more'), else null. */
export function parseCorrection(text) {
  const m = fold(text).match(/^(?:لا[،,]? )?(?:(?:هذا|هاي|جوابك|الجواب|كلامك|your answer|this|that|is) )*(?:غلط|خطا|مو صحيح|مو صح|مو هيج|مو مضبوط|wrong|incorrect)(?=\s*$|\s*[.,،:!؛\n]| (?:ال)?صحيح)/u);
  return m ? (fold(text).slice(m[0].length).replace(/[^\p{L}\p{N}]/gu, '') ? 'more' : 'bare') : null;
}
export const asksSelfReview = (text) => /^(?:راجعي? (?:اداءك|نفسك|شغلك)|قيمي? (?:اداءك|نفسك)|شلون (?:اداءك|ادايك)|شنو تعلمت(?: مني| منا)?|review yourself|what did you learn)$/u.test(plain(text));

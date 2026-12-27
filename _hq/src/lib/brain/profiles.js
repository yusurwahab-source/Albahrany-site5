// What each digital employee can and cannot do, for the team page and the 3D office. "can" is built from the
// tools the role really has now, so a role never looks more capable than it is; "waiting" is what is missing
// today. "ask" is a sample request that the tests really run for that role (test/unit/brain-role-sheet.test.mjs).
import { listRoles } from '../roles.js';
import { getSetting } from '../settings.js';
import { checkBudget } from '../resources.js';
import { listSkills } from '../skills/index.js';
import { runtimes } from '../exec/runtimes.js';

const HEAVY = 'start_heavy_job', WEB = ['research', 'study'];
/** What a tool lets a role do, as a person would say it. Tools with the same words are one ability. */
export const ABILITIES = {
  search_documents: 'يبحث في ملفات الشركة وذاكرتها ويذكر المصدر', read_document: 'يبحث في ملفات الشركة وذاكرتها ويذكر المصدر', search_memory: 'يبحث في ملفات الشركة وذاكرتها ويذكر المصدر',
  website_requests: 'يعرض الطلبات الواردة من الموقع',
  list_tasks: 'يعرض المهام المفتوحة', create_task: 'يسجل المهام ويحدّثها', update_task: 'يسجل المهام ويحدّثها', create_reminder: 'يضع التذكيرات',
  check_coordination: 'يكشف المهام المتشابهة أو بلا مسؤول والمعلومات المتعارضة', link_items: 'يربط الأعمال التي يعتمد بعضها على بعض', show_links: 'يربط الأعمال التي يعتمد بعضها على بعض',
  save_memory: 'يحفظ معلومات الشركة ويصححها', correct_memory: 'يحفظ معلومات الشركة ويصححها', record_gap: 'يسجل المعلومات الناقصة',
  current_document: 'يحدد أحدث نسخة من الوثيقة، وما ثبت إرساله أو اعتماده',
  register_project: 'يسجل المشاريع ويعرضها ويغيّر حالتها', set_project_state: 'يسجل المشاريع ويعرضها ويغيّر حالتها', list_projects: 'يسجل المشاريع ويعرضها ويغيّر حالتها',
  review_work: 'يعرض الأعمال المتأخرة والمتوقفة', similar_projects: 'يجد المشاريع المشابهة في ملفاتنا', calculate: 'يحسب بدقة من الأرقام المذكورة',
  equipment_list: 'يعد قائمة معدات أولية بمصدر كل بند',
  security_check: 'يراجع سجل النشاط: من يستطيع تغيير ماذا، والمحاولات المرفوضة', find_repeated_work: 'يكشف العمل المتكرر الذي يستحق الأتمتة',
  review_skills: 'يعرض ما استُخدم من المهارات ونتائجه وكلفته', project_risks: 'يستخرج مخاطر المشروع الظاهرة في السجلات',
};
const SKILL = { docx: 'ملفات Word', xlsx: 'ملفات Excel', pptx: 'العروض التقديمية PowerPoint', pdf: 'ملفات PDF', company_docs: 'وثائق الشركة بالترويسة', research: 'البحث الموثق في الإنترنت', study: 'الدراسات الشاملة' };

const ENGINEER = 'لا يعتمد تصميمًا، ولا يحل محل حساب المهندس المسؤول', DRAWINGS = 'لا يقرأ مخططات CAD ولا يقيس منها';
const PRICES = 'لا يعرف أسعار السوق اليوم: أسعار ملفاتنا السابقة تاريخ فقط', BOOKS = 'غير مرتبط ببرنامج محاسبة أو حساب مصرفي', NO_SEND = 'لا يرسل رسائل إلى خارج الشركة: يكتب مسودات فقط', NO_PUBLISH = 'لا ينشر ولا يجدول: النشر يجري منفصلًا بعد موافقة المالكة';
/** ask: the sample request. makes: what it writes with the model, beside its tools. cannot: fixed limits. rules: some requests are answered from the records without a model. */
export const PROFILES = {
  executive_orchestrator: { ask: 'شنو الفرق بين الضمان والصيانة', makes: 'يفهم الطلب ويوزعه على الموظف المختص ويسلّم جوابًا واحدًا', cannot: [NO_SEND, 'لا يغيّر الصلاحيات ولا يعتمد بدل الأشخاص'] },
  executive_assistant: { ask: 'ذكرني باجر الساعة 10 أتصل بالمورد', rules: true, cannot: ['غير مرتبط بتقويم الهاتف أو البريد الإلكتروني', NO_SEND] },
  coordination_officer: { ask: 'شكو مهام مكررة', rules: true, cannot: ['يرى المسجل في النظام فقط، لا ما يُتفق عليه خارجه', 'لا يكتشف وحده اعتماد ملف على آخر ما لم يُربطا'] },
  knowledge_manager: { ask: 'شنو الأسئلة المفتوحة', rules: true, cannot: ['لا يعتمد معلومة مشتركة: الاعتماد لصاحب الصلاحية', 'لا يكشف تعارض المعاني، بل تعارض الأرقام فقط'] },
  document_controller: { ask: 'شنو أحدث نسخة من العقد', rules: true, cannot: ['لا يعرف أن وثيقة أُرسلت أو وُقّعت ما لم يُسجَّل ذلك', 'قراءة الملفات المصورة تحتاج تأكيدًا بشريًا'] },
  project_manager: { ask: 'شنو وضع المشاريع', rules: true, cannot: ['لا يرى وضع الموقع: يعرف ما سُجّل فقط', 'لا يعد جدولًا زمنيًا للتنفيذ بعد'] },
  operations_manager: { ask: 'شنو المهام المتأخرة', rules: true, cannot: ['يرى الأعمال المسجلة كمهام ومشاريع فقط', 'لا يغيّر المواعيد ولا يعيد توزيع العمل بنفسه'] },
  hvac_engineer: { ask: 'احسب حمل التكييف لقاعة', makes: 'يناقش أنظمة التكييف واختيارها كمسودة', cannot: [ENGINEER, DRAWINGS, 'ليس لديه برنامج لحساب الأحمال'] },
  fire_engineer: { ask: 'أريد قائمة معدات إطفاء حريق لمخزن', makes: 'يحدد نطاق أعمال الحريق كمسودة', cannot: [ENGINEER, DRAWINGS, 'لا يؤكد متطلبات الكود دون مرجع: يذكرها للتأكيد'] },
  elevator_engineer: { ask: 'شنو مواصفات مصعد لبناية خمس طوابق', makes: 'يحدد مواصفات المصاعد ونواقصها كمسودة', cannot: [ENGINEER, DRAWINGS, 'لا يقدّر أبعاد البئر دون مخطط أو كشف المصنع'] },
  bms_engineer: { ask: 'اختار نظام إدارة المباني BMS لبرج', makes: 'يحدد نطاق أنظمة إدارة المباني كمسودة', cannot: [ENGINEER, DRAWINGS, 'غير مرتبط بأي نظام مبنى يعمل فعليًا'] },
  quantity_surveyor: { ask: 'جهز جدول كميات للمشروع', makes: 'يرتب الكميات المكتوبة في الملفات كمسودة', cannot: [ENGINEER, DRAWINGS] },
  technical_researcher: { ask: 'سويلي بحث فني عن عزل الدكت', makes: 'يلخص المعلومات الفنية ويفصل ما في ملفاتنا عن المعلومات العامة', cannot: ['لا يفتح الإنترنت بنفسه: البحث الموثق عند الباحث العميق', 'لا يؤكد وكالة أو شهادة دون وثيقة'] },
  engineering_reviewer: { ask: 'راجع هذا التصميم فنياً', makes: 'يسرد ملاحظات على الوحدات والكميات والأرقام بلا مصدر', cannot: ['لا يعتمد عملًا: الاعتماد للمهندس المسؤول', DRAWINGS] },
  financial_analyst: { ask: 'سوي تحليل مالي للمشروع', makes: 'يحلل الأرقام المذكورة في ملفاتنا', cannot: [BOOKS, 'لا يحسب ربحًا من فرق عرضين دون كلف كاملة'] },
  accounting_assistant: { ask: 'شنو دفعات العقد المستحقة', makes: 'يستخرج الدفعات والفواتير من الملفات', cannot: [BOOKS, 'لا يعرف أن دفعة استُلمت ما لم يُسجَّل ذلك'] },
  procurement_specialist: { ask: 'قارن عروض الموردين للمضخات', makes: 'يقارن عروض الموردين المحفوظة', cannot: [PRICES, NO_SEND, 'لا يصدر أمر شراء'] },
  supplier_relations: { ask: 'منو من الموردين ما رد علينا', makes: 'يلخص ما هو مسجل عن المورد ويكتب مسودة متابعة', cannot: [NO_SEND, 'لا يرى البريد: يعرف ردود الموردين المسجلة فقط'] },
  sales_agent: { ask: 'تابع ويا الزبون بخصوص العرض', makes: 'يلخص ما هو مسجل عن العميل ويكتب مسودة متابعة', cannot: [NO_SEND, 'ليس لديه سجل عملاء مستقل بعد'] },
  quotation_specialist: { ask: 'جهز عرض سعر للمشروع', makes: 'يكتب مسودة عرض السعر نصًا', cannot: [PRICES, 'لا يوقّع عرضًا ولا يختمه ولا يرسله'] },
  contract_reviewer: { ask: 'راجع العقد وطلع الالتزامات', makes: 'يستخرج الالتزامات والدفعات والمخاطر من نص العقد', cannot: ['ليس رأيًا قانونيًا: القرار للمحامي وصاحبة الشركة', 'لا يوقّع ولا يعدّل العقد الأصلي'] },
  cost_estimator: { ask: 'قدر كلفة المشروع', makes: 'يجمع كلف المشاريع السابقة أساسًا لتقدير أولي', cannot: [PRICES, 'تقديره ليس سعرًا للعميل'] },
  deep_researcher: { ask: 'سويلي بحث معمق عن عزل الأنابيب', makes: 'يحوّل الطلب إلى سؤال واضح وخطة بحث', cannot: ['لا يبدأ بحثًا مدفوعًا قبل الموافقة على حد كلفته'] },
  business_developer: { ask: 'شنو فرص العمل الجديدة بمجال التبريد', makes: 'يصف الفرصة وما ينقصها وأصغر خطوة أولى', cannot: ['لا يتواصل مع أحد ولا يبدأ حملة', 'أي رقم للسوق بلا مصدر هو افتراض'] },
  market_intelligence: { ask: 'منو المنافسين بمجال المصاعد', makes: 'يرتب ما نعرفه عن المنافسين والمناقصات', cannot: ['لا يراقب السوق أو المناقصات تلقائيًا', PRICES] },
  automation_engineer: { ask: 'شنو الشغل اللي يتكرر', rules: true, makes: 'يقترح أتمتة للخطوة المتكررة', cannot: ['يقترح فقط: لا يبني أتمتة ولا يشغّلها', 'يرى العمل المسجل كمهام وطلباتك له فقط'] },
  software_developer: { ask: 'اكتبلي سكربت يرتب الملفات', makes: 'يكتب نص الكود في الجواب', cannot: ['لا يعدّل أنظمة الشركة أو الموقع', 'لا يجرّب الكود داخل المحادثة'] },
  skills_developer: { ask: 'راجع المهارات', rules: true, makes: 'يصف مهارة جديدة ومثالًا لاختبارها', cannot: ['لا يضيف مهارة ولا يعتمدها بنفسه', 'لا يحكم على جودة الملفات الناتجة'] },
  marketing_agent: { ask: 'سوي خطة تسويق للشهر الجاي', makes: 'يكتب خطة حملة ومحتوى كمسودة', cannot: [NO_PUBLISH, 'غير مرتبط بعد بوكيل الإعلام ولا بنتائج المنشورات'] },
  content_creator: { ask: 'اكتب منشور عن الصيانة', makes: 'يكتب نصوصًا بالعربية والإنجليزية والكردية كمسودة', cannot: [NO_PUBLISH, 'النص الكردي يحتاج قارئًا كرديًا'] },
  graphic_designer: { ask: 'صمم بوستر لقسم التكييف', makes: 'يكتب وصفًا للتصميم: المقاس والنص والألوان والشعار', cannot: ['لا يرسم صورًا ولا يولّدها بعد', NO_PUBLISH] },
  presentation_specialist: { ask: 'جهز عرض تقديمي عن الشركة', makes: 'يكتب مخطط الشرائح', cannot: ['لا يضع أسماء عملاء أو أسعارًا ما لم تُطلب'] },
  quality_assurance: { ask: 'دقق الملف قبل ما أدزه', makes: 'يطابق الملف مع الطلب ومصادره ويسرد الملاحظات', cannot: ['لا يعتمد ولا يصحح بصمت: القرار لشخص', 'المراجعة المستقلة للأعمال الثقيلة مدفوعة وتحتاج موافقة'] },
  risk_analyst: { ask: 'شنو مخاطر هذا المشروع', rules: true, makes: 'يرتب المخاطر حسب خطورتها', cannot: ['لا يرى وضع الموقع ولا السوق ولا الوضع المالي للطرف الآخر', 'قائمته ليست تقييمًا كاملًا'] },
  security_reviewer: { ask: 'راجع الأمان', rules: true, cannot: ['لا يغيّر الصلاحيات', 'لا يرى محاولات الدخول من خارج النظام ولا يفحص الشبكة أو الكود'] },
};

/** Whether long work can really run now, and what is missing if not. */
export async function heavyWork(env, scope = {}) {
  const db = env.HQ_DB;
  if (!(await getSetting(db, 'feature.heavy_tasks', scope, true))) return { ready: false, code: 'heavy_off', why: 'الأعمال الثقيلة موقوفة من الإعدادات' };
  const on = (await db.prepare('SELECT name FROM exec_runtimes WHERE enabled = 1').all()).results || [];
  const ready = on.some(({ name }) => (name === 'mock' ? env.ENVIRONMENT !== 'production' : runtimes[name]?.networks.length && runtimes[name].secrets.every((s) => env[s])));
  return ready ? { ready: true } : { ready: false, code: 'runtime', why: 'بيئة التنفيذ المعزولة لإعداد الملفات والدراسات غير مفعّلة بعد' };
}

/** { role name: { can, cannot, waiting: [{ code, text }], ask, without_ai } }, codes: off, ai, heavy_off, runtime, skill, web.
 *  No model call and no query per role: the page asks for all of them every few seconds. */
export async function roleProfiles(env, user) {
  const db = env.HQ_DB, roles = await listRoles(db, user);
  const heavy = await heavyWork(env), usable = new Set((await listSkills(env)).map((s) => s.name));
  const web = (await getSetting(db, 'feature.internet_research', {}, true)) && (await getSetting(db, 'feature.deep_research', {}, false));
  const ai = (await checkBudget(db, 0)).ok && !!env.ANTHROPIC_API_KEY;
  return Object.fromEntries(roles.map((r) => {
    const p = PROFILES[r.name] || { cannot: [] }, tools = r.definition.tools || [], can = new Set(p.makes ? [p.makes] : []), waiting = [], wait = (code, text) => waiting.push({ code, text });
    for (const t of tools) if (ABILITIES[t]) can.add(ABILITIES[t]);
    if (r.status === 'disabled') wait('off', 'موقوف حاليًا بقرار من صاحب الصلاحية');
    if (!ai) wait('ai', p.rules ? 'الذكاء الاصطناعي غير متاح الآن: يجيب عن الطلبات القصيرة من السجلات فقط' : 'الذكاء الاصطناعي غير متاح الآن، فلا يستطيع العمل');
    if (tools.includes(HEAVY)) {
      const skills = r.definition.skills || [], off = skills.filter((s) => !usable.has(s)), noWeb = !web && skills.some((s) => WEB.includes(s));
      if (!heavy.ready) wait(heavy.code, heavy.why);
      if (off.length) wait('skill', `مهارات غير متاحة بعد: ${off.map((s) => SKILL[s] || s).join('، ')}`);
      if (noWeb) wait('web', 'البحث المعمق في الإنترنت موقوف من الإعدادات');
      const works = skills.filter((s) => usable.has(s) && !(noWeb && WEB.includes(s)));
      if (heavy.ready && ai && (works.length || !skills.length)) can.add(works.length ? `يعد ${works.map((s) => SKILL[s] || s).join(' و')} كعمل طويل، بعد الموافقة على حد الكلفة` : 'ينفذ عملًا طويلًا في بيئة معزولة، بعد الموافقة على حد الكلفة');
    }
    return [r.name, { can: [...can], cannot: [...p.cannot], waiting, ask: p.ask || null, without_ai: !!p.rules }];
  }));
}

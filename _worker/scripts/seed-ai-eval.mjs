// STAGING ONLY. Writes SQL for a fictional, clearly labelled test dataset («تجريبي») used to measure
// Maha (the workspace assistant) before and after a change: token use, cost and answer quality.
// It is never company data. Every row it adds uses ids from 9001 or memory uids starting "01TEST",
// so `--clean` removes exactly these rows again.
//
//   node _worker/scripts/seed-ai-eval.mjs [--now 2026-12-13T09:00:00Z] > eval.sql
//   npx wrangler d1 execute albahrany-db-staging --env staging --remote --file eval.sql
//   node _worker/scripts/seed-ai-eval.mjs --clean > clean.sql      (removes it)
//
// The fixed questions and the facts each answer needs are in _worker/test/ai-eval/questions.json.
import { searchText } from '../src/lib/memory.js';

const args = process.argv.slice(2);
const at = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const NOW = Date.parse(at('--now') || new Date().toISOString());
const H = 3600e3, D = 24 * H;
const iso = (ms) => new Date(ms).toISOString();
const q = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
const out = [];
const ins = (table, row) => out.push(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(q).join(', ')});`);

if (args.includes('--clean')) {
  console.log([
    "DELETE FROM mem_versions WHERE record_id IN (SELECT id FROM mem_records WHERE uid LIKE '01TEST%');",
    "DELETE FROM mem_records WHERE uid LIKE '01TEST%';",
    'DELETE FROM mem_projects WHERE project_id >= 9001 AND project_id < 9100;',
    'DELETE FROM ws_events WHERE id >= 9001 AND id < 10000;',
    'DELETE FROM ws_chat WHERE project_id >= 9001 AND project_id < 9100;',
    'DELETE FROM ws_files WHERE id >= 9001 AND id < 10000;',
    'DELETE FROM ws_checklist WHERE project_id >= 9001 AND project_id < 9100;',
    'DELETE FROM ws_folders WHERE id >= 9101 AND id < 9400;',
    'DELETE FROM ws_folders WHERE id >= 9001 AND id < 9100;',
  ].join('\n'));
  process.exit(0);
}

const PEOPLE = ['ahmed', 'sara', 'omar', 'zainab', 'ali'].map((n) => n + '@eval.example');
const who = (i) => PEOPLE[i % PEOPLE.length];

// ------------------------------------------------------------------ projects and folders
const PROJECTS = [
  { id: 9001, name: 'تجريبي — مستشفى النور (تبريد مركزي)', topic: 'تبريد' },
  { id: 9002, name: 'تجريبي — برج الرافدين (منظومة إطفاء)', topic: 'إطفاء' },
  { id: 9003, name: 'تجريبي — مجمع الياسمين السكني (مصاعد)', topic: 'مصاعد' },
  { id: 9004, name: 'تجريبي — فندق دجلة (BMS)', topic: 'BMS' },
  { id: 9005, name: 'تجريبي — مول الكرادة (تكييف وتهوية)', topic: 'تكييف' },
  { id: 9006, name: 'تجريبي — جامعة البصرة (صيانة)', topic: 'صيانة' },
];
const SUBS = ['العروض', 'المخططات', 'العقود', 'المراسلات', 'الصور'];
let folderId = 9101;
const subOf = {};
for (const [pi, p] of PROJECTS.entries()) {
  ins('ws_folders', { id: p.id, parent_id: null, name: p.name, created_at: iso(NOW - (60 + pi * 5) * D), created_by: who(pi) });
  subOf[p.id] = {};
  for (const s of SUBS) { subOf[p.id][s] = folderId; ins('ws_folders', { id: folderId++, parent_id: p.id, name: s, created_at: iso(NOW - 58 * D), created_by: who(pi + 1) }); }
}

// ------------------------------------------------------------------ checklists (about 35 items each)
const OPEN = [
  'توريد %t: انتظار تأكيد المورد على موعد الشحن', 'مراجعة مخططات %t الطابق الثالث', 'تقديم عينة مواد %t للموافقة',
  'استلام كتاب الموافقة من الاستشاري على %t', 'تحديث جدول الكميات لأعمال %t', 'فحص ضغط الأنابيب في المنطقة B',
  'تركيب لوحات التحكم في غرفة المضخات', 'تجهيز تقرير التقدم الأسبوعي', 'متابعة دفعة المستخلص الثالث',
  'تنسيق مع المقاول المدني بخصوص الفتحات', 'طلب مواد العزل الحراري', 'توريد صمامات الموازنة ناقص 12 قطعة',
  'اختبار التشغيل التجريبي لوحدات %t', 'تدريب فريق الصيانة لدى المالك', 'تسليم كتالوجات المعدات للاستشاري',
  'إصلاح ملاحظات زيارة الموقع الأخيرة', 'تحديد موعد الفحص مع الدفاع المدني', 'تأكيد مواصفات الكابلات مع المصمم',
  'توريد مراوح شفط الحمامات', 'مراجعة عرض المورد البديل', 'استلام شهادات المنشأ للمعدات',
  'تحديث المخطط التنفيذي بعد التعديل', 'متابعة رد المالك على أمر التغيير', 'تثبيت حساسات الحرارة في الممرات',
  'فحص العزل الكهربائي للمحركات',
];
const DONE = ['توقيع العقد', 'استلام الموقع', 'اعتماد المخططات الأولية', 'تقديم جدول الأعمال', 'فتح حساب المشروع',
  'طلب المعدات الرئيسية', 'اجتماع الانطلاق', 'تقديم خطة السلامة', 'اعتماد المورد الرئيسي', 'تسليم المخطط العام'];
let itemId = 9001;
for (const [pi, p] of PROJECTS.entries()) {
  OPEN.forEach((t, i) => {
    const c = NOW - (40 - i) * D, u = NOW - Math.max(1, (25 - i)) * D;
    ins('ws_checklist', { id: itemId++, project_id: p.id, text: t.replace('%t', p.topic), done: 0, created_at: iso(c), created_by: who(i + pi), updated_at: iso(u), updated_by: who(i + pi + 1) });
  });
  DONE.forEach((t, i) => {
    ins('ws_checklist', { id: itemId++, project_id: p.id, text: t, done: 1, created_at: iso(NOW - (50 - i) * D), created_by: who(i), updated_at: iso(NOW - (30 - i * 2) * D), updated_by: who(i + 2) });
  });
}

// ------------------------------------------------------------------ files (approved for Maha, and not)
const FILES = [
  ['العروض', 'عرض سعر المولدة الاحتياطية 500 KVA.pdf', 'quotation', 'عرض المورد للمولدة الاحتياطية مع التركيب', 1],
  ['العروض', 'عرض سعر مضخات المياه المبردة.pdf', 'quotation', 'عرض المضخات مع ضمان سنتين', 1],
  ['العقود', 'عقد التنفيذ الموقع.pdf', 'contract', 'العقد الرئيسي مع المالك', 1],
  ['المخططات', 'مخطط الطابق الثالث - تعديل 2.dwg', 'drawing', 'المخطط المعدل بعد ملاحظات الاستشاري', 1],
  ['المخططات', 'مخطط غرفة المضخات.pdf', 'drawing', null, 1],
  ['المراسلات', 'كتاب الاستشاري بخصوص العينات.pdf', 'correspondence', 'ملاحظات الاستشاري على عينات العزل', 1],
  ['الصور', 'صور الموقع الأسبوع الماضي.jpg', 'image', null, 1],
  ['العروض', 'جدول الكميات المحدث.xlsx', 'boq', 'الكميات بعد أمر التغيير الأول', 1],
  ['المراسلات', 'رسالة المورد الداخلية.pdf', 'correspondence', 'مراسلة داخلية غير معتمدة', 0],
  ['العروض', 'مسودة عرض لم يعتمد.pdf', 'quotation', null, 0],
  ['الصور', 'صور شخصية للفريق.jpg', 'image', null, 0],
  ['العقود', 'ملحق العقد - مسودة.docx', 'contract', 'مسودة لم توقع', 0],
];
let fileId = 9001;
for (const [pi, p] of PROJECTS.entries()) {
  FILES.forEach(([sub, name, cat, desc, ok], i) => {
    const c = NOW - (3 + i * 2 + pi) * D;
    const fid = fileId++;
    ins('ws_files', { id: fid, r2_key: 'eval-no-object/' + fid, folder_id: subOf[p.id][sub], name, size: 250000 + i * 1000, type: name.endsWith('.pdf') ? 'application/pdf' : '', created_at: iso(c), created_by: who(i + pi),
      category: cat, description: desc, ai_ok: ok, ai_ok_by: ok ? who(pi) : null, ai_ok_at: ok ? iso(c + H) : null });
  });
}

// ------------------------------------------------------------------ chat: saved (★) and ordinary messages
const SAVED = [
  'تقرر اعتماد المورد الجديد للمضخات بعد مقارنة العروض', 'الاستشاري طلب تعديل مسار مجاري الهواء في الطابق الثالث',
  'نحتاج كتاب تمديد مدة التنفيذ أسبوعين بسبب تأخر الشحنة', 'المالك وافق على أمر التغيير الأول بقيمة 18,500 دولار',
  'يجب إيقاف أعمال العزل حتى وصول العينة المعتمدة', 'المورد يقول الشحنة تصل ميناء أم قصر نهاية الشهر',
  'اقتراح: نغير نوع الصمامات إلى نوع أوروبي أقل كلفة صيانة', 'بانتظار رد الدفاع المدني على مخطط الإخلاء',
  'اعتمدنا جدول الصيانة الوقائية الشهري', 'ملاحظة: ضغط التشغيل الفعلي أعلى من التصميم بنسبة بسيطة',
  'تم الاتفاق على أن يتولى أحمد متابعة الشحنة', 'نفذوا الفحص قبل الصب، لا تأجيل',
];
const ORDINARY = ['صباح الخير، وصلت للموقع', 'منو عنده رقم المورد؟', 'الصور بالمجلد', 'تمام', 'الاجتماع بعد الظهر؟',
  'الكهرباء مقطوعة بالموقع ساعتين', 'اكو تأخير بسيط بالعمال اليوم', 'شكرا', 'راح أرسل التقرير بالمساء', 'وصلت المواد'];
let chatId = 9001;
for (const [pi, p] of PROJECTS.entries()) {
  let rev = 1;
  SAVED.forEach((t, i) => {
    const c = NOW - (20 - i) * D - pi * H;
    ins('ws_chat', { id: chatId++, project_id: p.id, rev: rev++, cid: 'eval-' + chatId, author: who(i + pi), text: t, created_at: iso(c), expires_at: null, important_by: who(i + pi + 1), important_at: iso(c + 2 * H) });
  });
  for (let i = 0; i < 30; i++) {
    const c = NOW - (6 * D) + i * 4 * H;
    ins('ws_chat', { id: chatId++, project_id: p.id, rev: rev++, cid: 'eval-' + chatId, author: who(i + pi), text: ORDINARY[i % ORDINARY.length], created_at: iso(c), expires_at: iso(c + 7 * D), important_by: null, important_at: null });
  }
}

// ------------------------------------------------------------------ agenda
const day0 = new Date(NOW + 3 * H).toISOString().slice(0, 10); // Baghdad date of NOW
const bdDate = (n) => new Date(Date.parse(day0 + 'T00:00:00Z') + n * D).toISOString().slice(0, 10);
const bdAt = (n, hour) => iso(Date.parse(bdDate(n) + 'T00:00:00Z') + (hour - 3) * H); // Baghdad clock -> UTC
const EVENTS = [
  [9001, 'meeting', 'اجتماع تنسيق مع الاستشاري', 1, 10], [9001, 'deadline', 'تسليم مخططات التنفيذ النهائية', 4, null],
  [9001, 'delivery', 'وصول شحنة المضخات', 9, 9], [9002, 'site_visit', 'زيارة الدفاع المدني للموقع', 2, 11],
  [9002, 'deadline', 'تسليم تقرير فحص المرشات', -3, null], [9003, 'payment', 'استحقاق الدفعة الثانية', 6, null],
  [9003, 'meeting', 'اجتماع مع المالك', 0, 13], [9004, 'quotation', 'تسليم عرض سعر توسعة BMS', 3, 12],
  [9005, 'supplier', 'متابعة مورد الوحدات', -1, 10], [9005, 'deadline', 'إنهاء أعمال الطابق الأرضي', 12, null],
  [9006, 'appointment', 'موعد صيانة دورية', 5, 9], [null, 'meeting', 'اجتماع الإدارة الشهري', 7, 10],
  [null, 'other', 'تجديد إجازة الشركة', 20, null], [9002, 'delivery', 'توريد خزانات الماء', -8, 8],
];
let evId = 9001;
for (const [pid, cat, title, n, hour] of EVENTS) {
  const allDay = hour == null;
  const startAt = allDay ? null : bdAt(n, hour), endAt = allDay ? null : bdAt(n, hour + 1);
  const span0 = allDay ? iso(Date.parse(bdDate(n) + 'T00:00:00Z') - 3 * H) : startAt;
  const span1 = allDay ? iso(Date.parse(bdDate(n + 1) + 'T00:00:00Z') - 3 * H) : endAt;
  ins('ws_events', { id: evId++, title, category: cat, project_id: pid, location: null, description: null, all_day: allDay ? 1 : 0,
    start_at: startAt, end_at: endAt, start_date: allDay ? bdDate(n) : null, end_date: allDay ? bdDate(n + 1) : null, span_start: span0, span_end: span1,
    remind_minutes: null, remind_at: null, push_at: null, reminded_at: null, status: 'active', source: 'manual',
    created_at: iso(NOW - 10 * D), created_by: who(evId), updated_at: iso(NOW - 10 * D), updated_by: who(evId) });
}

// ------------------------------------------------------------------ corporate memory (storage github, so Maha may use it, but sync_state 'none': never mirrored)
let uidN = 0;
const uid = () => '01TEST' + String(++uidN).padStart(20, '0');
let recId = 9001; // mem_records ids
const MEM = [
  ['company', null, 'policy', 'policies', 'سياسة فترة الضمان على منظومات التبريد المركزي', 'تبريد، ضمان', 'confirmed',
    'فترة الضمان على منظومات التبريد المركزي التي تنفذها الشركة سنتان من تاريخ الاستلام الابتدائي، وتشمل القطع والعمالة، ولا تشمل الأضرار الناتجة عن سوء الاستخدام أو انقطاع الصيانة الدورية.'],
  ['company', null, 'process', 'business-processes', 'إجراء اعتماد عرض السعر قبل الإرسال', 'عروض، اعتماد', 'confirmed',
    'كل عرض سعر تزيد قيمته على 50,000 دولار يراجعه مدير المبيعات ثم المدير الفني قبل الإرسال. يحفظ العرض المرسل في مجلد العروض للمشروع.'],
  ['company', null, 'management_decision', 'management-decisions', 'قرار اعتماد مورّدين اثنين على الأقل لكل معدة رئيسية', 'مورد، شراء', 'decision',
    'تقرر ألا تُشترى أي معدة رئيسية (مضخات، مبردات، مولدات) قبل الحصول على عرضين على الأقل من موردين مختلفين.'],
  ['company', null, 'lesson', 'lessons-learned', 'درس: فحص العزل قبل إغلاق السقوف', 'عزل، سقوف', 'confirmed',
    'في مشروع سابق أُغلقت السقوف قبل فحص العزل فاضطررنا لفتحها. يُفحص العزل ويُوثّق بالصور قبل أي إغلاق.'],
  ['company', null, 'supplier', 'suppliers', 'ملاحظات على مورد الصمامات الأوروبية', 'صمامات، مورد', 'opinion',
    'رأي فريق الصيانة: الصمامات الأوروبية أعلى سعرًا بنحو 15% لكن أعطالها أقل. لم يُتخذ قرار بعد.'],
  ['company', null, 'engineering', 'engineering-knowledge', 'حساب سعة المضخات للمياه المبردة', 'مضخات، تصميم', 'confirmed',
    'تُحسب سعة مضخة المياه المبردة من الحمل الحراري وفرق الحرارة 5.5 درجة مئوية، مع هامش 10% للضغط.'],
  ['project', 9001, 'specification', 'project', 'مواصفة مضخات المياه المبردة لمستشفى النور', 'مضخات', 'decision',
    'المضخات المعتمدة: نوع طرد مركزي مزدوج، 3 مضخات عاملة وواحدة احتياط، بمحركات IE3.'],
  ['project', 9001, 'price', 'project', 'سعر المضخات المتفق عليه', 'مضخات، سعر', 'confirmed',
    'السعر المتفق عليه مع المورد 42,000 دولار للمضخات الأربع شامل التوريد للموقع.'],
  ['project', 9002, 'instruction', 'project', 'تعليمات الدفاع المدني لمخطط الإخلاء', 'إطفاء، إخلاء', 'confirmed',
    'الدفاع المدني يشترط لوحات إرشاد مضيئة عند كل مخرج وفحص المرشات قبل الزيارة.'],
  ['project', 9003, 'agreement', 'project', 'اتفاق جدول الدفعات للمصاعد', 'دفعات', 'confirmed',
    'الدفعة الثانية 30% عند وصول المصاعد إلى الموقع، والثالثة 20% عند التشغيل.'],
  ['project', 9005, 'open_issue', 'project', 'مسألة مفتوحة: ضغط الهواء في الطابق الأرضي', 'تكييف', 'uncertain',
    'القياسات تظهر ضغطًا أقل من التصميم في الطابق الأرضي. السبب غير مؤكد.'],
];
const projUid = {};
const uids = [];
for (const [i, [scope, pid, type, area, title, tags, certainty, body]] of MEM.entries()) {
  const id = recId++, u = uid(), c = iso(NOW - (30 - i) * D);
  uids.push(u);
  if (pid && !projUid[pid]) { projUid[pid] = uid(); ins('mem_projects', { project_id: pid, uid: projUid[pid] }); }
  ins('mem_records', { id, uid: u, scope, project_id: pid, project_uid: pid ? projUid[pid] : null, area, type, storage: 'github', status: 'active', current_version: 1,
    supersedes: null, superseded_by: null, source_ref: 'manual', original_author: who(i), search_text: searchText({ title, tags, body }), created_at: c, updated_at: c, sync_state: 'none' });
  ins('mem_versions', { record_id: id, version: 1, title, body, tags, certainty, type, status: 'approved', author: who(i), created_at: c, decided_by: who(i + 1), decided_at: c });
}
// a superseded specification: the old pump spec for Al-Noor, replaced by the one above (record 9007)
{
  const id = recId++, u = uid(), c = iso(NOW - 45 * D);
  const title = 'مواصفة مضخات المياه المبردة (النسخة الأولى)', tags = 'مضخات', body = 'المضخات: نوع طرد مركزي أحادي، مضختان عاملتان وواحدة احتياط.';
  ins('mem_records', { id, uid: u, scope: 'project', project_id: 9001, project_uid: projUid[9001], area: 'project', type: 'specification', storage: 'github', status: 'superseded', current_version: 1,
    supersedes: null, superseded_by: uids[6], source_ref: 'manual', original_author: who(0), search_text: searchText({ title, tags, body }), created_at: c, updated_at: c, sync_state: 'none' });
  ins('mem_versions', { record_id: id, version: 1, title, body, tags, certainty: 'decision', type: 'specification', status: 'approved', author: who(0), created_at: c, decided_by: who(1), decided_at: c });
  out.push(`UPDATE mem_records SET supersedes = ${q(u)} WHERE uid = ${q(uids[6])};`);
}

console.log(out.join('\n'));

// What each heavy skill does and what is known about it, in plain Arabic, for the skills library page.
// Keep it honest: `tested` says only what was really checked, `notTested` what a person should not
// assume. Whether a skill has ever worked in the real sandbox is counted from the jobs, not written here.
import { requirePermission } from '../permissions.js';
import { PACKAGES } from './packages.js';
import { CHECKED } from './checked.js';

const OFFICE = 'فتح الملفات ببرامج مايكروسوفت نفسها. الفحص صار ببرنامج LibreOffice.';
export const ABOUT = {
  docx: {
    title: 'مستندات وورد', does: 'يكتب ويعدل ويقرأ ملفات وورد، بالعربي والإنگليزي.',
    tested: 'اتجاه العربي والجداول والتعديل على ملف موجود، بملفات مخترعة.', notTested: OFFICE,
  },
  xlsx: {
    title: 'جداول إكسل', does: 'يسوي جداول الكميات والمقارنات والحسابات بمعادلات حية، ويكشف أخطاءها.',
    tested: 'حساب المعادلات واكتشاف الأخطاء، بملفات مخترعة. وتشغيل حقيقي واحد بالبيئة المعزولة بقائمة مخترعة من أربعة بنود.', notTested: OFFICE,
  },
  pptx: {
    title: 'عروض باوربوينت', does: 'يسوي العروض التقديمية ويعدلها، من الصفر أو على قالب.',
    tested: 'النص والجداول العربية وفحص سلامة الملف، بمحتوى مخترع.', notTested: 'ترتيب أعمدة الجداول العربية داخل باوربوينت نفسه.',
  },
  pdf: {
    title: 'ملفات PDF', does: 'يقرأ ملفات PDF ويدمجها ويقسمها ويعبي استماراتها.',
    tested: 'القراءة وتعبئة الاستمارات، بملفات مخترعة.', notTested: 'دقة قراءة المستندات العربية الممسوحة بالسكنر.',
  },
  company_docs: {
    title: 'مستندات الشركة', does: 'يسوي العروض والعقود والملاحق والتقارير بترويسة الشركة، ويغير السعر وحده بدون ما يلمس الباقي. ما يحط توقيع ولا ختم.',
    tested: 'حساب المجاميع وتغيير السعر وشكل الترويسة، بمحتوى مخترع.', notTested: 'عرض أو عقد حقيقي للشركة، و' + OFFICE,
  },
  research: {
    title: 'البحث بالإنترنت', does: 'يبحث عن سؤال ويرجع كل معلومة ويا مصدرها وتاريخها، ويفصل المعلومة عن الاستنتاج والافتراض.',
    tested: 'قواعد السجل، وفحص المصادر على صفحات مخترعة.', notTested: 'صفحات حقيقية من الإنترنت. وملفات PDF ما يتأكد منها الفحص.',
  },
  study: {
    title: 'الدراسة الكاملة', does: 'تقرير، ومقارنة منافسين وموردين، ونموذج مالي بالإكسل، وعرض، ويفحص إذا أرقامها متطابقة.',
    tested: 'الحسابات مقارنة بحساب يدوي، وتطابق الملفات، بأرقام مخترعة.', notTested: 'دراسة حقيقية وكلفتها الفعلية.',
  },
};

/** When this package last built its sample in a development session with every check passed, and what was checked. Null when that was another package. */
export function lastCheck(name, checked = CHECKED) {
  const c = checked[name];
  return c && c.sha256 === PACKAGES[name]?.sha256 ? { at: c.at, checks: c.checks } : null;
}

/** For the skills library page. realRuns counts finished jobs in a real sandbox; the scripted one for tests is left out. */
export async function skillsLibrary(env, user) {
  await requirePermission(env.HQ_DB, user, 'job.read');
  const rows = (await env.HQ_DB.prepare(`SELECT s.name, s.status, s.current_version version,
      (SELECT COUNT(*) FROM exec_jobs j WHERE j.status = 'done' AND j.runtime != 'mock' AND EXISTS (SELECT 1 FROM json_each(j.skills) x WHERE json_extract(x.value, '$.name') = s.name)) realRuns
      FROM skills s WHERE s.environment = 'heavy' AND s.status != 'retired' ORDER BY s.rowid`).all()).results || [];
  return rows.map((r) => ({ ...r, lastCheck: lastCheck(r.name), ...(ABOUT[r.name] || { title: r.name, does: null, tested: null, notTested: null }) }));
}

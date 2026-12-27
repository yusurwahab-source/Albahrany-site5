// One complete sample for each skill, built from invented content with the packed skill itself, and
// checked. The unit tests build them on every run; skills/check.mjs records that they passed.
// A sample returns the files it made and, in plain Arabic, what was checked: say nothing here that
// is not asserted right above it.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { sandbox, sh } from '../../test/unit/skills.fixtures.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
const here = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const INVENTED = 'مثال بمحتوى مخترع';
const has = (text, ...parts) => { for (const p of parts) assert.ok(text.includes(p), `not found: ${p}`); };
const docxText = (s, f) => s.python(`import docx
d = docx.Document(${JSON.stringify(f)})
print("\\n".join(p.text for p in d.paragraphs))
for t in d.tables:
    for r in t.rows: print(" | ".join(c.text for c in r.cells))`);
/** The file against the Office file format's own rules, with the docx or pptx skill's validator. */
const valid = (s, kind, f) => { const v = sandbox(kind); assert.match(v.ok(v.run('office/validate.py', s.path(f))), /PASSED/); };

export const SAMPLES = {
  docx() {
    const s = sandbox('docx');
    s.python(`
from docx import Document
from rtl import a4, ltr, rtl_document
d = Document()
d.add_heading("مذكرة فنية", 1)
d.add_paragraph("${INVENTED}")
d.add_paragraph("قدرة كل وحدة " + ltr("50 kW") + "، والعدد " + ltr("4") + ".")
for x in ("فحص التوصيلات", "قياس تدفق الهواء"): d.add_paragraph(x, style="List Bullet")
t = d.add_table(3, 3, style="Table Grid")
for c, v in zip([c for r in t.rows for c in r.cells], ["المادة", "الكمية", "الملاحظة", "وحدة مناولة", "4", "مثال", "مروحة", "2", "مثال"]): c.text = v
a4(d); rtl_document(d); d.save("sample.docx")
`);
    valid(s, 'docx', 'sample.docx');
    has(docxText(s, 'sample.docx'), INVENTED, 'وحدة مناولة | 4 | مثال');
    assert.match(s.python('import docx\nprint(docx.Document("sample.docx").tables[0]._tbl.xml)'), /bidiVisual/);
    s.pdf('sample.docx');
    assert.match(s.ok(sh('pdfinfo', ['sample.pdf'], s.work)), /A4/);
    return { s, files: ['sample.docx'], checks: ['الملف سليم حسب قواعد وورد', 'الجدول من اليمين لليسار', 'ينفتح ويتحول إلى PDF بحجم A4'] };
  },

  xlsx() {
    const s = sandbox('xlsx');
    s.python(`
from openpyxl import Workbook
w = Workbook(); x = w.active; x.title = "الكميات"; x.sheet_view.rightToLeft = True
x.append(["المادة", "الكمية", "السعر USD", "المجموع USD"])
for n, row in enumerate([("وحدة مناولة", 4, 1200), ("مروحة", 2, 350.5), ("مجرى هواء", 85, 12)], 2): x.append([*row, f"=B{n}*C{n}"])
x.append(["المجموع", None, None, "=SUM(D2:D4)"]); x.append(["${INVENTED}"])
w.save("sample.xlsx")
`);
    const r = JSON.parse(s.ok(s.run('recalc.py', 'sample.xlsx')));
    assert.equal(r.status, 'success');
    near(Number(s.python('from openpyxl import load_workbook\nprint(load_workbook("sample.xlsx", data_only=True).active["D5"].value)')), 6521);    // 4800 + 701 + 1020, by hand
    assert.equal(s.python('from openpyxl import load_workbook\nprint(load_workbook("sample.xlsx").active["D5"].value)').trim(), '=SUM(D2:D4)');
    return { s, files: ['sample.xlsx'], checks: ['المجموع يطابق الحساب اليدوي', 'المعادلات حية وبدون أخطاء'] };
  },

  pptx() {
    const s = sandbox('pptx');
    s.python(`
from pptx import Presentation
from pptx.util import Inches
from rtl import ltr, rtl_slide_text
p = Presentation(); p.slide_width, p.slide_height = Inches(13.333), Inches(7.5)
def slide(title):
    s = p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text = title
    s.shapes.title.left, s.shapes.title.width = Inches(0.7), Inches(11.9)
    return s
s = slide("${INVENTED}")
s.shapes.add_textbox(Inches(0.7), Inches(2), Inches(11.9), Inches(1)).text_frame.text = "قدرة كل وحدة " + ltr("50 kW")
t = slide("مقارنة خيارين").shapes.add_table(3, 3, Inches(0.7), Inches(2), Inches(11.9), Inches(2.4)).table
for c, v in zip([c for r in t.rows for c in r.cells], ["الخيار", "القدرة", "العدد", "الأول", "50", "4", "الثاني", "100", "2"]): c.text = v
rtl_slide_text(p); p.save("sample.pptx")
`);
    valid(s, 'pptx', 'sample.pptx');
    has(s.ok(s.run('slide_text.py', 'sample.pptx')), INVENTED, 'مقارنة خيارين', 'الثاني');
    s.pdf('sample.pptx');
    assert.match(s.ok(sh('pdfinfo', ['sample.pdf'], s.work)), /Pages:\s+2\b/);
    return { s, files: ['sample.pptx'], checks: ['الملف سليم حسب قواعد باوربوينت', 'النص والجدول موجودين بالملف', 'كل الشرائح تنفتح'] };
  },

  pdf() {
    const s = sandbox('pdf');
    s.python(`
import json
from pypdf import PdfWriter
w = PdfWriter(); w.add_blank_page(595, 842); w.write("form.pdf")
field = lambda label, value, top: {"page_number": 1, "description": label, "field_label": label, "label_bounding_box": [43, top, 87, top + 14],
    "entry_bounding_box": [92, top, 400, top + 14], "entry_text": {"text": value, "font_size": 11}}
json.dump({"pages": [{"page_number": 1, "pdf_width": 595, "pdf_height": 842}],
    "form_fields": [field("Project", "Invented project", 60), field("Units", "4 x 50 kW", 90)]}, open("fields.json", "w"))
`);
    assert.match(s.ok(s.run('check_bounding_boxes.py', 'fields.json')), /SUCCESS/);
    s.ok(s.run('fill_pdf_form_with_annotations.py', 'form.pdf', 'fields.json', 'filled.pdf'));
    s.python('from pypdf import PdfWriter\nw = PdfWriter()\nfor f in ("filled.pdf", "form.pdf"): w.append(f)\nw.write("sample.pdf")');
    has(s.ok(sh('pdftotext', ['sample.pdf', '-'], s.work)), 'Invented project', '4 x 50 kW');
    assert.match(s.ok(sh('pdfinfo', ['sample.pdf'], s.work)), /Pages:\s+2\b/);
    return { s, files: ['sample.pdf'], checks: ['الاستمارة تنملي والنص ينقرا منها', 'دمج ملفين يطلع بعدد الصفحات الصحيح'] };
  },

  /** identity: the path of an identity file, for a preview; without it the neutral layout. */
  company_docs({ identity = 'neutral' } = {}) {
    const s = sandbox('company_docs');
    s.python(`IDENTITY = ${JSON.stringify(identity)}\n` + here('company.py'));
    const files = ['offer-ar.docx', 'offer-en.docx', 'contract-ar.docx', 'annex-ar.docx', 'report-ar.docx'];
    for (const f of files) {
      valid(s, 'docx', f);
      const text = docxText(s, f);
      has(text, f.includes('-en') ? 'Layout preview only' : 'نموذج للمعاينة فقط');
      // places to fill in only: no amount, and no date. Clause numbers and quantities have one digit
      assert.doesNotMatch(text, /\d{2,}/, f);
      s.pdf(f);
      const images = s.ok(sh('pdfimages', ['-list', f.replace('.docx', '.pdf')], s.work)).trim().split('\n').slice(2).length;
      const pages = Number(/Pages:\s+(\d+)/.exec(s.ok(sh('pdfinfo', [f.replace('.docx', '.pdf')], s.work)))[1]);
      assert.equal(images, identity === 'neutral' ? 0 : pages, f);      // the letterhead once a page and no other picture, so no signature or stamp
    }
    return { s, files, checks: ['عرض بالعربي والإنگليزي وعقد وملحق وتقرير، كلها سليمة حسب قواعد وورد', 'بدون السعر ما يطلع مجموع، ولا ينحسب صفر', 'ماكو صورة توقيع ولا ختم'] };
  },

  research() {
    const s = sandbox('research');
    const { comparisons, model, ...record } = JSON.parse(here('study.json'));
    writeFileSync(s.path('research.json'), JSON.stringify(record));
    s.ok(s.run('research.py', 'check', 'research.json'));
    s.ok(s.run('research.py', 'report', 'research.json', 'report.docx'));
    valid(s, 'docx', 'report.docx');
    has(docxText(s, 'report.docx'), record.question, 'استنتاج', 'افتراض', ...record.sources.map((x) => x.url), ...record.gaps);
    s.pdf('report.docx');
    return { s, files: ['report.docx'], checks: ['كل معلومة إلها مصدر ونص', 'الاستنتاج والافتراض مكتوبين بوضوح', 'اللي ما انعرف مذكور بالتقرير'] };
  },

  study() {
    const s = sandbox('study');
    writeFileSync(s.path('research.json'), here('study.json'));
    mkdirSync(s.path('out'));
    s.ok(s.run('study.py', 'build', 'research.json', 'out'));
    s.python(`
import json
from pptx import Presentation
from rtl import ltr, rtl_slide_text
from study import compute
r = json.load(open("research.json")); base = compute(r["model"], 1)
p = Presentation()
for title, text in ((r["question"], "كل الأرقام والشركات مخترعة"), ("الحالة الأساسية", "العائد الداخلي " + ltr(f"{base['irr'] * 100:.1f}%")), ("ما لم نجده", r["gaps"][0])):
    s = p.slides.add_slide(p.slide_layouts[1]); s.shapes.title.text = title; s.placeholders[1].text = text
rtl_slide_text(p); p.save("out/presentation.pptx")
`);
    s.ok(s.run('study.py', 'verify', 'research.json', 'out'));
    valid(s, 'docx', 'out/report.docx');
    valid(s, 'pptx', 'out/presentation.pptx');
    return { s, files: ['out/report.docx', 'out/model.xlsx', 'out/presentation.pptx'], checks: ['أرقام الإكسل والعرض تطابق سجل الدراسة', 'معادلات الإكسل تطابق حساب ثاني منفصل', 'كل رقم بالمقارنات والنموذج المالي إله مصدر أو افتراض مكتوب'] };
  },
};

// The packed document skills on synthetic files. What it needs, and how to run it: skills.fixtures.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { sandbox, sh, opts } from './skills.fixtures.mjs';

test('docx: an Arabic document is valid, right to left, A4 and renders', opts, () => {
  const s = sandbox('docx');
  const out = s.python(`
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH as A
from rtl import a4, ltr, rtl_document
d = Document()
d.add_heading("تقرير تجريبي", 1)
p = d.add_paragraph("القدرة " + ltr("50 kW") + " لكل وحدة. "); p.add_run("مهم").bold = True
d.add_paragraph("بند أول", style="List Bullet")
q = d.add_paragraph("يسار"); q.alignment = A.LEFT
t = d.add_table(2, 2, style="Table Grid")
for c, v in zip([c for r in t.rows for c in r.cells], ["المادة", "الكمية", "تجربة", "12"]): c.text = v
d.sections[0].footer.paragraphs[0].text = "تذييل"
a4(d); rtl_document(d); d.save("a.docx")
x = d.element.body.xml
print(x.count("<w:bidi/>") + x.count('<w:bidi w:val="1"/>') > 4, "bidiVisual" in x, "<w:bCs" in x, 'w:jc w:val="right"' in q._p.xml, round(d.sections[0].page_width.mm))
`);
  assert.equal(out.trim(), 'True True True True 210');
  assert.match(s.ok(s.run('office/validate.py', 'a.docx')), /PASSED/);
  s.pdf('a.docx');
  assert.match(s.ok(sh('pdfinfo', ['a.pdf'], s.work)), /A4/);
});

test('docx: a comment is added and the file stays valid', opts, () => {
  const s = sandbox('docx');
  s.python(`
from docx import Document
from rtl import a4
import zipfile
d = Document(); d.add_paragraph("Synthetic clause"); a4(d); d.save("a.docx")
zipfile.ZipFile("a.docx").extractall("unpacked")
`);
  s.ok(s.run('comment.py', 'unpacked/', 'Check this clause', '--author', 'ALBAHRANY HQ', '--initials', 'HQ'));
  assert.match(readFileSync(s.path('unpacked/word/comments.xml'), 'utf8'), /ALBAHRANY HQ[\s\S]*Check this clause/);
});

test('xlsx: recalculation finds a broken formula and gives the values of the good ones', opts, () => {
  const s = sandbox('xlsx');
  s.python(`
from openpyxl import Workbook
w = Workbook(); x = w.active; x.sheet_view.rightToLeft = True
x.append(["المادة", "الكمية", "السعر (IQD)", "المجموع"]); x.append(["تجربة", 2, 100, "=B2*C2"]); w.save("good.xlsx")
x["D3"] = "=B2/C9"; w.save("bad.xlsx")
`);
  assert.equal(JSON.parse(s.ok(s.run('recalc.py', 'good.xlsx'))).status, 'success');
  assert.equal(s.python('from openpyxl import load_workbook\nx = load_workbook("good.xlsx", data_only=True).active\nprint(x["D2"].value, x.sheet_view.rightToLeft)').trim(), '200 True');
  const bad = JSON.parse(s.run('recalc.py', 'bad.xlsx').stdout);
  assert.deepEqual([bad.status, bad.error_summary['#DIV/0!'].locations], ['errors_found', ['Sheet!D3']]);
});

test('pptx: an Arabic deck is valid, readable and gives a picture', opts, () => {
  const s = sandbox('pptx');
  const out = s.python(`
from pptx import Presentation
from pptx.util import Inches
from rtl import ltr, rtl_slide_text
p = Presentation(); p.slide_width, p.slide_height = Inches(13.333), Inches(7.5)
s = p.slides.add_slide(p.slide_layouts[5]); s.shapes.title.text = "عنوان تجريبي"
b = s.shapes.add_textbox(Inches(1), Inches(2), Inches(8), Inches(1)); b.text_frame.text = "القدرة " + ltr("50 kW")
t = s.shapes.add_table(1, 2, Inches(1), Inches(4), Inches(9), Inches(1)).table
t.cell(0, 0).text = "الأول"; t.cell(0, 1).text = "7"
rtl_slide_text(p); p.save("a.pptx")
print('rtl="1"' in b._element.xml, t._tbl.tblPr.get("rtl"))
`);
  assert.equal(out.trim(), 'True 1');
  assert.match(s.ok(s.run('office/validate.py', 'a.pptx')), /PASSED/);
  assert.match(s.ok(s.run('slide_text.py', 'a.pptx')), /عنوان تجريبي/);
  s.ok(s.run('thumbnail.py', 'a.pptx', 'th'));
  assert.ok(existsSync(s.path('th.jpg')));
});

test('pdf: fields are listed and filled, a wrong field is refused, and a flat form gets its text', opts, () => {
  const s = sandbox('pdf');
  s.python(`
from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, FloatObject, NameObject, NumberObject, TextStringObject
import json
D = lambda **k: DictionaryObject({NameObject("/" + a): b for a, b in k.items()})
w = PdfWriter(); page = w.add_blank_page(595, 842)
font = w._add_object(D(Type=NameObject("/Font"), Subtype=NameObject("/Type1"), BaseFont=NameObject("/Helvetica")))
f = w._add_object(D(Type=NameObject("/Annot"), Subtype=NameObject("/Widget"), F=NumberObject(4), FT=NameObject("/Tx"), T=TextStringObject("project"),
    DA=TextStringObject("/Helv 10 Tf 0 g"), Rect=ArrayObject([FloatObject(x) for x in (100, 700, 300, 720)])))
page[NameObject("/Annots")] = ArrayObject([f])
w._root_object[NameObject("/AcroForm")] = D(Fields=ArrayObject([f]), DR=D(Font=D(Helv=font)), DA=TextStringObject("/Helv 10 Tf 0 g"))
w.write("form.pdf")
w = PdfWriter(); w.add_blank_page(595, 842); w.write("flat.pdf")
for name, field in (("good", "project"), ("bad", "nope")):
    json.dump([{"field_id": field, "page": 1, "description": "-", "value": "Project A"}], open(name + ".json", "w"))
json.dump({"pages": [{"page_number": 1, "pdf_width": 595, "pdf_height": 842}], "form_fields": [{"page_number": 1, "description": "-", "field_label": "P",
    "label_bounding_box": [43, 63, 87, 73], "entry_bounding_box": [92, 63, 260, 79], "entry_text": {"text": "Project B", "font_size": 10}}]}, open("fields.json", "w"))
`);
  assert.match(s.ok(s.run('check_fillable_fields.py', 'form.pdf')), /has fillable/);
  assert.match(s.ok(s.run('check_fillable_fields.py', 'flat.pdf')), /does not have/);
  s.ok(s.run('extract_form_field_info.py', 'form.pdf', 'info.json'));
  assert.equal(JSON.parse(readFileSync(s.path('info.json')))[0].field_id, 'project');
  s.ok(s.run('fill_fillable_fields.py', 'form.pdf', 'good.json', 'filled.pdf'));
  assert.match(s.ok(sh('pdftotext', ['filled.pdf', '-'], s.work)), /Project A/);
  assert.notEqual(s.run('fill_fillable_fields.py', 'form.pdf', 'bad.json', 'no.pdf').status, 0);
  assert.match(s.ok(s.run('check_bounding_boxes.py', 'fields.json')), /SUCCESS/);
  s.ok(s.run('fill_pdf_form_with_annotations.py', 'flat.pdf', 'fields.json', 'typed.pdf'));
  assert.match(s.ok(sh('pdftotext', ['typed.pdf', '-'], s.work)), /Project B/);
});

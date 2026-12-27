# Five company documents with places to fill in and no content: nothing here is a real client, price or term.
import json
import subprocess
from letterhead import finish, heading, load_identity, new_document, signatures, table
from quote import totals

identity = load_identity(IDENTITY, allow_draft=IDENTITY != "neutral")
wide = 210 - identity["margins_mm"]["left"] - identity["margins_mm"]["right"]
share = lambda *parts: [wide * p / sum(parts) for p in parts]

T = {
    "ar": dict(offer="عرض فني وتجاري", number="[رقم العرض]", date="[التاريخ]", client="[اسم الزبون]", project="[اسم المشروع]",
               fields=["رقم المستند", "التاريخ", "الزبون", "المشروع"], sample="نموذج للمعاينة فقط. كل ما بين قوسين مكان فارغ ينملي من طلب محدد.",
               scope="نطاق العمل", scope_text="[نطاق العمل حسب الطلب]", prices="الأسعار", head=["ت", "الوصف", "الموديل", "الكمية", "سعر الوحدة", "المجموع"],
               item="[وصف الفقرة]", model="[الموديل]", qty="[العدد]", price="[السعر]", total="المجموع", incomplete="[غير مكتمل]",
               pay="الدفع والتسليم", pay_text="[شروط الدفع]، [مدة التجهيز]، [مدة نفاذ العرض]", us="الطرف الأول", them="الطرف الثاني"),
    "en": dict(offer="Technical and commercial offer", number="[Offer number]", date="[Date]", client="[Client]", project="[Project]",
               fields=["Document no.", "Date", "Client", "Project"], sample="Layout preview only. Everything in brackets is an empty place, filled from a specific request.",
               scope="Scope of work", scope_text="[Scope as requested]", prices="Prices", head=["No", "Description", "Model", "Qty", "Unit price", "Amount"],
               item="[Item description]", model="[Model]", qty="[Qty]", price="[Price]", total="TOTAL", incomplete="[Incomplete]",
               pay="Payment and delivery", pay_text="[Payment terms], [delivery time], [validity]", us="First party", them="Second party"),
}


def start(title, lang="ar", number=None):
    w = T[lang]
    doc = new_document(identity, lang=lang)
    doc.add_paragraph(title, style="Title")
    doc.add_paragraph(w["sample"])
    table(doc, w["fields"], [[number or w["number"], w["date"], w["client"], w["project"]]], share(1, 1, 1, 1))
    return doc, w


def offer(lang):
    doc, w = start(T[lang]["offer"], lang)
    data = {"currency": "USD", "items": [{"no": str(n), "model": w["model"], "description": w["item"], "unit": "pcs", "qty": "1", "unit_price": None} for n in (1, 2, 3)]}
    t = totals(data)
    assert t["total"] is None and t["missing"] == ["1", "2", "3"], t      # no price: no total, never a zero
    heading(doc, w["scope"])
    doc.add_paragraph(w["scope_text"])
    heading(doc, w["prices"])
    rows = [[i["no"], i["description"], i["model"], w["qty"], w["price"], w["incomplete"]] for i in data["items"]]
    table(doc, w["head"], rows + [["", w["total"], "", "", "", w["incomplete"]]], share(8, 52, 34, 18, 28, 30), numeric=[0, 3, 4, 5], total_row=True)
    heading(doc, w["pay"])
    doc.add_paragraph(w["pay_text"])
    signatures(doc, [w["us"], w["them"]])
    finish(doc, f"offer-{lang}.docx")


def clauses(title, name, number, parts):
    doc, w = start(title, number=number)
    for n, (head, text) in enumerate(parts, 1):
        heading(doc, f"{n}. {head}", 2)
        doc.add_paragraph(text)
    signatures(doc, [w["us"], w["them"]])
    finish(doc, name)


offer("ar")
offer("en")
clauses("عقد تجهيز وتنفيذ", "contract-ar.docx", "[رقم العقد]", [
    ("الطرفان", "[اسم الطرف الأول وصفته]، [اسم الطرف الثاني وصفته]"), ("موضوع العقد", "[وصف الأعمال]"), ("قيمة العقد", "[المبلغ والعملة]"),
    ("طريقة الدفع", "[الدفعات ومواعيدها]"), ("مدة التنفيذ", "[المدة وتاريخ البدء]"), ("الضمان", "[مدة الضمان وشروطه]"), ("الشروط العامة", "[الشروط المتفق عليها]")])
clauses("ملحق عقد", "annex-ar.docx", "[رقم الملحق]", [
    ("العقد الأصلي", "[رقم العقد وتاريخه]"), ("سبب الملحق", "[السبب]"), ("ما يتغير", "[الفقرة القديمة] تصبح [الفقرة الجديدة]"), ("ما يبقى كما هو", "[باقي فقرات العقد حسب الاتفاق]")])
doc, w = start("تقرير فني", number="[رقم التقرير]")
for head, text in (("الخلاصة", "[النتيجة بسطرين]"), ("ما تم فحصه", "[الموقع والأجهزة وطريقة الفحص]")):
    heading(doc, head)
    doc.add_paragraph(text)
heading(doc, "الملاحظات")
table(doc, ["ت", "الملاحظة", "الأهمية", "المطلوب"], [[n, "[الملاحظة]", "[الأهمية]", "[الإجراء]"] for n in (1, 2, 3)], share(8, 70, 30, 60), numeric=[0])
heading(doc, "التوصيات")
doc.add_paragraph("[التوصيات]")
finish(doc, "report-ar.docx")

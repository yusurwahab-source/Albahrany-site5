"""A feasibility study whose files agree with each other: report, comparisons, financial model, slides.

    python3 study.py check  research.json                          rules of the record, comparisons and model
    python3 study.py build  research.json /mnt/session/outputs     model.xlsx and report.docx
    python3 study.py verify research.json /mnt/session/outputs     the finished files, presentation.pptx included

The record is the one of research.py (format there), with two more entries, each optional:

  "comparisons": [{ "title", "columns": ["price", ...],
                    "rows": [{ "name", "cells": [{ "text", "from": [ids of statements] } or null, ...] }] }]
  "model": { "currency": "USD", "years": 5, "inputs": { KEY: { "values": [cautious, base, optimistic], "from": [ids] } } }

KEYS (all of them; shares are fractions, 0.15 is 15%):
  capex            money spent before the first year
  units_first      units sold in the first year          units_growth   growth of units per year
  units_max        units the plant can make in a year
  price            selling price of a unit               unit_cost      material, labour and energy of a unit
  fixed_cost       yearly cost that does not depend on units
  working_capital  share of a year's sales tied up in stock and unpaid invoices, returned after the last year
  tax_rate         on profit after depreciation          discount_rate  yearly
Every value must be a figure of a statement it names. Prices and costs stay constant over the years.
"""

import json
import os
import re
import sys
from decimal import ROUND_HALF_UP, Decimal

from research import entries, figures, filled, grid, problems, report, show

KEYS = ["capex", "units_first", "units_growth", "units_max", "price", "unit_cost", "fixed_cost", "working_capital", "tax_rate", "discount_rate"]
SHARES = {"units_growth", "working_capital", "tax_rate", "discount_rate"}
LINES = ["units", "sales", "variable", "fixed", "depreciation", "tax", "stock", "cash", "discounted", "cumulative", "back"]
RESULTS = ["npv", "irr", "payback", "break_even"]
WORDS = {
    "ar": {
        "summary": "الخلاصة", "inputs": "المدخلات", "scenarios": ["متحفظ", "أساسي", "متفائل"], "year": "السنة", "item": "البند", "unit": "الوحدة",
        "from": "مبني على", "money": "المبالغ بعملة", "share": "نسبة", "pieces": "وحدة", "model": "النتائج المالية", "none": "لا يوجد", "missing": "غير متوفر", "years": "سنة",
        "note": "نموذج أولي للمراجعة. الأسعار والكلف ثابتة عبر السنين، والضريبة تحسب لكل سنة وحدها. غيّر الخلايا الزرقاء فقط.",
        "keys": ["الاستثمار الأولي", "وحدات السنة الأولى", "نمو الوحدات السنوي", "الطاقة القصوى بالسنة", "سعر بيع الوحدة", "الكلفة المتغيرة للوحدة", "الكلفة الثابتة السنوية", "رأس المال العامل من المبيعات", "نسبة الضريبة", "نسبة الخصم"],
        "lines": ["الوحدات المباعة", "المبيعات", "الكلف المتغيرة", "الكلف الثابتة", "الاندثار", "الضريبة", "رصيد رأس المال العامل", "صافي النقد", "النقد المخصوم", "النقد المتراكم", "سنة الاسترداد"],
        "results": ["صافي القيمة الحالية", "معدل العائد الداخلي", "مدة الاسترداد", "وحدات التعادل بالسنة"],
    },
    "en": {
        "summary": "Summary", "inputs": "Inputs", "scenarios": ["Cautious", "Base", "Optimistic"], "year": "Year", "item": "Item", "unit": "Unit",
        "from": "Based on", "money": "Amounts in", "share": "share", "pieces": "units", "model": "Financial results", "none": "none", "missing": "not available", "years": "years",
        "note": "Preliminary model for review. Prices and costs are constant over the years and tax is worked out for each year alone. Change the blue cells only.",
        "keys": ["Initial investment", "Units in the first year", "Yearly growth of units", "Capacity per year", "Selling price per unit", "Variable cost per unit", "Fixed cost per year", "Working capital, share of sales", "Tax rate", "Discount rate"],
        "lines": ["Units sold", "Sales", "Variable costs", "Fixed costs", "Depreciation", "Tax", "Working capital held", "Net cash", "Discounted cash", "Cumulative cash", "Year paid back"],
        "results": ["Net present value", "Internal rate of return", "Payback period", "Break-even units per year"],
    },
}


def number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and abs(x) < 1e15


def same(a, b, tolerance=1e-6):
    return abs(a - b) <= tolerance * max(1, abs(a), abs(b))


def rounded(x, places=0):
    """As Excel shows it: 2.25 is 2.3. Python alone would say 2.2, and the report would differ from the workbook."""
    return Decimal(repr(round(x, 9))).quantize(Decimal(1).scaleb(-places), ROUND_HALF_UP)


def words(r):
    return WORDS["en" if r.get("language") == "en" else "ar"]


def study_problems(r):
    out = problems(r)
    if not isinstance(r, dict):
        return out
    texts = {s.get("id"): s.get("text") or "" for s in entries(r.get("statements"))}

    def based(x, name):
        ids = x.get("from")
        if not isinstance(ids, list) or not ids or any(i not in texts for i in ids):
            out.append(f"{name}: name the statements it is based on (from)")
            return []
        return [float(n) for i in ids for n in figures(texts[i]) if n.count(".") < 2]

    for c in entries(r.get("comparisons")):
        title, columns, rows = c.get("title"), c.get("columns"), entries(c.get("rows"))
        if not filled(title) or not isinstance(columns, list) or not 1 <= len(columns) <= 5 or not all(map(filled, columns)) or len(rows) < 2:
            out.append(f"comparison {title}: a title, 1 to 5 columns and at least 2 rows are needed")
            continue
        for row in rows:
            cells = row.get("cells")
            if not filled(row.get("name")) or not isinstance(cells, list) or len(cells) != len(columns):
                out.append(f"comparison {title}: row {row.get('name')} does not fit the columns")
                continue
            for column, cell in zip(columns, cells):
                if cell is None:
                    continue
                name = f"{title} / {row['name']} / {column}"
                if not isinstance(cell, dict) or not filled(cell.get("text")):
                    out.append(f"{name}: a cell is a text with its statements, or null when not known")
                    continue
                known = based(cell, name)
                out += [f"{name}: the figure {n} is not in its statements" for n in figures(cell["text"]) if known and n.count(".") < 2 and float(n) not in known]

    m = r.get("model")
    if m is not None:
        if not isinstance(m, dict) or not isinstance(m.get("inputs"), dict):
            return out + ["model: currency, years and inputs are needed"]
        if m.get("currency") not in ("USD", "IQD", "EUR"):
            out.append("model: currency must be USD, IQD or EUR")
        if not isinstance(m.get("years"), int) or not 2 <= m["years"] <= 15:
            out.append("model: years must be between 2 and 15")
        out += [f"model: unknown input {k}" for k in m["inputs"] if k not in KEYS]
        for k in KEYS:
            i = m["inputs"].get(k)
            if not isinstance(i, dict) or not isinstance(i.get("values"), list) or len(i["values"]) != 3 or not all(map(number, i["values"])):
                out.append(f"model: {k} needs three values; what nobody states is an assumption with its reason, never a blank")
                continue
            if any(v < 0 for v in i["values"]) and k != "units_growth" or k in SHARES and any(v > 1 for v in i["values"]):
                out.append(f"model: {k} is out of range (shares are fractions)")
            known = based(i, f"model: {k}")
            for v in i["values"]:
                if known and not any(same(v, n) or k in SHARES and same(v * 100, n) for n in known):
                    out.append(f"model: {k}: {v} is not a figure of the statements it names")
        if not out:
            for scenario in range(3):
                if m["inputs"]["price"]["values"][scenario] <= m["inputs"]["unit_cost"]["values"][scenario]:
                    print(f"note: scenario {scenario + 1} sells below its variable cost, so it never breaks even")
    return out


# ---- the model, once in plain Python and once as formulas; verify compares the two ----------------

def compute(m, scenario):
    v = {k: float(m["inputs"][k]["values"][scenario]) for k in KEYS}
    n, units, held, flows, total, back = m["years"], None, 0.0, [-v["capex"]], -v["capex"], None
    for year in range(1, n + 1):
        units = min(v["units_max"], v["units_first"] if units is None else units * (1 + v["units_growth"]))
        sales = units * v["price"]
        profit = sales - units * v["unit_cost"] - v["fixed_cost"]
        tax = max(0.0, profit - v["capex"] / n) * v["tax_rate"]
        now = 0.0 if year == n else sales * v["working_capital"]
        flows.append(profit - tax - (now - held))
        held = now
        if total < 0 <= total + flows[-1] and back is None:
            back = year - 1 + -total / flows[-1]
        total += flows[-1]
    npv = lambda rate: sum(f / (1 + rate) ** t for t, f in enumerate(flows))
    irr = None
    if npv(-0.9) > 0 > npv(10):
        low, high = -0.9, 10.0
        for _ in range(200):
            middle = (low + high) / 2
            low, high = (middle, high) if npv(middle) > 0 else (low, middle)
        irr = low
    margin = v["price"] - v["unit_cost"]
    return {"npv": npv(v["discount_rate"]), "irr": irr, "payback": back, "break_even": v["fixed_cost"] / margin if margin > 0 else None}


def model(r, path):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    w, m = words(r), r["model"]
    arabic, n = w is WORDS["ar"], m["years"]
    side = "right" if arabic else "left"
    money, share = '#,##0;(#,##0);"-"', "0.0%"
    book = Workbook()
    summary, inputs = book.active, book.create_sheet(w["inputs"])
    summary.title = w["summary"]

    def put(ws, at, value, fmt=None, bold=False, color="000000"):
        cell = ws[at]
        cell.value, cell.font = value, Font(name="Arial", size=10, bold=bold, color=color)
        if fmt:
            cell.number_format = fmt
        if isinstance(value, str) and not value.startswith("="):
            cell.alignment = Alignment(horizontal=side, vertical="top", wrap_text=True, readingOrder=2 if arabic else 1)
        return cell

    def head(ws, row, values):
        for c, value in enumerate(values, 1):
            put(ws, f"{get_column_letter(c)}{row}", value, bold=True).fill = PatternFill("solid", fgColor="DDE6F0")

    head(inputs, 1, [w["item"], w["unit"], *w["scenarios"], w["from"]])
    texts = {s["id"]: s["text"] for s in r["statements"]}
    for row, (k, label) in enumerate(zip(KEYS, w["keys"]), 2):
        i = m["inputs"][k]
        put(inputs, f"A{row}", label)
        put(inputs, f"B{row}", w["share"] if k in SHARES else w["pieces"] if k in ("units_first", "units_max") else m["currency"])
        for column, value in zip("CDE", i["values"]):
            put(inputs, f"{column}{row}", value, share if k in SHARES else "#,##0.##", color="0000FF")
        put(inputs, f"F{row}", "\n".join(f"{x}: {texts[x]}" for x in i["from"]))
    for column, width in zip("ABCDEF", (32, 12, 15, 15, 15, 70)):
        inputs.column_dimensions[column].width = width

    last = get_column_letter(n + 2)          # B is year 0, C the first year
    for scenario, title in enumerate(w["scenarios"]):
        ws = book.create_sheet(title)
        v = {k: f"'{w['inputs']}'!${'CDE'[scenario]}${row}" for row, k in enumerate(KEYS, 2)}
        head(ws, 1, [f"{w['money']} {m['currency']}", *[f"{w['year']} {y}" for y in range(n + 1)]])
        at = {k: row for row, k in enumerate(LINES, 2)}
        for k, label in zip(LINES, w["lines"]):
            put(ws, f"A{at[k]}", label, bold=k == "cash")
        put(ws, f"B{at['cash']}", f"=-{v['capex']}", money, bold=True)
        put(ws, f"B{at['stock']}", 0, money)
        put(ws, f"B{at['cumulative']}", f"=B{at['cash']}", money)
        for y in range(1, n + 1):
            c, before = get_column_letter(y + 2), get_column_letter(y + 1)
            x = {k: f"{c}{row}" for k, row in at.items()}
            formulas = {
                "units": f"=MIN({v['units_max']},{v['units_first'] if y == 1 else before + str(at['units']) + '*(1+' + v['units_growth'] + ')'})",
                "sales": f"={x['units']}*{v['price']}",
                "variable": f"={x['units']}*{v['unit_cost']}",
                "fixed": f"={v['fixed_cost']}",
                "depreciation": f"={v['capex']}/{n}",
                "tax": f"=MAX(0,{x['sales']}-{x['variable']}-{x['fixed']}-{x['depreciation']})*{v['tax_rate']}",
                "stock": f"={x['sales']}*{v['working_capital']}" if y < n else 0,
                "cash": f"={x['sales']}-{x['variable']}-{x['fixed']}-{x['tax']}-({x['stock']}-{before}{at['stock']})",
                "cumulative": f"={before}{at['cumulative']}+{x['cash']}",
                "back": f"=IF(AND({before}{at['cumulative']}<0,{x['cumulative']}>=0),{y - 1}-{before}{at['cumulative']}/{x['cash']},\"\")",
            }
            for k, formula in formulas.items():
                put(ws, x[k], formula, "0.0" if k == "back" else money, bold=k == "cash")
        for y in range(n + 1):
            c = get_column_letter(y + 2)
            put(ws, f"{c}{at['discounted']}", f"={c}{at['cash']}/(1+{v['discount_rate']})^{y}", money)
        ws.column_dimensions["A"].width = 30
        for y in range(n + 1):
            ws.column_dimensions[get_column_letter(y + 2)].width = 14
        ws.freeze_panes = "B2"

    head(summary, 1, [w["model"], w["unit"], *w["scenarios"]])
    for row, (k, label) in enumerate(zip(RESULTS, w["results"]), 2):
        put(summary, f"A{row}", label)
        put(summary, f"B{row}", {"npv": m["currency"], "irr": w["share"], "payback": w["years"], "break_even": w["pieces"]}[k])
        for scenario, (column, title) in enumerate(zip("CDE", w["scenarios"])):
            line = lambda name, first="B": f"'{title}'!{first}{LINES.index(name) + 2}:{last}{LINES.index(name) + 2}"
            price, cost, fixed = (f"'{w['inputs']}'!{column}{KEYS.index(x) + 2}" for x in ("price", "unit_cost", "fixed_cost"))
            formula = {
                "npv": f"=SUM({line('discounted')})",
                "irr": f"=IFERROR(IRR({line('cash')}),\"{w['none']}\")",
                "payback": f"=IF(COUNT({line('back', 'C')})=0,\"{w['none']}\",MIN({line('back', 'C')}))",
                "break_even": f"=IF({price}>{cost},{fixed}/({price}-{cost}),\"{w['none']}\")",
            }[k]
            put(summary, f"{column}{row}", formula, {"npv": money, "irr": share, "payback": "0.0", "break_even": "#,##0"}[k], color="008000")
    put(summary, "A7", r["question"], bold=True)
    summary.merge_cells("A7:E7")
    summary.row_dimensions[7].height = 30
    put(summary, "A8", w["note"])
    summary.merge_cells("A8:E10")
    summary.column_dimensions["A"].width = 34
    for column in "BCDE":
        summary.column_dimensions[column].width = 16
    for ws in book.worksheets:
        ws.sheet_view.rightToLeft = arabic
        ws.page_setup.orientation, ws.page_setup.paperSize, ws.page_setup.fitToHeight = "landscape", 9, 0
        ws.sheet_properties.pageSetUpPr.fitToPage = True
    book.save(path)


def wording(r, k, value):
    w = words(r)
    if value is None:
        return w["none"]
    return {"npv": lambda: f"{rounded(value):,} {r['model']['currency']}", "irr": lambda: f"{rounded(value * 100, 1)}%", "payback": lambda: f"{rounded(value, 1)} {w['years']}", "break_even": lambda: f"{rounded(value):,}"}[k]()


def write_report(r, path):
    from rtl import has_arabic, ltr

    w = words(r)

    def more(doc):
        for c in r.get("comparisons") or []:
            doc.add_heading(show(c["title"]), 1)
            width = 170 / (len(c["columns"]) + 1)
            cell = lambda x: w["missing"] if x is None else f"{show(x['text'])}\n{ltr(''.join(f'[{i}]' for i in x['from']))}"
            grid(doc, [[w["item"], *c["columns"]]] + [[show(row["name"]), *map(cell, row["cells"])] for row in c["rows"]], [width] * (len(c["columns"]) + 1))
        if r.get("model"):
            doc.add_heading(w["model"], 1)
            results = [compute(r["model"], s) for s in range(3)]
            mark = lambda text: text if has_arabic(text) else ltr(text)
            grid(doc, [[w["item"], *w["scenarios"]]] + [[label, *[mark(wording(r, k, x[k])) for x in results]] for k, label in zip(RESULTS, w["results"])], (62, 36, 36, 36))
            doc.add_paragraph(w["note"].split(" غيّر")[0].split(" Change")[0])

    report(r, path, more)


def everything(r):
    """Every figure the study may use: the record's own, the inputs and the results."""
    texts = [r["question"], r["answer"], r["as_of"], *r["gaps"]]
    for s in r["statements"]:
        texts += [s["text"], s.get("basis") or ""]
    for s in r["sources"]:
        texts += [s["title"], s["published"] or "", s["accessed"]]
    for c in r.get("comparisons") or []:
        texts += [c["title"], *c["columns"]] + [t for row in c["rows"] for t in [row["name"], *[x["text"] for x in row["cells"] if x]]]
    allowed = [float(n) for t in texts for n in figures(t) if n.count(".") < 2]
    if r.get("model"):
        allowed += [v for i in r["model"]["inputs"].values() for v in i["values"]] + [r["model"]["years"]]
        allowed += [v for s in range(3) for v in compute(r["model"], s).values() if v is not None]
    return allowed


def allowed_figure(text, allowed):
    """The figure itself, or one of ours rounded to the digits shown, as a percentage, in thousands or in millions."""
    if text.count(".") > 1:
        return True                                       # a date or a section number
    value, places = float(text), len(text.partition(".")[2])
    if value == int(value) and 0 <= value < 10 and not places:
        return True                                       # counting: three steps, slide 4
    return any(float(rounded(x * f, places)) == value for x in allowed for f in (1, -1, 100, -100, 1e-3, -1e-3, 1e-6, -1e-6))


def slide_texts(path):
    from pptx import Presentation

    def walk(shapes):
        for s in shapes:
            if hasattr(s, "shapes"):
                yield from walk(s.shapes)
            elif getattr(s, "has_table", False):
                yield from (c.text for row in s.table.rows for c in row.cells)
            elif getattr(s, "has_chart", False):
                yield from (f"{v:.10g}" for p in s.chart.plots for series in p.series for v in series.values if v is not None)
            elif s.has_text_frame:
                yield s.text_frame.text

    for number_, slide in enumerate(Presentation(path).slides, 1):
        notes = [slide.notes_slide.notes_text_frame.text] if slide.has_notes_slide else []
        for text in [*walk(slide.shapes), *notes]:
            yield number_, text


def verify(r, folder):
    out = []
    path = lambda name: os.path.join(folder, name)
    wanted = ["research.json", "report.docx", "presentation.pptx"] + (["model.xlsx"] if r.get("model") else [])
    out += [f"{name} is missing" for name in wanted if not os.path.exists(path(name))]
    if out:
        return out
    with open(path("research.json"), encoding="utf-8") as f:
        if json.load(f) != r:
            out.append("research.json in the results is not the record that was checked")
    if r.get("model"):
        from openpyxl import load_workbook

        w = words(r)
        book = load_workbook(path("model.xlsx"), data_only=True)
        for row, k in enumerate(KEYS, 2):
            if [book[w["inputs"]][f"{c}{row}"].value for c in "CDE"] != r["model"]["inputs"][k]["values"]:
                out.append(f"model.xlsx: the inputs of {k} are not those of the record")
        for scenario, column in enumerate("CDE"):
            for row, (k, value) in enumerate(compute(r["model"], scenario).items(), 2):
                got = book[w["summary"]][f"{column}{row}"].value
                if not (got == w["none"] if value is None else number(got) and same(got, value, 1e-4)):
                    out.append(f"model.xlsx: {k} of scenario {scenario + 1} is {got}, worked out separately it is {value}")
    allowed = everything(r)
    for n, text in slide_texts(path("presentation.pptx")):
        out += [f"presentation.pptx, slide {n}: the figure {x} is neither in the record nor in the model" for x in figures(text) if not allowed_figure(x, allowed)]
    return out


def main(args):
    if len(args) != {"check": 2, "build": 3, "verify": 3}.get(args[0] if args else "", 0):
        sys.exit(__doc__)
    with open(args[1], encoding="utf-8") as f:
        r = json.load(f)
    wrong = study_problems(r)
    if not wrong and args[0] == "verify":
        wrong = verify(r, args[2])
    if wrong:
        print("\n".join(dict.fromkeys(wrong)))
        sys.exit(1)
    if args[0] == "build":
        write_report(r, os.path.join(args[2], "report.docx"))
        with open(os.path.join(args[2], "research.json"), "w", encoding="utf-8") as f:
            json.dump(r, f, ensure_ascii=False, indent=1)
        if r.get("model"):
            from recalc import recalc

            model(r, os.path.join(args[2], "model.xlsx"))
            result = recalc(os.path.join(args[2], "model.xlsx"), 90)
            if result.get("status") != "success":
                print("model.xlsx could not be calculated: " + json.dumps(result, ensure_ascii=False))
                sys.exit(1)
    print("ok")


if __name__ == "__main__":
    main(sys.argv[1:])

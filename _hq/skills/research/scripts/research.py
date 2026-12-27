"""The research record: check it, and make the Word report from it.

    python3 research.py check research.json
    python3 research.py report research.json report.docx

{ "question", "language": "ar" | "en", "as_of": "YYYY-MM-DD", "answer",
  "sources":    [{ "id": "S1", "title", "publisher", "url", "published": "2025-03" or null, "accessed": "YYYY-MM-DD" }],
  "statements": [{ "id", "section", "kind", "text", ... }]
                  fact:        "evidence": [{ "source": "S1", "quote": "the page's own words" }]
                  inference:   "from": [ids of statements], "basis": "how it follows"
                  assumption:  "basis": "why it is assumed"
  "gaps":       ["what was looked for and not found"] }

The rules are the same as in src/lib/research/record.js, which checks the record again on receipt.
"""

import json
import re
import sys
import unicodedata
from urllib.parse import urlsplit

MAX_SOURCES, MAX_STATEMENTS, MAX_EVIDENCE, MIN_QUOTE = 30, 300, 15, 15
HOST = re.compile(r"([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]")
DAY, DATE = re.compile(r"\d{4}-\d\d-\d\d"), re.compile(r"\d{4}(-\d\d(-\d\d)?)?")


def filled(x):
    return isinstance(x, str) and x.strip() != ""


def fits(pattern, x):
    return isinstance(x, str) and pattern.fullmatch(x) is not None


def entries(x):
    return [e if isinstance(e, dict) else {} for e in x] if isinstance(x, list) else []


def plain(text):
    text = unicodedata.normalize("NFKC", str(text))
    text = "".join(c for c in text if unicodedata.category(c) != "Cf" and unicodedata.category(c)[0] != "M" and c != "\u0640").lower()
    text = re.sub(r"[\u0660-\u0669\u06f0-\u06f9]", lambda m: str(unicodedata.digit(m[0])), text).replace("\u066b", ".")
    text = re.sub(r"(?<=[0-9])[,\u066c](?=[0-9]{3}(?![0-9]))", "", text)
    return re.sub(r"(?<!\w)[-\u2212\u2013](?=[0-9])", "\u0001", text)


def figures(text):
    return [n.replace("\u0001", "-") for n in re.findall(r"\u0001?[0-9]+(?:\.[0-9]+)*", plain(text))]


def web_address(url):
    try:
        u = urlsplit(url)
        return u.scheme in ("http", "https") and u.port in (None, {"http": 80, "https": 443}[u.scheme]) \
            and u.username is None and u.password is None and HOST.fullmatch(u.hostname or "") is not None
    except (ValueError, TypeError, AttributeError):
        return False


def problems(r):
    if not isinstance(r, dict):
        return ["the record is not an object"]
    out = [k + " is missing" for k in ("question", "answer") if not filled(r.get(k))]
    if not fits(DAY, r.get("as_of")):
        out.append("as_of must be a date (YYYY-MM-DD)")
    if not isinstance(r.get("gaps"), list) or not all(filled(g) for g in r["gaps"]):
        out.append("gaps must be a list of what was not found (it may be empty)")
    sources, statements = entries(r.get("sources")), entries(r.get("statements"))
    if not 1 <= len(sources) <= MAX_SOURCES:
        out.append(f"sources: between 1 and {MAX_SOURCES} are needed")
    if not 1 <= len(statements) <= MAX_STATEMENTS:
        out.append(f"statements: between 1 and {MAX_STATEMENTS} are needed")

    seen, ids, used = set(), [], set()

    def name(x):
        if not filled(x.get("id")):
            out.append("an entry has no id")
            return "(no id)"
        if x["id"] in seen:
            out.append(f"{x['id']}: the id is used twice")
        seen.add(x["id"])
        return x["id"]

    for s in sources:
        i = name(s)
        ids.append(i)
        if not filled(s.get("title")) or not filled(s.get("publisher")):
            out.append(f"{i}: title and publisher are needed")
        if not web_address(s.get("url")):
            out.append(f"{i}: not the address of a public web page")
        if not fits(DAY, s.get("accessed")):
            out.append(f"{i}: accessed must be the day it was read (YYYY-MM-DD)")
        if "published" not in s or (s["published"] is not None and not fits(DATE, s["published"])):
            out.append(f"{i}: published must be a date, or null when the page gives none")

    known = [s.get("id") for s in statements]
    for s in statements:
        i, kind = name(s), s.get("kind")
        if not filled(s.get("text")) or not filled(s.get("section")):
            out.append(f"{i}: text and section are needed")
        if kind == "fact":
            evidence, quoted = entries(s.get("evidence")), set()
            if not evidence:
                out.append(f"{i}: a fact needs a source and its words; otherwise it is an inference or an assumption")
            if len(evidence) > MAX_EVIDENCE:
                out.append(f"{i}: at most {MAX_EVIDENCE} quotations for one fact")
            for e in evidence:
                source, quote = e.get("source"), e.get("quote")
                if source not in ids:
                    out.append(f"{i}: no such source: {source}")
                else:
                    used.add(source)
                if not filled(quote) or len(re.sub(r"[\W_]", "", plain(quote))) < MIN_QUOTE:
                    out.append(f"{i}: quote a whole phrase from {source}")
                quoted.update(figures(quote or ""))
            out += [f"{i}: the figure {n} is not in its quotes; a converted or calculated figure is an inference"
                    for n in figures(s.get("text") or "") if n not in quoted]
        elif kind == "inference":
            start = s.get("from")
            if not isinstance(start, list) or not start or any(f not in known or f == s.get("id") for f in start):
                out.append(f"{i}: an inference names the statements it rests on")
            if not filled(s.get("basis")):
                out.append(f"{i}: say how it follows (basis)")
        elif kind == "assumption":
            if not filled(s.get("basis")):
                out.append(f"{i}: say why it is assumed (basis)")
        else:
            out.append(f"{i}: kind must be fact, inference or assumption")
    return out + [f"{i}: no fact uses this source; remove it" for i in ids if i not in used]


WORDS = {
    "ar": {"answer": "الجواب المختصر", "inference": "استنتاج", "assumption": "افتراض", "gaps": "ما لم نجده", "sources": "المصادر",
           "none": "غير مذكور", "as_of": "حالة المعلومات بتاريخ", "from": "مبني على", "why": "السبب",
           "head": ["الرمز", "المصدر", "تاريخ النشر", "تاريخ الاطلاع"]},
    "en": {"answer": "Short answer", "inference": "Inference", "assumption": "Assumption", "gaps": "Not found", "sources": "Sources",
           "none": "not stated", "as_of": "Information as of", "from": "rests on", "why": "why",
           "head": ["Ref.", "Source", "Published", "Read on"]},
}


def show(text):
    """Inside Arabic a negative number would otherwise appear with its sign on the wrong side."""
    from rtl import has_arabic, ltr

    return re.sub(r"(?<!\w)[-\u2212][0-9][0-9.,]*", lambda m: ltr(m[0]), text) if has_arabic(text) else text


def grid(doc, rows, widths_mm):
    """A table; the first row is its header, a line break in a value starts a new paragraph."""
    from docx.oxml import OxmlElement
    from docx.shared import Mm

    table = doc.add_table(rows=len(rows), cols=len(widths_mm), style="Table Grid")
    table.autofit = False
    for column, width in zip(table.columns, widths_mm):
        column.width = Mm(width)
    for n, values in enumerate(rows):
        table.rows[n]._tr.get_or_add_trPr().insert(0, OxmlElement("w:cantSplit"))  # a row stays on one page
        for cell, value, width in zip(table.rows[n].cells, values, widths_mm):
            cell.width = Mm(width)
            first, *more = value.split("\n")
            cell.paragraphs[0].add_run(first).bold = n == 0
            for line in more:
                cell.add_paragraph(line)
    return table


def report(r, path, more=None):
    """more(doc): adds sections between the statements and the gaps."""
    from docx import Document
    from docx.shared import Mm, Pt
    from rtl import a4, has_arabic, ltr, rtl_document

    w = WORDS["en" if r.get("language") == "en" else "ar"]
    doc = Document()
    a4(doc)
    for s in doc.sections:
        s.left_margin = s.right_margin = Mm(20)
    doc.styles["Normal"].font.name, doc.styles["Normal"].font.size = "Arial", Pt(11)
    doc.add_heading(show(r["question"]), 0)
    doc.add_paragraph(f"{w['as_of']} {ltr(r['as_of'])}")
    doc.add_heading(w["answer"], 1)
    doc.add_paragraph(show(r["answer"]))
    sections = dict.fromkeys(s["section"] for s in r["statements"])
    for section in sections:
        doc.add_heading(section, 1)
        for s in (s for s in r["statements"] if s["section"] == section):
            p = doc.add_paragraph(style="List Bullet")
            if s["kind"] == "fact":
                refs = dict.fromkeys(e["source"] for e in s["evidence"])
                p.add_run(show(s["text"]) + (" \u200f" if has_arabic(s["text"]) else " "))  # keeps the reference after a number at the end
                p.add_run(ltr("".join(f"[{x}]" for x in refs)))
            else:
                p.add_run(w[s["kind"]] + ": ").bold = True
                p.add_run(show(s["text"]))
                about = f"{w['from']}: {s['basis']}" if s["kind"] == "inference" else f"{w['why']}: {s['basis']}"
                p.add_run(show(f" ({about})")).italic = True
    if more:
        more(doc)
    if r["gaps"]:
        doc.add_heading(w["gaps"], 1)
        for g in r["gaps"]:
            doc.add_paragraph(show(g), style="List Bullet")
    doc.add_heading(w["sources"], 1)
    grid(doc, [w["head"]] + [[s["id"], f"{s['title']}, {s['publisher']}\n{s['url']}", s["published"] or w["none"], s["accessed"]] for s in r["sources"]], (16, 98, 28, 28))
    if w is WORDS["ar"]:
        rtl_document(doc)
    doc.save(path)


def main(args):
    if len(args) < 2 or args[0] not in ("check", "report") or len(args) != {"check": 2, "report": 3}[args[0]]:
        sys.exit(__doc__)
    with open(args[1], encoding="utf-8") as f:
        record = json.load(f)
    wrong = problems(record)
    if wrong:
        print("\n".join(wrong))
        sys.exit(1)
    kinds = [s["kind"] for s in record["statements"]]
    if args[0] == "report":
        report(record, args[2])
    print(f"ok: {kinds.count('fact')} facts, {kinds.count('inference')} inferences, {kinds.count('assumption')} assumptions, {len(record['sources'])} sources")


if __name__ == "__main__":
    main(sys.argv[1:])

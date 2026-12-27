"""Company documents in Word: identity (letterhead, margins, styles) kept apart from content.

    from letterhead import load_identity, new_document, heading, table, signatures, finish
    identity = load_identity("neutral")            # or the path of an identity file given with the task
    doc = new_document(identity, lang="ar")        # "ar" or "en"
    heading(doc, "...", 1); doc.add_paragraph("...")
    table(doc, ["...", "..."], rows, widths_mm=[100, 70], numeric=[1])
    signatures(doc, ["First party", "Second party"])
    finish(doc, "out.docx")

An identity is a JSON file, with its pictures beside it. It holds only what is the same in every document:
    name, status ("draft" or "approved"), only_for (who a special variant belongs to, else absent),
    header { image, width_mm }, footer { image, width_mm } or { lines: [...] }, margins_mm, colours, font
Anything else (a client, a price, a date, a signature, a stamp) is refused when it is loaded.
"""

import json
import re
from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor

from rtl import a4, rtl_document

_HERE = Path(__file__).resolve().parent.parent / "identities"
_KEYS = {"name", "status", "only_for", "header", "footer", "margins_mm", "colours", "font"}
_COLOURS = {"heading", "table_head", "table_head_text", "line"}
_WORDS = {"ar": {"name": "الاسم", "sign": "التوقيع", "date": "التاريخ", "page": "صفحة", "of": "من"},
          "en": {"name": "Name", "sign": "Signature", "date": "Date", "page": "Page", "of": "of"}}


def load_identity(name_or_path, allow_draft=False, used_for=None):
    """Loads an identity. A draft, or a variant that belongs to somebody else, has to be asked for on purpose."""
    path = Path(name_or_path)
    if path.suffix != ".json":
        path = _HERE / f"{name_or_path}.json"
    identity = json.loads(path.read_text(encoding="utf-8"))
    extra = set(identity) - _KEYS
    if extra:
        raise ValueError(f"an identity holds no document content; remove: {', '.join(sorted(extra))}")
    missing = {"name", "status", "margins_mm", "colours", "font"} - set(identity)
    if missing or set(identity["colours"]) != _COLOURS or set(identity["margins_mm"]) != {"top", "bottom", "left", "right"}:
        raise ValueError(f"incomplete identity: {path.name}")
    if any(not re.fullmatch("[0-9A-F]{6}", c) for c in identity["colours"].values()):
        raise ValueError("colours are written like 1F2937")
    if identity["status"] != "approved" and not allow_draft:
        raise ValueError(f"the identity {identity['name']} is not approved yet")
    if identity.get("only_for") and identity["only_for"] != used_for:
        raise ValueError(f"the identity {identity['name']} is only for {identity['only_for']}")
    for part, keys in (("header", {"image", "width_mm"}), ("footer", {"image", "width_mm", "lines"})):
        block = identity.get(part)
        if block is None:
            continue
        if set(block) - keys:
            raise ValueError(f"unknown entries in {part}: {', '.join(sorted(set(block) - keys))}")
        if block.get("image"):
            image = (path.parent / block["image"]).resolve()
            if image.parent != path.parent.resolve() or not image.is_file():
                raise ValueError(f"the {part} picture has to be beside the identity file: {block['image']}")
            block["image"] = str(image)
    return identity


def _shade(cell, colour):
    shd = OxmlElement("w:shd")
    for k, v in (("val", "clear"), ("color", "auto"), ("fill", colour)):
        shd.set(qn("w:" + k), v)
    cell._tc.get_or_add_tcPr().append(shd)


def _field(paragraph, code):
    f = OxmlElement("w:fldSimple")
    f.set(qn("w:instr"), code)
    run = paragraph.add_run("1")
    f.append(run._r)
    paragraph._p.append(f)


def _picture(paragraph, block):
    inline = paragraph.add_run().add_picture(block["image"], width=Mm(block["width_mm"]))._inline
    for side in ("distT", "distB", "distL", "distR"):
        inline.set(side, "0")  # left out, some programs assume a gap and a full-width picture slips sideways


def new_document(identity, lang="ar"):
    if lang not in _WORDS:
        raise ValueError("lang is 'ar' or 'en'")
    doc = Document()
    doc._identity, doc._lang = identity, lang
    a4(doc)
    section = doc.sections[0]
    margins = identity["margins_mm"]
    section.left_margin, section.right_margin = Mm(margins["left"]), Mm(margins["right"])
    section.top_margin, section.bottom_margin = Mm(margins["top"]), Mm(margins["bottom"])
    section.header_distance = section.footer_distance = Mm(8)

    colour = RGBColor.from_string(identity["colours"]["heading"])
    for name, size, before, after in (("Normal", 11, 0, 6), ("Title", 20, 0, 10), ("Heading 1", 15, 14, 6), ("Heading 2", 12.5, 10, 4)):
        style = doc.styles[name]
        style.font.name, style.font.size = identity["font"], Pt(size)
        fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
        for theme in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
            fonts.attrib.pop(qn("w:" + theme), None)
        fonts.set(qn("w:cs"), identity["font"])
        style.paragraph_format.space_before, style.paragraph_format.space_after = Pt(before), Pt(after)
        if name != "Normal":
            style.font.bold, style.font.color.rgb = True, colour
            style.paragraph_format.keep_with_next = True
            borders = style.element.pPr.find(qn("w:pBdr"))
            if borders is not None:
                style.element.pPr.remove(borders)

    for name in ("Header", "Footer"):
        doc.styles[name].font.size = Pt(8.5)
        doc.styles[name].paragraph_format.space_after = Pt(0)
    if identity.get("header"):
        p = section.header.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _picture(p, identity["header"])
    footer = identity.get("footer") or {}
    p = section.footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    words = _WORDS[lang]
    p.add_run(words["page"] + " ")
    _field(p, "PAGE")
    p.add_run(f" {words['of']} ")
    _field(p, "NUMPAGES")
    for line in footer.get("lines", []):
        q = section.footer.add_paragraph(line, "Footer")
        q.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if footer.get("image"):
        q = section.footer.add_paragraph("", "Footer")
        q.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _picture(q, footer)
    return doc


def heading(doc, text, level=1):
    return doc.add_heading(text, level)


def _borders(table, colour):
    pr = table._tbl.tblPr
    el = OxmlElement("w:tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        b = OxmlElement("w:" + side)
        for k, v in (("val", "single"), ("sz", "4"), ("space", "0"), ("color", colour)):
            b.set(qn("w:" + k), v)
        el.append(b)
    pr.insert_element_before(el, "w:shd", "w:tblLayout", "w:tblCellMar", "w:tblLook", "w:tblCaption", "w:tblDescription", "w:tblPrChange")


def table(doc, header, rows, widths_mm, numeric=(), total_row=False):
    """A table whose header repeats on every page and whose rows never break across pages."""
    identity = doc._identity
    if len(widths_mm) != len(header) or any(len(r) != len(header) for r in rows):
        raise ValueError("every row and the widths need one entry per column")
    t = doc.add_table(0, len(header))
    t.alignment, t.autofit = WD_TABLE_ALIGNMENT.CENTER, False
    _borders(t, identity["colours"]["line"])
    for n, values in enumerate([header, *rows]):
        row = t.add_row()
        pr = row._tr.get_or_add_trPr()
        pr.append(OxmlElement("w:cantSplit"))
        if n == 0:
            pr.append(OxmlElement("w:tblHeader"))
        strong = n == 0 or (total_row and n == len(rows))
        for col, (cell, value) in enumerate(zip(row.cells, values)):
            cell.width = Mm(widths_mm[col])
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = p.paragraph_format.space_after = Pt(3)
            if col in numeric:
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            # the last rows stay together, so a total never stands alone on a new page
            p.paragraph_format.keep_with_next = True if n == 0 or len(rows) - 3 < n < len(rows) else None
            run = p.add_run("" if value is None else str(value))
            run.font.size = Pt(10)
            run.bold = strong or None
            if n == 0:
                _shade(cell, identity["colours"]["table_head"])
                run.font.color.rgb = RGBColor.from_string(identity["colours"]["table_head_text"])
    for col, width in zip(t.columns, widths_mm):
        col.width = Mm(width)
    after = doc.add_paragraph()
    after.paragraph_format.space_after = Pt(4)
    return t


def signatures(doc, parties):
    """Empty places for each party, kept together on one page. Nothing is ever filled in, signed or stamped."""
    words = _WORDS[doc._lang]
    for p in doc.paragraphs[-2:]:  # never a page with nothing but signatures
        p.paragraph_format.keep_with_next = True
    t = doc.add_table(1, len(parties))
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for cell, party in zip(t.rows[0].cells, parties):
        cell.paragraphs[0].add_run(party).bold = True
        cell.paragraphs[0].paragraph_format.space_before = Pt(18)
        for word in (words["name"], words["sign"], words["date"]):
            p = cell.add_paragraph(f"{word}: ........................")
            p.paragraph_format.space_before = Pt(10)
    t.rows[0]._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
    return t


def finish(doc, path):
    if doc._lang == "ar":
        rtl_document(doc, doc._identity["font"])
    doc.save(path)

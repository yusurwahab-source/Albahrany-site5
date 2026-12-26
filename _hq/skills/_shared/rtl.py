"""Right-to-left Arabic for python-docx and python-pptx, which have no API for it.

    from rtl import a4, ltr, rtl_document, rtl_table, rtl_paragraph, rtl_slide_text

Word needs four separate marks before Arabic behaves: the paragraph direction, the run direction,
the complex-script font, size and weight (ordinary bold and size are ignored for Arabic), and the
direction of tables. Call rtl_document(doc) last, after all the content is in.
"""

import re

ARABIC = re.compile(r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]")


def has_arabic(text):
    return bool(ARABIC.search(text or ""))


def ltr(text):
    """A number with its Latin unit or a model code, kept in order inside Arabic text ("50 kW", not "kW 50")."""
    return "\u200e" + text + "\u200e"


# ---- Word ----------------------------------------------------------------------------------

# the schema fixes the order of children; an element in the wrong place makes Word repair the file
_PPR_AFTER_BIDI = ("adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents",
                   "suppressOverlap", "jc", "textDirection", "textAlignment", "textboxTightWrap", "outlineLvl",
                   "divId", "cnfStyle", "rPr", "sectPr", "pPrChange")
_RPR_ORDER = ("rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline",
              "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing",
              "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText",
              "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath", "rPrChange")
_TBLPR_AFTER_BIDI = ("tblStyleRowBandSize", "tblStyleColBandSize", "tblW", "jc", "tblCellSpacing", "tblInd",
                     "tblBorders", "shd", "tblLayout", "tblCellMar", "tblLook", "tblCaption", "tblDescription",
                     "tblPrChange")
_SECTPR_AFTER_BIDI = ("rtlGutter", "docGrid", "printerSettings", "sectPrChange")


def a4(doc):
    """A4 pages, and the one setting python-docx's own template leaves invalid. For any language."""
    from docx.oxml.ns import qn
    from docx.shared import Mm

    for section in doc.sections:
        section.page_width, section.page_height = Mm(210), Mm(297)
    zoom = doc.settings.element.find(qn("w:zoom"))
    if zoom is not None and zoom.get(qn("w:percent")) is None:
        zoom.set(qn("w:percent"), "100")


def _put(parent, name, successors, **attrs):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    el = parent.find(qn("w:" + name))
    if el is None:
        el = OxmlElement("w:" + name)
        parent.insert_element_before(el, *("w:" + s for s in successors))
    for k, v in attrs.items():
        el.set(qn("w:" + k), v)
    return el


def _put_run(rpr, name, **attrs):
    return _put(rpr, name, _RPR_ORDER[_RPR_ORDER.index(name) + 1:], **attrs)


def _rtl_run(run, font):
    from docx.oxml.ns import qn

    if not has_arabic(run.text):
        return  # Latin words, numbers and model codes keep their own direction
    rpr = run._r.get_or_add_rPr()
    _put_run(rpr, "rFonts", cs=font)
    for plain, complex_script in (("b", "bCs"), ("i", "iCs")):
        el = rpr.find(qn("w:" + plain))
        if el is not None:
            _put_run(rpr, complex_script, val=el.get(qn("w:val")) or "1")
    size = rpr.find(qn("w:sz"))
    if size is not None:
        _put_run(rpr, "szCs", val=size.get(qn("w:val")))
    _put_run(rpr, "rtl", val="1")


def rtl_paragraph(paragraph, font="Arial"):
    """Direction and fonts of one paragraph. An alignment set before the call keeps its side of the page."""
    from docx.oxml.ns import qn

    ppr = paragraph._p.get_or_add_pPr()
    jc = ppr.find(qn("w:jc"))
    if ppr.find(qn("w:bidi")) is None and jc is not None:
        # in a right-to-left paragraph Word reads "left" as the starting side, which is the right
        side = jc.get(qn("w:val"))
        jc.set(qn("w:val"), {"left": "right", "right": "left"}.get(side, side))
    _put(ppr, "bidi", _PPR_AFTER_BIDI, val="1")
    for run in paragraph.runs:
        _rtl_run(run, font)


def rtl_table(table, font="Arial"):
    """First column on the right, and every Arabic paragraph in it right to left."""
    _put(table._tbl.tblPr, "bidiVisual", _TBLPR_AFTER_BIDI, val="1")
    seen = set()
    for row in table.rows:
        for cell in row.cells:
            if cell._tc in seen:
                continue
            seen.add(cell._tc)
            _block(cell, font)
            for p in cell.paragraphs:
                if p.text.strip() and not has_arabic(p.text) and p.alignment is None:
                    p.alignment = 2  # numbers and codes line up under their Arabic header, on the right


def _block(container, font):
    for p in container.paragraphs:
        if has_arabic(p.text) or not p.text.strip():
            rtl_paragraph(p, font)
    for t in container.tables:
        rtl_table(t, font)


def rtl_document(doc, font="Arial"):
    """The whole document: body, tables, headers, footers, the page itself and the styles in use."""
    from docx.oxml.ns import qn

    for style in doc.styles:
        rpr = getattr(style.element, "rPr", None)
        if rpr is None:
            continue
        # sizes and weights set on a style have to be repeated for complex scripts as well
        for plain, complex_script in (("b", "bCs"), ("i", "iCs"), ("sz", "szCs")):
            el = rpr.find(qn("w:" + plain))
            if el is not None:
                _put_run(rpr, complex_script, val=el.get(qn("w:val")) or "1")
        fonts = rpr.find(qn("w:rFonts"))
        if fonts is not None:
            fonts.attrib.pop(qn("w:cstheme"), None)
            fonts.set(qn("w:cs"), font)
    _block(doc, font)
    for section in doc.sections:
        _put(section._sectPr, "bidi", _SECTPR_AFTER_BIDI, val="1")
        for part in (section.header, section.footer, section.first_page_header, section.first_page_footer,
                     section.even_page_header, section.even_page_footer):
            if not part.is_linked_to_previous:
                _block(part, font)


# ---- PowerPoint ----------------------------------------------------------------------------

def rtl_slide_text(presentation, font="Arial"):
    """Every Arabic paragraph on every slide (groups, tables and notes too) and every table's direction."""
    for slide in presentation.slides:
        _shapes(slide.shapes, font)
        if slide.has_notes_slide:
            _shapes(slide.notes_slide.shapes, font)


def _shapes(shapes, font):
    for shape in shapes:
        if hasattr(shape, "shapes"):
            _shapes(shape.shapes, font)
        elif getattr(shape, "has_table", False):
            cells = [c for row in shape.table.rows for c in row.cells]
            if any(has_arabic(c.text) for c in cells):
                shape.table._tbl.tblPr.set("rtl", "1")
                for p in (p for c in cells for p in c.text_frame.paragraphs):
                    if p.alignment is None:
                        p.alignment = 3  # right; numbers line up under their Arabic header
            for c in cells:
                _frame(c.text_frame, font)
        elif shape.has_text_frame:
            _frame(shape.text_frame, font)


def _frame(frame, font):
    from pptx.oxml.ns import qn

    for p in frame.paragraphs:
        if not has_arabic("".join(r.text for r in p.runs)):
            continue
        ppr = p._p.get_or_add_pPr()
        ppr.set("rtl", "1")
        if ppr.get("algn") in (None, "l"):
            ppr.set("algn", "r")  # here "r" really is the right side
        for run in p.runs:
            if not has_arabic(run.text):
                continue
            rpr = run._r.get_or_add_rPr()
            rpr.set("lang", "ar-IQ")
            cs = rpr.find(qn("a:cs"))
            if cs is None:
                cs = rpr.makeelement(qn("a:cs"), {})
                after = [rpr.find(qn("a:" + n)) for n in ("sym", "hlinkClick", "hlinkMouseOver", "rtl", "extLst")]
                following = next((e for e in after if e is not None), None)
                following.addprevious(cs) if following is not None else rpr.append(cs)
            cs.set("typeface", font)

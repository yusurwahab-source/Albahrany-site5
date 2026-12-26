---
name: company_docs
description: Al Bahrany offers, contracts, annexes and reports in Word with the company letterhead or a neutral layout, computed totals, and "change the price only". In Arabic or English.
license: Al Bahrany, internal
---

# Company documents

Two things are kept apart: the **identity** (letterhead, footer, margins, colours) and the **content** of this one document. Script paths are relative to this skill's directory; there is usually no network.

## Identity

- `neutral` is always there: no logo, no company name. Use it when a neutral or anonymous version is asked for.
- The company identity comes with the task as a `.json` file and its pictures. Copy them into one folder under their original names, then pass the path of the `.json`.
- If the task gives no company identity, use `neutral` and say so in the summary. Never build a letterhead from a logo found in an old document, on a website or in memory.
- A draft identity, or one that is `only_for` somebody else, is refused. Report that instead of working around it.

## Content

- An old document given as an example shows the arrangement only. Its client, prices, dates, numbers, terms, validity and payment schedule are **not** defaults: take each from the task, or leave the place visibly empty (`[السعر: غير متوفر]`) and list it.
- **Never place a signature or a stamp**, even when an example has one. `signatures()` draws empty places.
- An offer and its annex are two documents. Do not add their totals, and do not move terms from one into the other. Alternatives in one offer are never added together.
- Do not convert a currency unless the task gives the rate, its source and its date.

## Prices

Write the offer as JSON (format at the top of `scripts/quote.py`) and take every total from it:

```bash
python3 scripts/quote.py totals offer.json
python3 scripts/quote.py reprice offer.json '{"1": "810"}' new-offer.json   # "change the price only"
```

`reprice` changes the named unit prices and nothing else, and prints every figure that changed: put that list in the summary. Then make the document again from the new file. A missing price gives no total, only a known subtotal: show it as incomplete, never as zero.

## Making the document

```python
import sys; sys.path.insert(0, "/tmp/skills/company_docs/scripts")
from letterhead import load_identity, new_document, heading, table, signatures, finish
from quote import totals, show
from rtl import ltr

doc = new_document(load_identity("neutral"), lang="ar")
doc.add_paragraph("عنوان المستند", style="Title")
doc.add_paragraph("القدرة " + ltr("50 kW"))          # numbers with Latin units, model codes
heading(doc, "الأسعار", 1)
table(doc, ["ت", "الوصف", "المجموع USD"], rows, widths_mm=[12, 118, 40], numeric=[0, 2], total_row=True)
signatures(doc, ["الطرف الأول", "الطرف الثاني"])
finish(doc, "/mnt/session/outputs/offer.docx")
```

- Column widths add up to the page width less the margins (170 mm for `neutral`).
- Arabic and English versions of one document come from the same data. Afterwards compare them: same items, quantities, models and figures.
- File name: kind, subject, version and date, for example `Quotation_ProjectA_R02_2026-01-15.docx`.

## Verify

```bash
python3 scripts/office/soffice.py --headless --convert-to pdf offer.docx
pdftoppm -r 100 -png offer.pdf page
```

Look at every page: letterhead sharp and complete, nothing on top of it, table header repeated on each page, no row cut, total not alone on a page, numbers and units in the right order, signature places empty.

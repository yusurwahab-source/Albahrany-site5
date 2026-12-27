<!-- Adapted for ALBAHRANY HQ from anthropics/skills (Apache-2.0, see LICENSE.txt and NOTICE.md). -->

# Filling PDF forms

Paths are relative to the skill's directory. Leave a field empty when the task does not give its value, and list it as missing. Never sign, tick a declaration or fill a date of signature on someone's behalf.

`python3 scripts/check_fillable_fields.py form.pdf` tells you which part below applies.

## The form has fields

1. `python3 scripts/extract_form_field_info.py form.pdf field_info.json` lists every field: `field_id`, `page`, `rect`, and `type` (`text`, `checkbox` with `checked_value` and `unchecked_value`, `radio_group` with `radio_options`, `choice` with `choice_options`).
2. `pdftoppm -r 150 -png form.pdf page` and look at the pages to understand what each field asks for. `rect` is `[left, bottom, right, top]` in points from the bottom left.
3. Write `field_values.json`: `[{ "field_id": "...", "page": 1, "description": "...", "value": "..." }]`. For a checkbox or radio button use exactly one of its listed values.
4. `python3 scripts/fill_fillable_fields.py form.pdf field_values.json filled.pdf` checks ids, pages and values, and refuses wrong ones.
5. Render the result and look at it.

## The form has no fields

Text is placed on top of the page.

1. Find the labels: `pdftotext -bbox-layout form.pdf labels.html` gives each word as `xMin yMin xMax yMax` in points from the top left. On a scan it gives nothing: render the page and measure in pixels.
2. Write `fields.json`:

```json
{
  "pages": [{ "page_number": 1, "pdf_width": 595, "pdf_height": 842 }],
  "form_fields": [{
    "page_number": 1, "description": "Project name", "field_label": "Project",
    "label_bounding_box": [43, 63, 87, 73],
    "entry_bounding_box": [92, 63, 260, 79],
    "entry_text": { "text": "...", "font_size": 10 }
  }]
}
```

   Boxes are `[left, top, right, bottom]` from the top left, in points. If you measured in pixels, give `image_width` and `image_height` instead of `pdf_width` and `pdf_height`, for every page.
3. `python3 scripts/check_bounding_boxes.py fields.json` reports boxes that overlap or are too low for their text. Fix them first.
4. `python3 scripts/create_validation_image.py 1 fields.json page-1.png check.png` draws the boxes on the page picture (pixel coordinates only).
5. `python3 scripts/fill_pdf_form_with_annotations.py form.pdf fields.json filled.pdf`, then render and look.

**Arabic values:** many viewers do not join the letters of text added in step 5 or typed into a field. Render the result; if the letters are separate or reversed, make a transparent page of the same size with the Arabic text in HTML, print it with Chromium, and lay it over the form with `pypdf` (`page.merge_page`).

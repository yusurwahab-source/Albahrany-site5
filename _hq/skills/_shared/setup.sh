#!/bin/sh
# Run once after unpacking. Works without a network: the only package the scripts need beyond the
# sandbox's own Python libraries travels with the skill.
here=$(cd "$(dirname "$0")" && pwd)
python3 -c 'import defusedxml' 2>/dev/null || {
  python3 -m pip install -q --no-index --no-deps "$here"/vendor/*.whl 2>/dev/null ||
  python3 -m pip install -q --no-index --no-deps --break-system-packages "$here"/vendor/*.whl
}
python3 -c 'import defusedxml, lxml, openpyxl, docx, pptx, pypdf' && command -v soffice pdftoppm >/dev/null && echo "ready: $here" || { echo "some tools are missing in this sandbox: say so in the result" >&2; exit 1; }
[ -n "$(fc-list :lang=ar)" ] || echo "warning: no Arabic font here, so Arabic in rendered PDFs and previews will be broken; say so in the result"

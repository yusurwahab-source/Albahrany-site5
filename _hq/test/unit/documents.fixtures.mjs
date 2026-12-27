// Builders for small synthetic files. Every name, price and project here is invented.
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A text PDF; pages = array of arrays of lines (Latin text). An empty page stands for a scanned one. */
export function pdf(pages) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  const kids = [];
  for (const lines of pages) {
    const body = lines.map((l, i) => `BT /F1 11 Tf 50 ${780 - i * 18} Td (${l.replace(/([()\\])/g, '\\$1')}) Tj ET`).join('\n');
    objs.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objs.length} 0 R >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offs = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return strToU8(out);
}

/** A Word file. A paragraph is a string; an array of arrays is a table. */
export function docx(blocks, { header = [], media = false, raw = '' } = {}) {
  const p = (t) => `<w:p><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
  const table = (rows) => `<w:tbl>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
  const files = {
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': `<w:document><w:body>${blocks.map((b) => (Array.isArray(b) ? table(b) : p(b))).join('')}${raw}</w:body></w:document>`,
  };
  if (header.length) files['word/header1.xml'] = `<w:hdr>${header.map(p).join('')}</w:hdr>`;
  if (media) files['word/media/image1.png'] = 'png';
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

/** An Excel file: { sheetName: rows }. A cell is a string, a number, or {date: serial}. */
export function xlsx(sheets) {
  const shared = [];
  const col = (i) => String.fromCharCode(65 + i);
  const cell = (v, r, c) => {
    const ref = col(c) + (r + 1);
    if (v === null) return '';
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    if (v.date) return `<c r="${ref}" s="1"><v>${v.date}</v></c>`;
    if (v.formula) return `<c r="${ref}"><f>${v.formula}</f><v>${v.value}</v></c>`;
    let i = shared.indexOf(v); if (i < 0) i = shared.push(v) - 1;
    return `<c r="${ref}" t="s"><v>${i}</v></c>`;
  };
  const names = Object.keys(sheets);
  const files = { '[Content_Types].xml': '<Types/>' };
  names.forEach((n, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData>${sheets[n].map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  });
  files['xl/workbook.xml'] = `<workbook xmlns:r="r"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
  files['xl/_rels/workbook.xml.rels'] = `<Relationships>${names.map((n, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`;
  files['xl/sharedStrings.xml'] = `<sst>${shared.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`;
  files['xl/styles.xml'] = '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>';
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

/** In-memory stand-in for the R2 binding. */
export function fakeR2() {
  const store = new Map();
  return {
    store,
    puts: 0,
    async put(key, body, opts) {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      // The real binding refuses a body that does not match the stated checksum.
      if (opts?.sha256 && createHash('sha256').update(bytes).digest('hex') !== opts.sha256) throw new Error('put: The SHA-256 checksum you specified did not match what we received. (10037)');
      this.puts++; store.set(key, { bytes, opts });
      return { key, size: bytes.length };
    },
    async head(key) { return store.has(key) ? { key } : null; },
    async get(key) { const o = store.get(key); return o ? { body: o.bytes, async arrayBuffer() { return o.bytes.slice().buffer; } } : null; },
  };
}

// Reads the text of Word (.docx) and Excel (.xlsx) files: both are zip archives of XML.
import { unzipSync, strFromU8 } from 'fflate';

const MAX_XML = 80 * 1024 * 1024;   // refuse archives that unpack to more than this

export function unzipXml(bytes) {
  let total = 0;
  const names = [];
  const files = unzipSync(bytes, {
    filter: (f) => {
      names.push(f.name);
      if (!/\.(xml|rels)$/.test(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_XML) throw new Error('archive unpacks to too much data');
      return true;
    },
  });
  return { names, xml: (name) => (files[name] ? strFromU8(files[name]) : null) };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const cp = (n) => (n > 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : '');
const decode = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, h, d, n) => (h ? cp(parseInt(h, 16)) : d ? cp(Number(d)) : ENT[n] ?? m));
const attr = (tag, name) => { const m = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)); return m ? decode(m[1]) : null; };

function wordText(xml) {
  const clean = xml.replace(/<mc:Fallback>[^]*?<\/mc:Fallback>/g, '');   // the same text box, a second time
  let out = '';
  const cells = [];                                                     // start of the open table cell, per nesting level
  for (const m of clean.matchAll(/<(\/?)w:(t|p|tab|br|tc|tr)(?=[\s/>])([^>]*)>([^<]*)/g)) {
    const [, close, tag, rest, text] = m;
    const empty = rest.endsWith('/');
    if (tag === 't') { if (!close && !empty) out += decode(text); }
    else if (tag === 'tab') out += '\t';
    else if (tag === 'br') out += '\n';
    else if (tag === 'p') { if (close || empty) out += '\n'; }
    else if (tag === 'tc') {
      if (!close) cells.push(out.length);
      else { const at = cells.pop(); out = out.slice(0, at) + out.slice(at).trim().replace(/\n+/g, ' ') + ' | '; }
    } else if (close) out = out.replace(/ \| $/, '') + '\n';
  }
  return out;
}

export function readDocx(bytes) {
  const zip = unzipXml(bytes);
  const main = zip.xml('word/document.xml');
  if (main === null) throw new Error('not a Word document');
  const parts = (kind) => zip.names.filter((n) => new RegExp(`^word/${kind}\\d*\\.xml$`).test(n)).sort().map((n) => wordText(zip.xml(n)));
  // Letterheads repeat for first, odd and even pages: keep each different one once.
  const text = [...new Set(parts('header')), wordText(main), ...new Set(parts('footer'))].join('\n');
  return { units: [{ page: null, text }], pages: null, hasImages: zip.names.some((n) => n.startsWith('word/media/')) };
}

function dateStyles(xml) {
  if (!xml) return [];
  const custom = new Map([...xml.matchAll(/<numFmt\s([^>]*)>/g)].map((m) => [attr(m[1], 'numFmtId'), attr(m[1], 'formatCode') || '']));
  const xfs = xml.match(/<cellXfs[^>]*>([^]*?)<\/cellXfs>/)?.[1] || '';
  return [...xfs.matchAll(/<xf\s([^>]*)>/g)].map((m) => {
    const id = attr(m[1], 'numFmtId');
    const code = custom.get(id);
    return code !== undefined ? /[yd]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) : (id >= 14 && id <= 17) || Number(id) === 22;
  });
}
const richText = (xml) => [...xml.replace(/<rPh[^]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decode(m[1])).join('');
const number = (v) => { const n = Number(v); return Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : v; };

export function readXlsx(bytes) {
  const zip = unzipXml(bytes);
  const book = zip.xml('xl/workbook.xml');
  if (book === null) throw new Error('not an Excel workbook');
  const shared = [...(zip.xml('xl/sharedStrings.xml') || '').matchAll(/<si>([^]*?)<\/si>|<si\/>/g)].map((m) => richText(m[1] || ''));
  const isDate = dateStyles(zip.xml('xl/styles.xml'));
  const epoch = /date1904="(1|true)"/.test(book) ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const rels = new Map([...(zip.xml('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\s([^>]*)>/g)].map((m) => [attr(m[1], 'Id'), attr(m[1], 'Target')]));
  const units = [...book.matchAll(/<sheet\s([^>]*)>/g)].map((m, i) => {
    const target = (rels.get(attr(m[1], 'r:id')) || '').replace(/^\/?(xl\/)?/, 'xl/');
    const rows = [];
    for (const row of (zip.xml(target) || '').matchAll(/<row(?:\s[^>]*)?>([^]*?)<\/row>/g)) {
      const cells = [];
      for (const c of row[1].matchAll(/<c(\s[^>]*?)?(?:\/>|>([^]*?)<\/c>)/g)) {
        const type = attr(c[1] || '', 't');
        const body = c[2] || '';
        const v = body.match(/<v(?:\s[^>]*)?>([^<]*)<\/v>/)?.[1];
        let text = '';
        if (type === 'inlineStr') text = richText(body);
        else if (!v) continue;                    // empty, or a formula whose result was never saved
        else if (type === 's') text = shared[Number(v)] ?? '';
        else if (type === 'str' || type === 'e') text = decode(v);
        else if (type === 'b') text = v === '1' ? 'TRUE' : 'FALSE';
        else if (isDate[Number(attr(c[1] || '', 's') || 0)] && Number(v) > 0 && Number(v) < 80000) text = new Date(epoch + Math.floor(Number(v)) * 86400000).toISOString().slice(0, 10);
        else text = number(v);
        text = text.trim().replace(/\s+/g, ' ');
        if (text) cells.push(text);
      }
      if (cells.length) rows.push(cells.join(' | '));
    }
    return { page: i + 1, title: attr(m[1], 'name') || '', rows };
  });
  return {
    pages: units.length,
    units: units.filter((u) => u.rows.length).map((u) => ({ page: u.page, text: [u.title, ...u.rows].join('\n') })),
    hasImages: zip.names.some((n) => n.startsWith('xl/media/')),
  };
}

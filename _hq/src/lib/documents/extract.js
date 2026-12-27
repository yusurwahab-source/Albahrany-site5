// Turns a file into text, page by page, and says honestly when it cannot.
// status: extracted, needs_ocr (scan or picture), unsupported (format), failed (damaged or locked).
import { readDocx, readXlsx } from './office.js';

const MAX_TEXT = 3_000_000;       // characters indexed per file
const MOSTLY_BROKEN = 0.3;        // above this share of unreadable characters only sound fonts are kept
export const MIN_PAGE = 15;              // fewer visible characters than this means the page is a picture

const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff', txt: 'text/plain', csv: 'text/csv', md: 'text/markdown',
};
export const extOf = (name) => (String(name || '').match(/\.([a-z0-9]{1,5})$/i)?.[1] || '').toLowerCase();
export const mimeOf = (name) => MIME[extOf(name)] || 'application/octet-stream';

export const visible = (s) => s.replace(/\s/g, '').length;
// PDFs often store Arabic as ready-shaped letters; turn those back into ordinary ones and leave the rest alone.
// A joined "لا" often comes out swapped; after the article that is unmistakable ("األزرق") and is put right.
const plainArabic = (s) => s.replace(/[\uFB50-\uFDFF\uFE70-\uFEFC]+/g, (m) => m.normalize('NFKC'))
  .replace(/(?<!\p{L})([وفبك]?)ا([أإآا])ل/gu, '$1ال$2');

/** Rebuilds the lines of a PDF page from positioned pieces, in reading order for Arabic and Latin. */
export function linesFromItems(items) {
  const lines = [];
  const turned = [];
  for (const it of items) {
    if (!it.str) continue;
    const [a, b, , d, x, y] = it.transform;
    if (Math.abs(b) > Math.abs(a)) { turned.push(it.str); continue; }          // text written sideways
    const size = it.height || Math.abs(d) || 10;
    // pdf.js already lists pieces roughly line by line, so only recent lines can match.
    let line = lines.slice(-40).reverse().find((l) => Math.abs(l.y - y) < 0.4 * Math.max(size, l.size));
    if (!line) lines.push(line = { y, size, items: [] });
    line.size = Math.max(line.size, size);
    line.items.push({ str: it.str, x, end: x + it.width });
  }
  lines.sort((p, q) => q.y - p.y);
  return [...lines.map(lineText), turned.join(' ')].map((l) => plainArabic(l).replace(/[ \t\u00A0]+/g, ' ').trim()).filter(Boolean).join('\n');
}

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
const NUM = /^[\s\d٠-٩۰-۹.,٫٬:/%+-]*[\d٠-٩۰-۹][\s\d٠-٩۰-۹.,٫٬:/%+-]*$/;
const classOf = (s) => (NUM.test(s) ? 'L' : RTL.test(s) ? 'R' : /\p{L}/u.test(s) ? 'L' : 'N');

function lineText(line) {
  const sorted = line.items.sort((p, q) => p.x - q.x);
  const items = sorted.filter((i) => i.str.trim());
  const typedSpace = new Set(sorted.filter((it, i) => i && !sorted[i - 1].str.trim()));
  if (!items.length) return '';
  // Columns: a wide gap. Words: a small one (spaces in the file are often only gaps).
  const cells = [[]];
  let end = null;
  let prev = null;
  for (const it of items) {
    const gap = end === null ? 0 : it.x - end;
    // Two numbers set apart without a typed space are neighbouring cells, not one number.
    const numbers = prev && gap > 0.15 * line.size && !typedSpace.has(it) && NUM.test(prev.str) && NUM.test(it.str);
    prev = it;
    if (gap > 2 * line.size || numbers) cells.push([]);
    cells[cells.length - 1].push({ ...it, space: gap > 0.15 * line.size, cls: classOf(it.str) });
    end = Math.max(end ?? it.end, it.end);
  }
  const all = items.map((i) => i.str).join('');
  const rtl = (all.match(new RegExp(RTL, 'g')) || []).length >= (all.match(/[a-z]/gi) || []).length && RTL.test(all);
  const texts = cells.map((c) => cellText(c, rtl));
  return (rtl ? texts.reverse() : texts).join(' | ');
}

/** Puts pieces sorted left to right into reading order: numbers and Latin stay left to right inside Arabic, and the reverse. */
function cellText(items, rtl) {
  const base = rtl ? 'R' : 'L';
  const near = (i, step) => { for (let k = i + step; items[k]; k += step) if (items[k].cls !== 'N') return items[k].cls; return base; };
  const dir = items.map((it, i) => (it.cls !== 'N' ? it.cls : near(i, -1) === near(i, 1) ? near(i, 1) : base));
  const runs = [];
  items.forEach((it, i) => {
    const r = runs[runs.length - 1];
    if (r && r.dir === dir[i]) r.items.push(it); else runs.push({ dir: dir[i], items: [it] });
  });
  const join = (list, reversed) => list.map((it, i) => {
    // `space` tells whether there is a gap on the left of the piece.
    const gap = reversed ? list[i - 1]?.space : it.space;
    return (i && gap ? ' ' : '') + it.str;
  }).join('');
  const parts = runs.map((r) => ({ space: r.items[0].space, str: join(r.dir === 'R' ? [...r.items].reverse() : r.items, r.dir === 'R') }));
  return join(rtl ? parts.reverse() : parts, rtl);
}

/**
 * Some PDFs store glyph numbers and no letter table. In fonts kept in the usual TrueType order a glyph number is the
 * letter's code minus 29. A font is restored only when that reading fits all of it; otherwise nothing is guessed,
 * because a wrong guess would invent figures. Takes and returns the items of every page.
 */
export function restoreCodes(pages) {
  const fonts = new Map();
  for (const it of pages.flat()) fonts.set(it.fontName, (fonts.get(it.fontName) || '') + it.str);
  const shifted = new Set();
  for (const [font, text] of fonts) {
    if (text.length < 10 || !/[\u0003-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) continue;
    if (!/^[\u0003-\u0061]+$/.test(text)) continue;
    const plain = shift(text);
    if (plain.replace(/[^A-Za-z0-9 ]/g, '').length >= 0.8 * plain.length && !/["#$!]/.test(plain)) shifted.add(font);
  }
  return shifted.size ? pages.map((items) => items.map((it) => (shifted.has(it.fontName) ? { ...it, str: shift(it.str) } : it))) : pages;
}
/** Items of the fonts whose letters can all be read. In a font of codes even what looks like a figure is a letter. */
export function soundFonts(pages) {
  const fonts = new Map();
  for (const it of pages.flat()) fonts.set(it.fontName, (fonts.get(it.fontName) || '') + it.str);
  const sound = new Set([...fonts].filter(([, text]) => visible(text) >= 20 && unreadable(text) === 0).map(([font]) => font));
  return pages.map((items) => items.filter((it) => sound.has(it.fontName)));
}
const shift = (s) => [...s].map((c) => String.fromCharCode(c.charCodeAt(0) + 29)).join('');

async function readPdf(bytes) {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(bytes.slice(), { verbosity: 0 });      // pdf.js takes the buffer over
  try {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      pages.push((await page.getTextContent()).items.filter((i) => i.str));
      page.cleanup();
    }
    const lines = (list) => list.map((items, i) => ({ page: i + 1, text: linesFromItems(items) }));
    const restored = restoreCodes(pages);
    const units = lines(restored);
    if (unreadable(units.map((u) => u.text).join('')) <= MOSTLY_BROKEN) return { pages: pdf.numPages, units, paged: true };
    const kept = lines(soundFonts(restored));
    return kept.some((u) => visible(u.text) >= MIN_PAGE) ? { pages: pdf.numPages, units: kept, partial: true } : { pages: pdf.numPages, units, paged: true };
  } finally { await pdf.destroy?.(); }
}

function readPlain(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder('windows-1256').decode(bytes); }           // old Arabic Windows files
  return { pages: null, units: [{ page: null, text }] };
}

const starts = (b, sig) => sig.every((x, i) => b[i] === x);

// Letters outside the scripts our documents use (Latin, Arabic, Greek, Cyrillic, Hebrew, Chinese, Japanese, Korean) come from such fonts too.
const STRANGE = /[\u0180-\u02AF]|(?![\p{Script=Latin}\p{Script=Arabic}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}])\p{L}/gu;
/** Some PDFs give codes instead of letters (their fonts have no letter table). */
export function unreadable(text) {
  const broken = (text.match(/[\uE000-\uF8FF\uFFFD\u0001-\u0008\u000B-\u001F]/g) || []).length + (text.match(STRANGE) || []).length;
  return broken / Math.max(visible(text), 1);
}
export const PARTLY_UNREADABLE = 'some letters cannot be read; only part of the text is right';

export async function extractText(bytes, fileName) {
  const ext = extOf(fileName);
  const none = (status, note) => ({ status, note, pages: null, units: [] });
  let r;
  try {
    if (starts(bytes, [0x25, 0x50, 0x44, 0x46])) r = await readPdf(bytes);
    else if (starts(bytes, [0x50, 0x4B, 3, 4]) && /^(docx|docm|dotx)$/.test(ext)) r = readDocx(bytes);
    else if (starts(bytes, [0x50, 0x4B, 3, 4]) && /^(xlsx|xlsm|xltx)$/.test(ext)) r = readXlsx(bytes);
    else if (/^(jpe?g|png|webp|heic|tiff?|bmp|gif)$/.test(ext)) return none('needs_ocr', 'picture');
    else if (/^(txt|csv|md)$/.test(ext)) r = readPlain(bytes);
    else if (/^(pdf|docx|xlsx)$/.test(ext)) return none('failed', 'the content does not match the file type');
    else return none('unsupported', 'no text reader for .' + (ext || '?'));
  } catch (e) {
    return none('failed', e?.name === 'PasswordException' ? 'locked with a password' : String(e?.message || e).slice(0, 200));
  }
  for (const u of r.units) u.text = u.text.replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const all = r.units.map((u) => u.text).join('');
  const broken = unreadable(all);
  if (broken > MOSTLY_BROKEN) return { ...none('needs_ocr', 'the fonts in the file do not map to letters'), pages: r.pages };
  const empty = r.paged ? r.units.filter((u) => visible(u.text) < MIN_PAGE).map((u) => u.page) : [];
  if (r.paged ? empty.length === r.units.length : !visible(all)) {
    return { ...none(r.paged || r.hasImages ? 'needs_ocr' : 'extracted', r.paged || r.hasImages ? 'scan' : 'the file is empty'), pages: r.pages };
  }
  const notes = empty.length ? ['pages without readable text: ' + empty.join(', ')] : [];
  let left = MAX_TEXT;
  const units = [];
  for (const u of r.units) {
    if (!u.text) continue;
    if (left <= 0) break;
    units.push({ ...u, text: u.text.slice(0, left) });
    left -= u.text.length;
  }
  if (left < 0) notes.push('very long file: only the first ' + MAX_TEXT + ' characters are indexed');
  const partly = r.partial || broken > 0.01;
  if (partly) notes.unshift(PARTLY_UNREADABLE);
  return { status: partly ? 'needs_ocr' : 'extracted', pages: r.pages, units, note: notes.join('; ') || null };
}

// The research record a sandbox hands in (research.json), and what makes it acceptable (T-022).
// The same rules are in skills/research/scripts/research.py, where the agent can still correct its
// work; here they decide. One set of test cases runs against both. Pure functions, no network.

export const MAX_SOURCES = 30;
const MAX_STATEMENTS = 300, MAX_EVIDENCE = 15;
const MIN_QUOTE = 15;                // letters and digits; anything shorter is on half the web
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const filled = (s) => typeof s === 'string' && s.trim() !== '';
const list = (x) => (Array.isArray(x) ? x.map((e) => e ?? {}) : []);

/** Western digits, a plain minus and decimal point, no thousands separators, no invisible or Arabic vowel marks. */
function plain(text) {
  return String(text).normalize('NFKC').replace(/[\p{Cf}\p{M}\u0640]/gu, '').toLowerCase()
    .replace(/[\u0660-\u0669]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[\u06f0-\u06f9]/g, (d) => d.charCodeAt(0) - 0x6f0)
    .replace(/\u066b/g, '.').replace(/(?<=\d)[,\u066c](?=\d{3}(?!\d))/g, '')
    .replace(/(?<![\p{L}\p{N}])[-\u2212\u2013](?=\d)/gu, '\u0001').replace(/(?<=\d)\.(?=\d)/g, '\u0002');
}
/** Only what carries meaning: letters, digits, signs and decimal points. Two figures stay two figures. */
function essence(text) {
  return plain(text).replace(/[^\p{L}\p{N}\u0001\u0002]+/gu, ' ').trim().replace(/(?<=\d) (?=\d)/g, '_').replaceAll(' ', '').replaceAll('\u0001', '-').replaceAll('\u0002', '.');
}
const figures = (text) => (plain(text).match(/\u0001?\d+(\u0002\d+)*/g) || []).map((n) => n.replace('\u0001', '-').replaceAll('\u0002', '.'));

/** For one page: tells whether it says a phrase, whatever its markup, spacing and punctuation. 5 is not found in 50, 5.2 or -5. */
export function finder(page) {
  const text = essence(page);
  return (quote) => {
    const q = essence(quote);
    if (!q) return false;
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
      const cutBefore = /^\d/.test(q) && at > 0 && /[\d.-]/.test(text[at - 1]);
      const cutAfter = /\d$/.test(q) && /^\.?\d/.test(text.slice(at + q.length, at + q.length + 2));
      if (!cutBefore && !cutAfter) return true;
    }
    return false;
  };
}
export const contains = (page, quote) => finder(page)(quote);

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', minus: '\u2212', ndash: '\u2013', mdash: '\u2014', deg: '\u00b0', rsquo: '\u2019', lsquo: '\u2018', times: '\u00d7' };
const char = (n) => (n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' ');
const HIDDEN = Object.fromEntries(['script', 'style', 'noscript', 'template'].map((n) => [n, new RegExp(`</${n}\\b`, 'gi')]));
/**
 * The readable text of an HTML page. One pass from start to end: the page comes from anybody, and
 * patterns that look ahead for a closing mark can be made to run for minutes.
 */
export function pageText(html) {
  const out = [];
  const opening = /<(script|style|noscript|template)\b/iy;
  for (let i = 0; i < html.length;) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { out.push(html.slice(i)); break; }
    out.push(html.slice(i, lt));
    if (!/[a-z/!?]/i.test(html[lt + 1] || '')) { out.push('<'); i = lt + 1; continue; }
    out.push(' ');
    const comment = html.startsWith('<!--', lt);
    const end = html.indexOf(comment ? '-->' : '>', lt);
    if (end < 0) break;
    i = end + (comment ? 3 : 1);
    opening.lastIndex = lt;
    const hidden = !comment && opening.exec(html);
    if (hidden) {
      const closing = HIDDEN[hidden[1].toLowerCase()];
      closing.lastIndex = i;
      const m = closing.exec(html);
      if (!m) break;
      i = m.index;
    }
  }
  return out.join('').replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w{2,8}));/gi, (all, hex, dec, name) => (hex ? char(parseInt(hex, 16)) : dec ? char(Number(dec)) : NAMED[name] ?? all));
}

/** A page on the public web: a host name, the usual port, no sign-in details. */
export function webAddress(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  return ['http:', 'https:'].includes(u.protocol) && !u.port && !u.username && !u.password && HOST.test(u.hostname);
}

/** Everything wrong with a record, in words; empty when it is acceptable. */
export function problems(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return ['the record is not an object'];
  const out = [];
  for (const k of ['question', 'answer']) if (!filled(record[k])) out.push(`${k} is missing`);
  if (!/^\d{4}-\d\d-\d\d$/.test(record.as_of)) out.push('as_of must be a date (YYYY-MM-DD)');
  if (!Array.isArray(record.gaps) || !record.gaps.every(filled)) out.push('gaps must be a list of what was not found (it may be empty)');
  const sources = list(record.sources), statements = list(record.statements);
  if (!sources.length || sources.length > MAX_SOURCES) out.push(`sources: between 1 and ${MAX_SOURCES} are needed`);
  if (!statements.length || statements.length > MAX_STATEMENTS) out.push(`statements: between 1 and ${MAX_STATEMENTS} are needed`);

  const ids = new Set(), seen = new Set(), used = new Set();
  const name = (x) => {
    const id = filled(x.id) ? x.id : '(no id)';
    if (!filled(x.id)) out.push('an entry has no id');
    else if (seen.has(id)) out.push(`${id}: the id is used twice`);
    seen.add(id);
    return id;
  };
  for (const s of sources) {
    const id = name(s);
    ids.add(id);
    if (!filled(s.title) || !filled(s.publisher)) out.push(`${id}: title and publisher are needed`);
    if (!webAddress(s.url)) out.push(`${id}: not the address of a public web page`);
    if (!/^\d{4}-\d\d-\d\d$/.test(s.accessed)) out.push(`${id}: accessed must be the day it was read (YYYY-MM-DD)`);
    if (s.published !== null && !/^\d{4}(-\d\d(-\d\d)?)?$/.test(s.published)) out.push(`${id}: published must be a date, or null when the page gives none`);
  }
  const known = new Set(statements.map((s) => s.id));
  for (const s of statements) {
    const id = name(s);
    if (!filled(s.text) || !filled(s.section)) out.push(`${id}: text and section are needed`);
    if (s.kind === 'fact') {
      const evidence = list(s.evidence);
      if (!evidence.length) out.push(`${id}: a fact needs a source and its words; otherwise it is an inference or an assumption`);
      if (evidence.length > MAX_EVIDENCE) out.push(`${id}: at most ${MAX_EVIDENCE} quotations for one fact`);
      for (const e of evidence) {
        if (!ids.has(e.source)) out.push(`${id}: no such source: ${e.source}`);
        used.add(e.source);
        if (!filled(e.quote) || essence(e.quote).length < MIN_QUOTE) out.push(`${id}: quote a whole phrase from ${e.source}`);
      }
      const quoted = new Set(evidence.flatMap((e) => figures(e.quote ?? '')));
      for (const n of figures(s.text ?? '')) if (!quoted.has(n)) out.push(`${id}: the figure ${n} is not in its quotes; a converted or calculated figure is an inference`);
    } else if (s.kind === 'inference') {
      const from = list(s.from);
      if (!from.length || from.some((f) => !known.has(f) || f === s.id)) out.push(`${id}: an inference names the statements it rests on`);
      if (!filled(s.basis)) out.push(`${id}: say how it follows (basis)`);
    } else if (s.kind === 'assumption') {
      if (!filled(s.basis)) out.push(`${id}: say why it is assumed (basis)`);
    } else out.push(`${id}: kind must be fact, inference or assumption`);
  }
  for (const id of ids) if (!used.has(id)) out.push(`${id}: no fact uses this source; remove it`);
  return out;
}

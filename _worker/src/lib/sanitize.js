// Server-side clean-up of article HTML (from the visual editor, or pasted from ChatGPT, Claude, Word…).
// Only an allow-list of tags and attributes survives. Everything that can run code, load another
// site or change the page's look (scripts, styles, frames, forms, event handlers, style/class
// attributes, javascript: links, outside images) is removed. Uses the HTMLRewriter built into Workers.

const KEEP = {
  p: [], br: [], hr: [],
  h2: [], h3: [], h4: [],
  strong: [], b: [], em: [], i: [], u: [], s: [], sub: [], sup: [], mark: [], small: [],
  blockquote: [], code: [], pre: [],
  ul: [], ol: ['start', 'reversed'], li: [],
  a: ['href', 'title'],
  img: ['src', 'alt', 'width', 'height'],
  figure: [], figcaption: [],
  table: [], caption: [], thead: [], tbody: [], tfoot: [], tr: [],
  th: ['colspan', 'rowspan', 'scope'], td: ['colspan', 'rowspan'],
};
const ANY_ATTR = ['dir', 'lang'];
// removed together with everything inside them
const DROP = ['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'noembed', 'noframes',
  'template', 'svg', 'math', 'form', 'input', 'button', 'select', 'textarea', 'option', 'link', 'meta', 'base', 'title',
  'head', 'audio', 'video', 'source', 'track', 'canvas', 'xmp', 'plaintext', 'listing', 'dialog', 'portal', 'picture', 'map', 'area'];
// h1 belongs to the page title; headings inside an article start at h2
const RENAME = { h1: 'h2', h5: 'h4', h6: 'h4' };

export function safeHref(v) {
  v = String(v || '').trim();
  if (!v) return null;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
  if (/^\/(?!\/)/.test(v) || /^#[\w-]+$/.test(v)) return v; // same-site path or in-page anchor
  return null;
}
export function safeImgSrc(v) {
  v = String(v || '').trim();
  // only images uploaded to the site's own media library
  return /^\/media\/[A-Za-z0-9/_.-]+$/.test(v) && !v.includes('..') ? v : null;
}

function cleanElement(el) {
  let tag = el.tagName.toLowerCase();
  if (DROP.includes(tag)) { el.remove(); return; }
  if (RENAME[tag]) { el.tagName = RENAME[tag]; tag = RENAME[tag]; }
  const allowed = KEEP[tag];
  if (!allowed) { el.removeAndKeepContent(); return; }
  const attrs = [...el.attributes].map(([n]) => n);
  for (const name of attrs) {
    const n = name.toLowerCase();
    if (!allowed.includes(n) && !ANY_ATTR.includes(n)) { el.removeAttribute(name); continue; }
    const v = el.getAttribute(name);
    if (n === 'dir' && !/^(rtl|ltr|auto)$/i.test(v)) el.removeAttribute(name);
    else if (n === 'lang' && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(v)) el.removeAttribute(name);
    else if (['width', 'height', 'colspan', 'rowspan', 'start'].includes(n) && !/^\d{1,4}$/.test(v)) el.removeAttribute(name);
    else if (n === 'scope' && !/^(row|col|rowgroup|colgroup)$/.test(v)) el.removeAttribute(name);
  }
  if (tag === 'a') {
    const href = safeHref(el.getAttribute('href'));
    if (!href) { el.removeAndKeepContent(); return; }
    el.setAttribute('href', href);
    if (/^https?:\/\//i.test(href)) el.setAttribute('rel', 'noopener nofollow');
  }
  if (tag === 'img') {
    const src = safeImgSrc(el.getAttribute('src'));
    if (!src) { el.remove(); return; }
    el.setAttribute('src', src);
    el.setAttribute('loading', 'lazy');
    el.setAttribute('decoding', 'async');
    if (!el.hasAttribute('alt')) el.setAttribute('alt', '');
  }
}

export async function sanitizeHtml(input) {
  const src = String(input || '').slice(0, 400000);
  const rw = new HTMLRewriter()
    .on('*', { element: cleanElement })
    .onDocument({
      comments(c) { c.remove(); },
      doctype() {},
    });
  const out = await rw.transform(new Response('<body>' + src + '</body>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })).text();
  return tidy(out.replace(/^<body>/, '').replace(/<\/body>$/, ''));
}

// small clean-ups: empty paragraphs from pasted text, runs of <br>
function tidy(s) {
  return s
    .replace(/<p>(?:\s|&nbsp;|<br>)*<\/p>/g, '')
    .replace(/(<br>\s*){3,}/g, '<br><br>')
    .trim();
}

/** Plain text of some HTML (for word counts, descriptions and search). */
export function htmlToText(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

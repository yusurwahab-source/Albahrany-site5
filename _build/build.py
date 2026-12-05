#!/usr/bin/env python3
"""Assemble the Albahrany Group website.

Python 3 standard library only - nothing to install.

    python3 _build/build.py          build every page into the site root
    python3 _build/build.py --check  build, then report problems (exit code 1 if any)

Sources:
    _build/layout.html      shared <head>, header, footer and scripts
    _build/partials/*.html  reusable blocks, inserted with <!--include:name-->
    _build/pages/*.html     one file per page: a JSON header, then the <main> content
    _build/i18n/ku.json     Kurdish (Sorani) translations, keyed by the English text.
    _build/services.json    the one list of services (request form, schema, worker)
    _build/blog-ui.json     words used by the blog pages the worker renders

Every page is written three times, one per language, each at its own address:
    Arabic   /page.html        (the original addresses, unchanged)
    English  /en/page.html
    Kurdish  /ku/page.html
Sources stay bilingual (Arabic text + data-en); the build swaps in the English or the
Kurdish text and removes the translation attributes from what it publishes.

Also written: sitemap.xml, _headers (security headers + the CSP hash of the inline
script), assets/services.json and _worker/src/generated/site.js (data and page shells
for the Cloudflare Worker that serves the blog, the request API and the dashboard).
"""
import glob
import hashlib
import base64
import html
import json
import os
import re
import sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "_build")
SITE = "https://albahranygroup.com/"
LASTMOD = "2026-12-05"        # sitemap <lastmod> for pages without their own "lastmod"

ORG_ID = SITE + "#organization"
ORG_NAME = "Albahrany Group"
ORG_TYPE = ["Organization", "LocalBusiness"]

LANGS = ("ar", "en", "ku")
PREFIX = {"ar": "", "en": "en/", "ku": "ku/"}
HTML_LANG = {"ar": ("ar", "rtl"), "en": ("en", "ltr"), "ku": ("ckb", "rtl")}
HREFLANG = {"ar": "ar", "en": "en", "ku": "ku"}
OG_LOCALE = {"ar": "ar_IQ", "en": "en_US", "ku": "ckb_IQ"}
SCHEMA_LANG = {"ar": "ar", "en": "en", "ku": "ckb"}
# addresses the worker answers (not files): the link check accepts them
DYNAMIC = ("blog/", "en/blog/", "ku/blog/", "api/", "media/", "admin/")

# Runs first in <head>: marks JS as available and, for a visitor who chose English or
# Kurdish before, opens that language's address of the same page.
HEAD_SCRIPT = ("(function(d){d.classList.add('js');try{var l=localStorage.getItem('ab-lang');"
               "if((l==='en'||l==='ku')&&d.lang==='ar'&&d.getAttribute('data-alt')!=='0'){"
               "var p=location.pathname;location.replace('/'+l+(p.charAt(0)==='/'?p:'/'+p)+location.search+location.hash);}"
               "}catch(e){}})(document.documentElement);")


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def esc(s):
    return html.escape(s, quote=True)


# --------------------------------------------------------------------------
# Kurdish (Sorani): looked up by the English text, so page sources stay
# bilingual and the translation can be reviewed in one file.
# --------------------------------------------------------------------------
KU_PATH = os.path.join(SRC, "i18n", "ku.json")
KU = json.loads(read(KU_PATH)) if os.path.exists(KU_PATH) else {}
KU_MISSING = set()
KU_USED = set()


def ku(en):
    """Kurdish for an English string; records misses for --check."""
    key = " ".join(en.split())
    if key in KU and KU[key]:
        KU_USED.add(key)
        return KU[key]
    KU_MISSING.add(key)
    return None


def tr(lang, ar, en):
    """The text for one language from an Arabic/English pair (Kurdish looked up by the English)."""
    if lang == "ar":
        return ar
    if lang == "en":
        return en
    return ku(en) or ar


def add_kurdish(page):
    def rep(m):
        attr, val = m.group(1), m.group(2)
        k = ku(html.unescape(val))
        if k is None:
            return m.group(0)
        return '%s="%s" %s="%s"' % (attr, val, attr.replace("data-en", "data-ku"), esc(k))
    return re.sub(r'\b(data-en(?:-label|-alt|-placeholder|-title)?)="([^"]*)"', rep, page)


SERVICES = json.loads(read(os.path.join(SRC, "services.json")))
REQUEST_TYPES = json.loads(read(os.path.join(SRC, "request-types.json")))
BLOG_UI = json.loads(read(os.path.join(SRC, "blog-ui.json")))


# --------------------------------------------------------------------------
# language versions: swap the text of every data-en element and attribute
# --------------------------------------------------------------------------
TAG = re.compile(r'<[a-zA-Z][\w-]*(?:\s+[^\s=>/"]+(?:\s*=\s*"[^"]*")?)*\s*/?>')
ATTR = re.compile(r'\s([^\s=>/"]+)(?:\s*=\s*"([^"]*)")?')
SWAP_ATTRS = {"label": "aria-label", "alt": "alt", "placeholder": "placeholder", "title": "title"}


def localize(page, lang):
    """The published page for one language, without data-en / data-ku attributes."""
    # the language button shows the code of the page's own language
    page = page.replace('id="langCur">AR<', 'id="langCur">%s<' % {"ar": "AR", "en": "EN", "ku": "KU"}[lang])
    # 1. element text
    if lang != "ar":
        key = "data-en" if lang == "en" else "data-ku"

        def text_rep(m):
            tag, attrs, inner = m.group(1), m.group(2), m.group(3)
            a = dict((k, v) for k, v in ATTR.findall(attrs))
            new = a.get(key)
            if new is None:                    # no Kurdish: keep the Arabic (same script)
                return m.group(0)
            return "<%s%s>%s</%s>" % (tag, attrs, new, tag)
        # elements with data-en hold text only (the check enforces it)
        page = re.sub(r'<([a-zA-Z][\w-]*)(\s(?:[^<>]*?\s)?data-en="[^"]*"[^<>]*?)>([^<]*)</\1>', text_rep, page)

    # 2. attributes, then strip the translation attributes
    def tag_rep(m):
        t = m.group(0)
        if "data-en" not in t and "data-ku" not in t:
            return t
        attrs = ATTR.findall(t[t.index(" "):] if " " in t else "")
        values = dict(attrs)
        if lang != "ar":
            for short, real in SWAP_ATTRS.items():
                src = values.get(("data-en-" if lang == "en" else "data-ku-") + short)
                if src is not None:
                    t = re.sub(r'(\s%s=")[^"]*(")' % re.escape(real), lambda mm: mm.group(1) + src + mm.group(2), t, count=1)
        return re.sub(r'\sdata-(?:en|ku)(?:-[a-z]+)?="[^"]*"', "", t)
    page = TAG.sub(tag_rep, page)

    h, d = HTML_LANG[lang]
    page = page.replace('<html lang="ar" dir="rtl"', '<html lang="%s" dir="%s"' % (h, d), 1)
    return page


def rewrite_links(page, lang, outs):
    """Links between pages stay inside the language (Arabic pages keep the original addresses)."""
    if lang == "ar":
        return page
    pre = "/" + PREFIX[lang]

    def rep(m):
        val = m.group(1)
        if val.startswith(("http:", "https:", "mailto:", "tel:", "#", "//", "data:", "{{")):
            return m.group(0)
        path, sep, frag = val.partition("#")
        p = path[1:] if path.startswith("/") else path
        if p in ("", "./", "index.html") and path != "":
            return 'href="%s%s%s"' % (pre, sep, frag)
        if p in outs or p.startswith("blog/") or p == "blog":
            return 'href="%s%s%s%s"' % (pre, p, sep, frag)
        return m.group(0)
    return re.sub(r'href="([^"]*)"', rep, page)


# --------------------------------------------------------------------------
# images: <x-photo name="site-ductwork" alt-ar="..." alt-en="..." sizes="..." [eager] [class="..."]>
# becomes a <picture> using the WebP variants that exist in images/
# --------------------------------------------------------------------------
IMG_SIZES = {}


def image_info(name):
    if name not in IMG_SIZES:
        jpg = os.path.join(ROOT, "images", name + ".jpg")
        if not os.path.exists(jpg):
            raise SystemExit("missing image: images/%s.jpg" % name)
        w = h = None
        with open(jpg, "rb") as f:
            data = f.read()
        i = 2
        while i < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xC0, 0xC1, 0xC2):
                h = int.from_bytes(data[i + 5:i + 7], "big")
                w = int.from_bytes(data[i + 7:i + 9], "big")
                break
            seg = int.from_bytes(data[i + 2:i + 4], "big")
            i += 2 + seg
        variants = []
        for p in glob.glob(os.path.join(ROOT, "images", name + "-*.webp")):
            m = re.search(r"-(\d+)\.webp$", p)
            if m:
                variants.append(int(m.group(1)))
        IMG_SIZES[name] = (w, h, sorted(variants))
    return IMG_SIZES[name]


def photo(match, base):
    attrs = dict(re.findall(r'([\w-]+)="([^"]*)"', match.group(1)))
    flags = match.group(1)
    name = attrs["name"]
    w, h, variants = image_info(name)
    sizes = attrs.get("sizes", "100vw")
    eager = " eager" in flags or flags.strip().startswith("eager")
    srcset = ", ".join("%simages/%s-%d.webp %dw" % (base, name, v, v) for v in variants)
    cls = (' class="%s"' % attrs["class"]) if "class" in attrs else ""
    load = ' fetchpriority="high"' if eager else ' loading="lazy"'
    out = "<picture%s>" % cls
    if variants:
        out += '<source type="image/webp" srcset="%s" sizes="%s">' % (srcset, sizes)
    out += ('<img src="%simages/%s.jpg" width="%d" height="%d" alt="%s" data-en-alt="%s"%s decoding="async">'
            % (base, name, w, h, attrs["alt-ar"], attrs["alt-en"], load))
    return out + "</picture>"


def share_image(path):
    """(width, height, alt by language) of an Open Graph image; the alt is the one the pages already use."""
    name = os.path.splitext(os.path.basename(path))[0]
    w, h, _ = image_info(name)
    alt = {"ar": "", "en": ""}
    for src in page_files() + sorted(glob.glob(os.path.join(SRC, "partials", "*.html"))):
        m = re.search(r'<x-photo\b[^>]*\bname="%s"[^>]*>' % re.escape(name), read(src))
        if m:
            a = dict(re.findall(r'([\w-]+)="([^"]*)"', m.group(0)))
            alt = {"ar": html.unescape(a.get("alt-ar", "")), "en": html.unescape(a.get("alt-en", ""))}
            break
    return w, h, alt


# --------------------------------------------------------------------------
def page_files():
    return sorted(glob.glob(os.path.join(SRC, "pages", "*.html")))


def parse_page(path):
    raw = read(path)
    m = re.match(r"\s*<!--page\s*(\{.*?\})\s*-->\s*", raw, re.S)
    if not m:
        raise SystemExit("%s: missing <!--page {...} --> header" % path)
    meta = json.loads(m.group(1))
    meta["_body"] = raw[m.end():]
    meta["_src"] = os.path.relpath(path, ROOT)
    return meta


def include(text, depth=0):
    def rep(m):
        name = m.group(1)
        if name in GENERATED_PARTIALS:
            return GENERATED_PARTIALS[name]
        part = os.path.join(SRC, "partials", name + ".html")
        return include(read(part), depth + 1)
    if depth > 4:
        raise SystemExit("include nesting too deep")
    return re.sub(r"<!--include:([\w-]+)-->", rep, text)


def crumbs_html(meta, base):
    crumbs = meta.get("crumbs")
    if not crumbs:
        return ""
    items = ['<li><a href="%s" data-en="Home">الرئيسية</a></li>' % (base or "./")]
    for c in crumbs[:-1]:
        items.append('<li><a href="%s%s" data-en="%s">%s</a></li>' % (base, c["href"], esc(c["en"]), esc(c["ar"])))
    last = crumbs[-1]
    items.append('<li><span aria-current="page" data-en="%s">%s</span></li>' % (esc(last["en"]), esc(last["ar"])))
    return ('<nav class="crumbs" aria-label="مسار التنقل" data-en-label="Breadcrumb"><ol>%s</ol></nav>'
            % "".join(items))


def plain(fragment):
    """Visible text of an HTML fragment."""
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", fragment)).split())


FAQ_ITEM = re.compile(r"<details\b[^>]*>\s*<summary\b[^>]*>(.*?)</summary>(.*?)</details>", re.S)


def faq_schema(body, url, lang):
    """FAQPage built from the questions and answers that are visible on the page, so the two cannot drift."""
    m = re.search(r'<section\b[^>]*\bid="faq".*?</section>', body, re.S)
    if not m:
        return None
    items = [{"@type": "Question", "name": plain(q),
              "acceptedAnswer": {"@type": "Answer", "text": plain(a)}}
             for q, a in FAQ_ITEM.findall(m.group(0)) if plain(q) and plain(a)]
    if not items:
        return None
    return {"@type": "FAQPage", "@id": url + "#faq", "inLanguage": SCHEMA_LANG[lang], "mainEntity": items}


def name_org(node):
    """A reference to the organisation by @id alone only resolves on the home page, where it is declared:
    give every other reference its type, name and URL."""
    if isinstance(node, list):
        for n in node:
            name_org(n)
    elif isinstance(node, dict):
        if node.get("@id") == ORG_ID:
            if "name" not in node or node.get("@type") == "HVACBusiness":
                node.update({"@type": ORG_TYPE, "name": ORG_NAME, "url": SITE})
        for v in node.values():
            name_org(v)


def page_url(out, lang):
    return SITE + PREFIX[lang] + ("" if out == "index.html" else out)


def service_offers(lang):
    return [{"@type": "Offer", "itemOffered": {"@type": "Service", "name": tr(lang, s["ar"], s["en"]),
                                                 "url": page_url(s["page"], lang)}}
            for s in SERVICES if s.get("page")]


def jsonld(meta, body, lang):
    graph = []
    url = page_url(meta["out"], lang)
    if meta.get("crumbs"):
        items = [{"@type": "ListItem", "position": 1, "name": tr(lang, "الرئيسية", "Home"), "item": page_url("index.html", lang)}]
        for i, c in enumerate(meta["crumbs"], start=2):
            href = c.get("href") or meta["out"]
            items.append({"@type": "ListItem", "position": i, "name": tr(lang, c["ar"], c["en"]), "item": page_url(href, lang)})
        graph.append({"@type": "BreadcrumbList", "itemListElement": items})
    last = meta["crumbs"][-1] if meta.get("crumbs") else None
    for node in meta.get("schema", []):
        node = json.loads(json.dumps(node).replace("{{url}}", url))
        if node.get("@type") == "Service":
            if "description" not in node or lang != "ar":
                node["description"] = tr(lang, meta["desc"]["ar"], meta["desc"]["en"])
            if lang != "ar" and last:
                node["name"] = tr(lang, last["ar"], last["en"])
        if str(node.get("@type", "")).endswith("Page"):
            node["inLanguage"] = SCHEMA_LANG[lang]
            if lang != "ar" and "name" in node:
                node["name"] = tr(lang, meta["title"]["ar"], meta["title"]["en"])
        if node.get("@id") == ORG_ID:
            node["@type"] = ORG_TYPE
            node["description"] = tr(lang, meta["desc"]["ar"], meta["desc"]["en"])
            node["makesOffer"] = service_offers(lang)
        if node.get("@type") == "WebSite":
            node["url"] = page_url("index.html", lang)
        name_org(node)
        graph.append(node)
    faq = faq_schema(body, url, lang)
    if faq:
        graph.append(faq)
    if not graph:
        return ""
    data = {"@context": "https://schema.org", "@graph": graph}
    return ('<script type="application/ld+json">\n%s\n</script>'
            % json.dumps(data, ensure_ascii=False, indent=2))


def head_tags(lang, url, title, desc, alternates, og_img=None, og_w=None, og_h=None, og_alt="",
              noindex=False, og_type="website", extra=""):
    """<title>, description, robots, canonical, hreflang, Open Graph and Twitter tags (shared with the worker)."""
    head = ["<title>%s</title>" % esc(title), '<meta name="description" content="%s">' % esc(desc)]
    if noindex:
        head.append('<meta name="robots" content="noindex">')
    else:
        head.append('<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">')
        head.append('<link rel="canonical" href="%s">' % url)
        for l in LANGS:
            if alternates.get(l):
                head.append('<link rel="alternate" hreflang="%s" href="%s">' % (HREFLANG[l], alternates[l]))
        if alternates.get("ar"):
            head.append('<link rel="alternate" hreflang="x-default" href="%s">' % alternates["ar"])
        head.append('<meta property="og:site_name" content="%s">' % esc(tr(lang, "مجموعة البحراني", "Albahrany Group")))
        head.append('<meta property="og:type" content="%s">' % og_type)
        head.append('<meta property="og:url" content="%s">' % url)
        head.append('<meta property="og:locale" content="%s">' % OG_LOCALE[lang])
        for l in LANGS:
            if l != lang and alternates.get(l):
                head.append('<meta property="og:locale:alternate" content="%s">' % OG_LOCALE[l])
        head.append('<meta property="og:title" content="%s">' % esc(title))
        head.append('<meta property="og:description" content="%s">' % esc(desc))
        if og_img:
            head.append('<meta property="og:image" content="%s">' % og_img)
            if og_w:
                head.append('<meta property="og:image:width" content="%d">' % og_w)
                head.append('<meta property="og:image:height" content="%d">' % og_h)
            if og_alt:
                head.append('<meta property="og:image:alt" content="%s">' % esc(og_alt))
        head.append('<meta name="twitter:card" content="summary_large_image">')
        head.append('<meta name="twitter:title" content="%s">' % esc(title))
        head.append('<meta name="twitter:description" content="%s">' % esc(desc))
        if og_img:
            head.append('<meta name="twitter:image" content="%s">' % og_img)
            if og_alt:
                head.append('<meta name="twitter:image:alt" content="%s">' % esc(og_alt))
    if extra:
        head.append(extra)
    return "\n".join(head)


def font_preload(lang):
    """Preload the fonts the first screen is set in: Arabic script for ar and ku, Latin for en."""
    fonts = ["plex-sans-var"] if lang == "en" else ["plex-sans-arabic-400", "plex-sans-arabic-600"]
    return "\n".join('<link rel="preload" href="/assets/fonts/%s.woff2" as="font" type="font/woff2" crossorigin>' % f
                     for f in fonts)


def chrome(layout, lang, nav=None, navgroup=None, body_class=None, service=None, outs=()):
    """The shared layout for one language, with <!--head-->, <!--main--> and {{alt_*}} still open
    (and <!--body-class--> / <!--body-service--> too, unless given)."""
    page = include(layout.replace("<!--request-template-->", "<!--include:request-template-->"))
    variables = {"base": "/", "home": "/", "v": VERSION, "head_script": HEAD_SCRIPT, "font_preload": font_preload(lang)}
    page = re.sub(r"\{\{(\w+)\}\}", lambda m: variables.get(m.group(1), m.group(0)), page)
    if nav:
        page = page.replace('data-nav="%s"' % nav, 'data-nav="%s" aria-current="page"' % nav)
    if navgroup:
        page = page.replace('data-navgroup="%s"' % navgroup, 'data-navgroup="%s" data-current="true"' % navgroup)
    if body_class is not None:
        page = page.replace("<!--body-class-->", esc(body_class))
    if service is not None:
        page = page.replace("<!--body-service-->", esc(service))
    return page


def build_page(meta, layout, lang, outs):
    """(published page, bilingual source page used by the check)."""
    out = meta["out"]
    is404 = out == "404.html"
    url = page_url(out, lang)
    service = next((s["key"] for s in SERVICES if s.get("page") == out), "")

    body = meta["_body"]
    if service and "<!--include:cta-->" in body:
        # the worker fills this with published articles about the service (hidden while there are none)
        body = body.replace("<!--include:cta-->", '<section class="sec sec-tight related-posts" data-related-posts="%s" hidden></section>\n<!--include:cta-->' % service, 1)
    body = include(body)
    body = body.replace("<!--crumbs-->", crumbs_html(meta, "/"))
    page = layout.replace("<!--main-->", body)
    # the request form template is on every page except the contact page, which shows the form itself
    page = page.replace("<!--request-template-->", "" if meta.get("inline_form") else "<!--include:request-template-->")
    page = include(page)

    variables = {"base": "/", "home": "/", "v": VERSION, "url": url, "head_script": HEAD_SCRIPT,
                 "font_preload": font_preload(lang)}
    for k, v in meta.get("vars", {}).items():
        variables[k] = esc(v)
    page = re.sub(r"\{\{(\w+)\}\}", lambda m: variables.get(m.group(1), m.group(0)), page)
    page = re.sub(r"<x-photo\b([^>]*)>(?:</x-photo>)?", lambda m: photo(m, "/"), page)

    nav = meta.get("nav")
    if nav:
        page = page.replace('data-nav="%s"' % nav, 'data-nav="%s" aria-current="page"' % nav)
    if meta.get("navgroup"):
        page = page.replace('data-navgroup="%s"' % meta["navgroup"],
                            'data-navgroup="%s" data-current="true"' % meta["navgroup"])
    scripts = "".join('<script src="/assets/%s?v=%s" defer></script>\n' % (s, VERSION)
                      for s in meta.get("scripts", []))
    page = page.replace("<!--scripts-->", scripts)
    page = page.replace("<!--body-class-->", esc(meta.get("body_class", "")))
    page = page.replace("<!--body-service-->", esc(service))
    page = add_kurdish(page)
    source = page

    page = localize(page, lang)
    page = rewrite_links(page, lang, outs)

    # head
    t = tr(lang, meta["title"]["ar"], meta["title"]["en"])
    d = tr(lang, meta["desc"]["ar"], meta["desc"]["en"])
    alternates = {} if is404 else {l: page_url(out, l) for l in LANGS}
    og_path = meta.get("og_image", "images/band-chiller-room.jpg")
    og_w, og_h, og_alt = share_image(og_path)
    main = page[page.find("<main"):page.find("</main>")]
    extra = meta.get("head_extra", "")
    ld = jsonld(meta, main, lang)
    head = head_tags(lang, url, t, d, alternates, SITE + og_path, og_w, og_h,
                     tr(lang, og_alt["ar"], og_alt["en"]) if og_alt["ar"] else "",
                     noindex=meta.get("noindex"), extra="\n".join(x for x in (extra, ld) if x))
    page = page.replace("<!--head-->", head)

    # language menu: each language's address of this page
    for l in LANGS:
        target = "" if out in ("index.html", "404.html") else out
        page = page.replace("{{alt_%s}}" % l, "/" + PREFIX[l] + target)
    if is404:
        page = page.replace("<html ", '<html data-alt="0" ', 1)

    # keep "FM-200" on one line (a plain hyphen may break inside right-to-left text)
    head_part, sep, body_part = page.partition("<body")
    page = head_part + sep + body_part.replace("FM-200", "FM‑200")
    page = re.sub(r"\n{3,}", "\n\n", page)
    return page, source


# --------------------------------------------------------------------------
# generated partials: the services and request types come from one list each
# --------------------------------------------------------------------------
def services_partial():
    rows = []
    for s in SERVICES:
        rows.append('<li><label class="chk"><input type="checkbox" name="services" value="%s">'
                    '<span data-en="%s">%s</span></label></li>' % (s["key"], esc(s["en"]), esc(s["ar"])))
    return "\n".join(rows)


def types_partial():
    rows = ['<option value="" data-en="Choose…">اختر…</option>']
    for t in REQUEST_TYPES:
        rows.append('<option value="%s" data-en="%s">%s</option>' % (t["key"], esc(t["en"]), esc(t["ar"])))
    return "\n".join(rows)


GENERATED_PARTIALS = {}


def write_sitemap(metas):
    rows = []
    for m in sorted(metas, key=lambda m: -m.get("priority", 0.5)):
        if m.get("noindex"):
            continue
        for lang in LANGS:
            alts = "".join('\n    <xhtml:link rel="alternate" hreflang="%s" href="%s"/>' % (HREFLANG[l], page_url(m["out"], l))
                           for l in LANGS)
            alts += '\n    <xhtml:link rel="alternate" hreflang="x-default" href="%s"/>' % page_url(m["out"], "ar")
            rows.append("  <url>\n    <loc>%s</loc>\n    <lastmod>%s</lastmod>%s\n  </url>"
                        % (page_url(m["out"], lang), m.get("lastmod", LASTMOD), alts))
    xml = ('<?xml version="1.0" encoding="UTF-8"?>\n'
           '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
           + "\n".join(rows) + "\n</urlset>\n")
    write(os.path.join(ROOT, "sitemap.xml"), xml)
    return [{"loc": {l: page_url(m["out"], l) for l in LANGS}, "lastmod": m.get("lastmod", LASTMOD)}
            for m in sorted(metas, key=lambda m: -m.get("priority", 0.5)) if not m.get("noindex")]


def csp_hash(script):
    return "'sha256-%s'" % base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode()


CSP = ("default-src 'self'; script-src 'self' %s https://challenges.cloudflare.com; "
       "style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; "
       "connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; "
       "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests")


def write_headers():
    """_headers: read by Cloudflare for the static files (GitHub Pages ignores it)."""
    csp = CSP % csp_hash(HEAD_SCRIPT)
    text = """# Generated by _build/build.py — do not edit. Cloudflare reads this file for static pages.
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Strict-Transport-Security: max-age=31536000
  Content-Security-Policy: %s

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/images/*
  Cache-Control: public, max-age=604800
""" % csp
    write(os.path.join(ROOT, "_headers"), text)
    return csp


def write_worker_data(layout, outs, static_urls, csp):
    """Data and page shells for the worker (blog, sitemap, request API)."""
    shells = {}
    for lang in LANGS:
        page = chrome(layout, lang, nav="blog", outs=outs)
        page = add_kurdish(page)
        page = localize(page, lang)
        page = rewrite_links(page, lang, outs)
        head_part, sep, body_part = page.partition("<body")
        page = head_part + sep + body_part.replace("FM-200", "FM‑200")
        shells[lang] = re.sub(r"\n{3,}", "\n\n", page)
    cta = {}
    cta_vars = {"cta_id": "cta", "base": "/", "cta_h_ar": esc(BLOG_UI["cta_h"]["ar"]), "cta_h_en": esc(BLOG_UI["cta_h"]["en"]),
                "cta_p_ar": esc(BLOG_UI["cta_p"]["ar"]), "cta_p_en": esc(BLOG_UI["cta_p"]["en"])}
    for lang in LANGS:
        block = re.sub(r"\{\{(\w+)\}\}", lambda m: cta_vars.get(m.group(1), m.group(0)), include("<!--include:cta-->"))
        block = rewrite_links(localize(add_kurdish(block), lang), lang, outs)
        cta[lang] = block.strip()
    ui = {}
    for k, v in BLOG_UI.items():
        ui[k] = {l: tr(l, v["ar"], v["en"]) for l in LANGS}
    services = [{"key": s["key"], "page": s.get("page"), "category": s.get("category"),
                 "name": {l: tr(l, s["ar"], s["en"]) for l in LANGS}} for s in SERVICES]
    types = [{"key": t["key"], "name": {l: tr(l, t["ar"], t["en"]) for l in LANGS}} for t in REQUEST_TYPES]
    data = {
        "SITE": SITE, "VERSION": VERSION, "LANGS": list(LANGS), "PREFIX": PREFIX, "HTML_LANG": HTML_LANG,
        "HREFLANG": HREFLANG, "OG_LOCALE": OG_LOCALE, "SCHEMA_LANG": SCHEMA_LANG, "ORG_ID": ORG_ID,
        "SERVICES": services, "REQUEST_TYPES": types, "STATIC_URLS": static_urls, "SHELLS": shells,
        "UI": ui, "CTA": cta, "CSP": csp,
    }
    js = "// Generated by _build/build.py — do not edit.\n" + "".join(
        "export const %s = %s;\n" % (k, json.dumps(v, ensure_ascii=False)) for k, v in data.items())
    write(os.path.join(ROOT, "_worker", "src", "generated", "site.js"), js)
    write(os.path.join(ROOT, "assets", "services.json"),
          json.dumps({"services": services, "types": types}, ensure_ascii=False, indent=1) + "\n")


def asset_version():
    h = hashlib.sha256()
    for p in sorted(glob.glob(os.path.join(ROOT, "assets", "*.css")) + glob.glob(os.path.join(ROOT, "assets", "*.js"))):
        h.update(read(p).encode("utf-8"))
    return h.hexdigest()[:10]


VERSION = asset_version()   # changes whenever a stylesheet or script changes, so browsers reload them


# --------------------------------------------------------------------------
# checks: translations, links, anchors, images, ids
# --------------------------------------------------------------------------
ARABIC = re.compile(r"[؀-ۿ]")
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}


class Checker(HTMLParser):
    def __init__(self, name, text_checks=True):
        super().__init__(convert_charrefs=True)
        self.name = name
        self.text_checks = text_checks
        self.stack = []          # (tag, attrs)
        self.problems = []
        self.ids = []
        self.links = []
        self.in_head = False
        self.in_template = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "template":
            self.in_template += 1
        if "id" in a and not self.in_template:
            self.ids.append(a["id"])
        if tag == "head":
            self.in_head = True
        if tag in ("a", "link") and a.get("href") and a.get("rel") not in ("alternate", "canonical"):
            self.links.append(a["href"])
        if tag in ("img", "source", "script") and (a.get("src") or a.get("srcset")):
            for part in (a.get("src") or a.get("srcset")).split(","):
                self.links.append(part.strip().split(" ")[0])
        if self.text_checks:
            if tag == "img" and "alt" not in a:
                self.problems.append("img without alt: %s" % a.get("src"))
            if tag == "img" and a.get("alt") and "data-en-alt" not in a and ARABIC.search(a["alt"]):
                self.problems.append("img alt has no English: %s" % a.get("src"))
            for k in ("aria-label", "placeholder", "title"):
                if a.get(k) and ARABIC.search(a[k]) and ("data-en-" + k.replace("aria-", "")) not in a:
                    self.problems.append("<%s %s> has no English version" % (tag, k))
            if self.stack and "data-en" in self.stack[-1][1]:
                self.problems.append("data-en element contains markup <%s>: %s"
                                     % (tag, self.stack[-1][1].get("data-en")[:50]))
        if tag not in VOID:
            self.stack.append((tag, a))

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID and self.stack:
            self.stack.pop()

    def handle_endtag(self, tag):
        if tag == "head":
            self.in_head = False
        if tag == "template":
            self.in_template -= 1
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if not self.text_checks or self.in_head or not data.strip() or not ARABIC.search(data):
            return
        for tag, a in reversed(self.stack):
            if tag in ("script", "style"):
                return
            # text in an element with its own lang="" is fixed on purpose (e.g. the language menu)
            if "data-en" in a or "lang" in a or a.get("data-lang") == "ar":
                return
        self.problems.append("Arabic text without English: %r" % data.strip()[:60])


def check(outputs, text_checks):
    """outputs: {path relative to the site root: html}"""
    problems = []
    ids = {}
    parsed = {}
    for name, text in outputs.items():
        c = Checker(name, text_checks.get(name, False))
        c.feed(text)
        dup = {i for i in c.ids if c.ids.count(i) > 1}
        if dup:
            problems.append("%s: duplicate ids %s" % (name, sorted(dup)))
        ids[name] = set(c.ids)
        problems += ["%s: %s" % (name, p) for p in c.problems]
        # published pages only: the bilingual "(source)" copies keep {{alt_*}} on purpose
        left = sorted(set(re.findall(r"\{\{\w+\}\}", text)))
        if left and not name.startswith("(source)"):
            problems.append("%s: unfilled placeholders %s" % (name, left))
        parsed[name] = c.links
    for name, links in parsed.items():
        folder = os.path.dirname(name)
        for href in links:
            if href.startswith(("http://", "https://", "mailto:", "tel:", "data:", "//")):
                continue
            path, _, frag = href.partition("#")
            path = path.split("?")[0]
            if path.startswith("/"):
                path = path[1:]
            elif path not in ("", "./"):
                path = os.path.normpath(os.path.join(folder, path))
            if path in ("", "./"):
                path = name if href.startswith("#") else os.path.join(folder, "index.html") if folder else "index.html"
            elif path.endswith("/") and os.path.exists(os.path.join(ROOT, path, "index.html")):
                path = path + "index.html"
            if path.startswith(DYNAMIC) or path in ("blog", "en/blog", "ku/blog"):
                continue
            if not os.path.exists(os.path.join(ROOT, path)):
                problems.append("%s: broken link %s" % (name, href))
            elif frag and path.endswith(".html") and path in ids and frag not in ids[path]:
                problems.append("%s: missing anchor %s" % (name, href))
    return problems


def main():
    GENERATED_PARTIALS["request-services"] = services_partial()
    GENERATED_PARTIALS["request-types"] = types_partial()
    layout = read(os.path.join(SRC, "layout.html"))
    metas = [parse_page(p) for p in page_files()]
    outs = {m["out"] for m in metas if m["out"] != "404.html"}
    outputs, sources = {}, {}
    for meta in metas:
        for lang in LANGS:
            if meta["out"] == "404.html" and lang != "ar":
                continue
            text, source = build_page(meta, layout, lang, outs)
            path = PREFIX[lang] + meta["out"]
            write(os.path.join(ROOT, path), text)
            outputs[path] = text
            if lang == "ar":
                sources[meta["out"]] = source
    static_urls = write_sitemap(metas)
    csp = write_headers()
    write_worker_data(layout, outs, static_urls, csp)
    print("built %d pages (%d per language) + sitemap, _headers, worker data"
          % (len(outputs), len(metas)))
    if "--check" in sys.argv:
        # translations are checked on the bilingual sources; links on every published page
        all_pages = dict(outputs)
        text_checks = {}
        for name, src in sources.items():
            all_pages["(source) " + name] = src
            text_checks["(source) " + name] = True
        problems = [p for p in check(all_pages, text_checks) if not (p.startswith("(source)") and "broken link" in p)]
        for p in problems:
            print("  ! " + p)
        for k in sorted(KU_MISSING):
            problems.append("no Kurdish for: %r" % k[:70])
            print("  ! no Kurdish for: %r" % k[:90])
        unused = sorted(set(KU) - KU_USED)
        if unused:
            print("  (note) %d unused Kurdish entries, e.g. %r" % (len(unused), unused[0][:60]))
        # nothing bilingual may reach a published page
        for name, text in outputs.items():
            if re.search(r'\sdata-(?:en|ku)(?:-[a-z]+)?="', text):
                problems.append("%s: translation attributes left in the published page" % name)
                print("  ! %s: translation attributes left in the published page" % name)
        print("check: %s" % ("no problems found" if not problems else "%d problem(s)" % len(problems)))
        sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()

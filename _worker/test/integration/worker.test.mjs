// Integration tests against the real worker running locally (wrangler dev, local D1 and R2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, otherKey, requestForm, PDF, PNG, ADMIN, AUD } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w && w.stop());

let ipN = 0;
const ip = () => '203.0.113.' + (++ipN);
const post = (fd, headers = {}) => fetch(w.base + '/api/requests', { method: 'POST', body: fd, headers: { 'CF-Connecting-IP': ip(), ...headers } });
const admin = (path, opt = {}, tok = token()) => fetch(w.base + '/api/admin/' + path, { ...opt, headers: { 'Cf-Access-Jwt-Assertion': tok, 'X-AB-Admin': '1', ...(opt.headers || {}) } });
const adminJson = async (path, method, body) => {
  const r = await admin(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  return { status: r.status, body: await r.json() };
};
const year = new Date(Date.now() + 3 * 3600e3).getUTCFullYear();

// ------------------------------------------------------------- request form
let firstRef, firstId;
test('a valid request with a PDF is stored and gets a reference', async () => {
  const r = await post(requestForm({ idem: 'idem-fixed-0001' }, [{ name: 'drawings.pdf', bytes: PDF, type: 'application/pdf' }]));
  assert.equal(r.status, 201);
  const d = await r.json();
  assert.equal(d.ok, true);
  assert.match(d.ref, new RegExp('^AB-' + year + '-\\d{4}$'));
  firstRef = d.ref;
});

test('the same send again (idempotency key) returns the same reference, not a second request', async () => {
  const r = await post(requestForm({ idem: 'idem-fixed-0001' }, [{ name: 'drawings.pdf', bytes: PDF }]));
  assert.equal(r.status, 201);
  assert.equal((await r.json()).ref, firstRef);
  const list = await adminJson('requests?status=all', 'GET');
  assert.equal(list.body.items.filter((i) => i.ref === firstRef).length, 1);
});

test('reference numbers increase', async () => {
  const d = await (await post(requestForm())).json();
  const n = (ref) => +ref.split('-')[2];
  assert.equal(n(d.ref), n(firstRef) + 1);
});

test('missing and wrong fields are reported per field (422) and nothing is stored', async () => {
  const fd = requestForm({ type: 'nonsense', name: 'x', phone: 'abc', email: 'not-an-email', details: 'short', services: ['bogus'] });
  const r = await post(fd);
  assert.equal(r.status, 422);
  const d = await r.json();
  assert.deepEqual(Object.keys(d.fields).sort(), ['details', 'email', 'name', 'phone', 'services', 'type']);
});

test('a file whose content does not match its name is refused', async () => {
  const r = await post(requestForm({ lang: 'ar' }, [{ name: 'evil.pdf', bytes: Buffer.from('<script>alert(1)</script>') }]));
  assert.equal(r.status, 422);
  const d = await r.json();
  assert.ok(d.fields.files.includes('evil.pdf'));
  assert.ok(/[؀-ۿ]/.test(d.fields.files), 'message in the visitor language');
});

test('file types outside the list are refused', async () => {
  const r = await post(requestForm({}, [{ name: 'run.exe', bytes: Buffer.from('MZ....') }]));
  assert.equal(r.status, 422);
});

test('more than five files are refused', async () => {
  const files = Array.from({ length: 6 }, (_, i) => ({ name: 'p' + i + '.pdf', bytes: PDF }));
  assert.equal((await post(requestForm({}, files))).status, 422);
});

test('a post from another site is refused', async () => {
  const r = await post(requestForm(), { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('the honeypot field stops bots', async () => {
  assert.equal((await post(requestForm({ website: 'http://spam' }))).status, 400);
});

test('only POST is accepted', async () => {
  assert.equal((await fetch(w.base + '/api/requests')).status, 405);
});

test('too many requests from one address are limited (429)', async () => {
  const same = '198.51.100.77';
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await post(requestForm(), { 'CF-Connecting-IP': same })).status);
  assert.deepEqual(codes.slice(0, 6), [201, 201, 201, 201, 201, 201]);
  assert.equal(codes[6], 429);
});

// ------------------------------------------------------------- Access
test('the dashboard refuses requests without a valid Access token', async () => {
  const cases = {
    none: '', garbage: 'abc.def.ghi',
    wrongAudience: token({ aud: 'someone-else' }), wrongIssuer: token({ iss: 'https://evil.cloudflareaccess.com' }),
    expired: token({ exp: Math.floor(Date.now() / 1000) - 3600 }), notAdmin: token({ email: 'intruder@example.com' }),
    wrongKey: token({ key: otherKey }), unknownKid: token({ kid: 'nope' }),
  };
  for (const [name, tok] of Object.entries(cases)) {
    const r = await fetch(w.base + '/api/admin/me', { headers: tok ? { 'Cf-Access-Jwt-Assertion': tok } : {} });
    assert.equal(r.status, 401, name);
    const page = await fetch(w.base + '/admin/', { headers: tok ? { 'Cf-Access-Jwt-Assertion': tok } : {} });
    assert.equal(page.status, 401, 'page ' + name);
  }
  // alg=none style token
  const [h, b] = token().split('.');
  const none = Buffer.from(JSON.stringify({ alg: 'none', kid: 'test-kid-1' })).toString('base64url') + '.' + b + '.';
  assert.equal((await fetch(w.base + '/api/admin/me', { headers: { 'Cf-Access-Jwt-Assertion': none } })).status, 401);
});

test('a valid administrator gets in (header or cookie), case-insensitive e-mail', async () => {
  const r = await fetch(w.base + '/api/admin/me', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN.toUpperCase() }) } });
  assert.equal(r.status, 200);
  const c = await fetch(w.base + '/api/admin/me', { headers: { Cookie: 'CF_Authorization=' + token() } });
  assert.equal(c.status, 200);
  const page = await fetch(w.base + '/admin/', { headers: { 'Cf-Access-Jwt-Assertion': token() } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('cache-control'), /no-store/);
  assert.match(await page.text(), /لوحة/);
});

test('changes without the dashboard header or from another origin are refused (CSRF)', async () => {
  const r1 = await fetch(w.base + '/api/admin/categories', { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': token(), 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r1.status, 403);
  const r2 = await admin('categories', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r2.status, 403);
});

// ------------------------------------------------------------- request management
test('requests: list, search, open (marks read), status, notes, attachments', async () => {
  const list = await adminJson('requests?q=' + encodeURIComponent(firstRef), 'GET');
  assert.equal(list.status, 200);
  const item = list.body.items.find((i) => i.ref === firstRef);
  assert.ok(item && item.unread);
  firstId = item.id;
  const unreadOnly = await adminJson('requests?unread=1', 'GET');
  assert.ok(unreadOnly.body.items.some((i) => i.id === firstId));

  const one = await adminJson('requests/' + firstId, 'GET');
  assert.equal(one.body.request.ref, firstRef);
  assert.deepEqual(one.body.request.services, ['elevators', 'hvac']);
  assert.equal(one.body.request.page, '/en/elevators-escalators.html');
  assert.equal(one.body.files.length, 1);
  assert.equal(one.body.request.idem, undefined);
  const again = await adminJson('requests?q=' + firstRef, 'GET');
  assert.equal(again.body.items[0].unread, false);

  assert.equal((await adminJson('requests/' + firstId, 'PATCH', { status: 'bogus' })).status, 400);
  assert.equal((await adminJson('requests/' + firstId, 'PATCH', { status: 'review' })).status, 200);
  assert.equal((await adminJson('requests/' + firstId + '/notes', 'POST', { body: 'Called the client.' })).status, 200);
  const after = await adminJson('requests/' + firstId, 'GET');
  assert.equal(after.body.request.status, 'review');
  assert.equal(after.body.notes[0].body, 'Called the client.');
  assert.equal(after.body.notes[0].author, ADMIN);
  assert.ok(after.body.history.some((h) => h.action === 'status'));

  const filtered = await adminJson('requests?status=review&service=elevators&type=study', 'GET');
  assert.ok(filtered.body.items.some((i) => i.id === firstId));
  const none = await adminJson('requests?status=done', 'GET');
  assert.ok(!none.body.items.some((i) => i.id === firstId));

  const f = await admin('files/' + one.body.files[0].id);
  assert.equal(f.status, 200);
  assert.match(f.headers.get('content-disposition'), /^attachment;/);
  assert.equal(f.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(f.headers.get('content-type'), 'application/octet-stream');
  assert.deepEqual(Buffer.from(await f.arrayBuffer()), PDF);

  const sum = await adminJson('summary', 'GET');
  assert.ok(sum.body.total >= 2);
});

test('attachments have no public address', async () => {
  for (const p of ['/media/requests/x.pdf', '/files/1', '/api/admin/files/1']) {
    const r = await fetch(w.base + p);
    assert.ok([401, 404].includes(r.status), p + ' ' + r.status);
  }
});

// ------------------------------------------------------------- blog
let postId, catId;
const EVIL = '<h1>Heading</h1><p onclick="alert(1)" style="color:red" class="x">Hello <a href="javascript:alert(1)">bad</a> <a href="https://example.com">good</a></p>' +
  '<script>alert(1)</script><img src="https://evil.example/x.png" onerror="alert(1)"><img src="/media/2026-12/abc.png" onerror="x()">' +
  '<iframe src="https://evil.example"></iframe><table><tr><th>A</th><td>B</td></tr></table><!-- c --><svg><script>alert(1)</script></svg><style>p{}</style>' +
  '<p><span style="font-family:Arial">from ChatGPT</span></p><form><input></form><noscript><p>x</p></noscript>';

test('articles: save cleans the HTML on the server', async () => {
  const cats = await adminJson('categories', 'GET');
  catId = cats.body.items.find((c) => c.slug === 'elevators').id;
  const r = await adminJson('posts', 'POST', { category_id: catId, services: ['elevators', 'bogus'], review_notes: 'check facts',
    translations: { ar: { title: 'مقال تجريبي', slug: 'test-article', excerpt: 'مقتطف', seo_description: 'وصف', body_html: EVIL },
      en: { title: 'Test article', slug: 'test-article', body_html: '<p>English body</p>' } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  postId = r.body.post.id;
  const html = r.body.post.translations.ar.body_html;
  for (const bad of ['<script', 'onclick', 'onerror', 'javascript:', 'style=', 'class=', '<iframe', 'evil.example', '<svg', '<style', '<!--', '<form', '<input', '<noscript', '<h1']) {
    assert.ok(!html.includes(bad), 'removed ' + bad + ' → ' + html);
  }
  assert.ok(html.includes('<h2>Heading</h2>'));
  assert.ok(html.includes('<a href="https://example.com" rel="noopener nofollow">good</a>'));
  assert.ok(html.includes('src="/media/2026-12/abc.png"'));
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('from ChatGPT'));
  assert.deepEqual(r.body.post.services, ['elevators']);
});

test('drafts are not public; the preview is only for administrators', async () => {
  assert.equal((await fetch(w.base + '/blog/test-article/')).status, 404);
  assert.equal((await fetch(w.base + '/admin/preview/' + postId + '/ar')).status, 401);
  const pv = await fetch(w.base + '/admin/preview/' + postId + '/ar', { headers: { 'Cf-Access-Jwt-Assertion': token() } });
  assert.equal(pv.status, 200);
  const html = await pv.text();
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /class="preview-banner"/);
});

test('publishing makes the article public with canonical, hreflang and structured data', async () => {
  assert.equal((await adminJson('posts/' + postId + '/ar/publish', 'POST', {})).status, 200);
  const r = await fetch(w.base + '/blog/test-article/');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /<link rel="canonical" href="https:\/\/albahranygroup\.com\/blog\/test-article\/">/);
  assert.match(html, /hreflang="ar"/);
  assert.ok(!/<link rel="alternate" hreflang="en"/.test(html), 'English is still a draft');
  assert.match(html, /"@type":"BlogPosting"/);
  assert.match(html, /<html lang="ar" dir="rtl" data-alt="0">/);
  assert.ok(!html.includes('check facts'), 'review notes never published');
  assert.ok(!html.includes('{{alt_'));
  assert.ok(!html.includes('<!--head-->') && !html.includes('<!--main-->'));
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);

  // Google must never be told that an empty or draft-only archive is an alternate.
  for (const suffix of ['', 'category/elevators/']) {
    const archive = await (await fetch(w.base + '/blog/' + suffix)).text();
    assert.match(archive, /hreflang="ar"/);
    assert.doesNotMatch(archive, /<link rel="alternate" hreflang="(?:en|ku)"/);
    assert.match(archive, /<html lang="ar" dir="rtl" data-alt="0">/);
    const empty = await (await fetch(w.base + '/en/blog/' + suffix)).text();
    assert.match(empty, /<meta name="robots" content="noindex">/);
  }

  await adminJson('posts/' + postId + '/en/publish', 'POST', {});
  const en = await (await fetch(w.base + '/en/blog/test-article/')).text();
  assert.match(en, /<html lang="en" dir="ltr" data-alt="0">/);
  assert.match(en, /hreflang="ar" href="https:\/\/albahranygroup\.com\/blog\/test-article\/"/);
  assert.match(en, /hreflang="x-default"/);
  assert.equal((await fetch(w.base + '/ku/blog/test-article/')).status, 404);
});

test('lists, categories, sitemap and related articles include it', async () => {
  const list = await (await fetch(w.base + '/blog/')).text();
  assert.ok(list.includes('/blog/test-article/'));
  assert.ok(!list.includes('name="robots" content="noindex"'));
  const cat = await fetch(w.base + '/blog/category/elevators/');
  assert.equal(cat.status, 200);
  const catHtml = await cat.text();
  assert.match(catHtml, /rel="canonical" href="https:\/\/albahranygroup\.com\/blog\/category\/elevators\/"/);
  assert.match(catHtml, /hreflang="en" href="https:\/\/albahranygroup\.com\/en\/blog\/category\/elevators\/"/);
  assert.doesNotMatch(catHtml, /<link rel="alternate" hreflang="ku"/);
  assert.doesNotMatch(catHtml, /href="\/ku\/blog\/category\/elevators\/"/);
  assert.equal((await fetch(w.base + '/blog/category/nope/')).status, 404);
  const ku = await (await fetch(w.base + '/ku/blog/')).text();
  assert.ok(ku.includes('name="robots" content="noindex"'), 'an empty language list is not indexed');
  const sm = await (await fetch(w.base + '/sitemap.xml')).text();
  assert.ok(sm.includes('<loc>https://albahranygroup.com/blog/test-article/</loc>'));
  assert.ok(sm.includes('<loc>https://albahranygroup.com/en/blog/test-article/</loc>'));
  assert.ok(sm.includes('<loc>https://albahranygroup.com/elevators-escalators.html</loc>'));
  assert.ok(sm.includes('<loc>https://albahranygroup.com/blog/category/elevators/</loc>'));
  assert.ok(sm.includes('<loc>https://albahranygroup.com/en/blog/category/elevators/</loc>'));
  assert.ok(!sm.includes('https://albahranygroup.com/ku/blog/'), 'no empty archives or alternates in the sitemap');
  assert.ok(!sm.includes('https://albahranygroup.com/blog/category/fire-protection/'), 'unused category excluded');
  const svc = await (await fetch(w.base + '/elevators-escalators.html')).text();
  assert.ok(svc.includes('href="/blog/test-article/"'), 'related article on the service page');
  const other = await (await fetch(w.base + '/fire-protection.html')).text();
  assert.ok(/data-related-posts="fire"[^>]*hidden/.test(other));
});

test('scheduling and unpublishing', async () => {
  const future = new Date(Date.now() + 86400e3).toISOString();
  await adminJson('posts/' + postId + '/en/publish', 'POST', { at: future });
  assert.equal((await fetch(w.base + '/en/blog/test-article/')).status, 404);
  const arCategory = await (await fetch(w.base + '/blog/category/elevators/')).text();
  assert.doesNotMatch(arCategory, /<link rel="alternate" hreflang="en"/);
  const p = await adminJson('posts/' + postId, 'GET');
  assert.equal(p.body.post.translations.en.published_at, future);
  await adminJson('posts/' + postId + '/ar/unpublish', 'POST', {});
  assert.equal((await fetch(w.base + '/blog/test-article/')).status, 404);
  const sm = await (await fetch(w.base + '/sitemap.xml')).text();
  assert.ok(!sm.includes('/blog/category/elevators/'));
});

test('slugs are unique per language and deletion needs confirmation', async () => {
  const dup = await adminJson('posts', 'POST', { translations: { ar: { title: 'آخر', slug: 'test-article', body_html: '<p>x</p>' } } });
  assert.equal(dup.status, 409);
  assert.equal((await adminJson('posts/' + postId, 'DELETE')).status, 400);
  assert.equal((await adminJson('posts/' + postId + '?confirm=999', 'DELETE')).status, 400);
  assert.equal((await adminJson('posts/' + postId + '?confirm=' + postId, 'DELETE')).status, 200);
  assert.equal((await adminJson('posts/' + postId, 'GET')).status, 404);
});

test('images: upload checks the content, and is served from /media/', async () => {
  const fd = new FormData();
  fd.append('file', new Blob([PNG], { type: 'image/png' }), 'site.png');
  fd.append('alt_ar', 'صورة');
  const r = await admin('media', { method: 'POST', body: fd });
  assert.equal(r.status, 201);
  const d = await r.json();
  assert.equal(d.width, 1);
  const img = await fetch(w.base + d.url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /immutable/);
  const bad = new FormData();
  bad.append('file', new Blob([PDF]), 'doc.pdf');
  assert.equal((await admin('media', { method: 'POST', body: bad })).status, 422);
  const fake = new FormData();
  fake.append('file', new Blob(['<svg onload=alert(1)>']), 'x.png');
  assert.equal((await admin('media', { method: 'POST', body: fake })).status, 422);
});

test('old addresses keep working', async () => {
  const r = await fetch(w.base + '/central-cooling', { redirect: 'manual' });
  assert.equal(r.status, 301);
  assert.match(r.headers.get('location'), /\/central-cooling\.html$/);
  assert.equal((await fetch(w.base + '/index.html', { redirect: 'manual' })).status, 301);
  for (const p of ['/', '/en/', '/ku/', '/about.html', '/en/about.html', '/ku/contact.html', '/elevators-escalators.html']) {
    assert.equal((await fetch(w.base + p)).status, 200, p);
  }
  assert.equal((await fetch(w.base + '/does-not-exist.html')).status, 404);
});

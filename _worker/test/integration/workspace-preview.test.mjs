// Integration tests for file preview (?view=1): which types are shown in the browser, the headers that
// keep them safe, partial (Range) requests, and that access rules are the same as for downloads.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, PDF, PNG, WS_AUD, STAFF, ADMIN } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w && w.stop());

const staffTok = () => token({ email: STAFF, aud: WS_AUD });
const ws = (path, opt = {}, tok = staffTok()) => fetch(w.base + '/api/workspace/' + path, {
  ...opt, headers: { 'Cf-Access-Jwt-Assertion': tok, 'X-AB-WS': '1', ...(opt.headers || {}) },
});
const upload = async (folder, name, bytes) => {
  const r = await ws('folders/' + folder + '/files?name=' + encodeURIComponent(name), { method: 'PUT', body: bytes });
  return { status: r.status, body: await r.json() };
};

let pid;
const ids = {};
test('setup: a project with a PDF, a photo, a video, a Word file and an HTML file', async () => {
  const r = await ws('folders', { method: 'POST', body: JSON.stringify({ name: 'معاينة', parent_id: null }), headers: { 'Content-Type': 'application/json' } });
  pid = (await r.json()).id;
  ids.pdf = (await upload(pid, 'مخطط الطابق الأول.pdf', PDF)).body.id;
  ids.png = (await upload(pid, 'صورة الموقع.PNG', PNG)).body.id;
  ids.mp4 = (await upload(pid, 'فيديو.mp4', new Uint8Array(4096).fill(7))).body.id;
  ids.docx = (await upload(pid, 'تقرير.docx', new Uint8Array([80, 75, 3, 4, 1, 2]))).body.id;
  const html = await upload(pid, 'صفحة.html', new TextEncoder().encode('<script>alert(1)</script>'));
  ids.html = html.status === 201 ? html.body.id : null;
  assert.ok(ids.pdf && ids.png && ids.mp4 && ids.docx);
});

test('a PDF is shown inline in the browser viewer', async () => {
  const r = await ws('files/' + ids.pdf + '?view=1');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition'), /^inline;/);
  assert.match(r.headers.get('content-disposition'), /filename\*=UTF-8''/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.doesNotMatch(r.headers.get('content-security-policy'), /sandbox/);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match(r.headers.get('cache-control'), /^private/);
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), new Uint8Array(PDF));
});

test('images and videos are inline but sandboxed; the type comes from the name', async () => {
  const img = await ws('files/' + ids.png + '?view=1');
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('content-disposition'), /^inline;/);
  assert.match(img.headers.get('content-security-policy'), /sandbox/);
  await img.arrayBuffer();
  // a video player asks for parts: only those bytes are sent
  const part = await ws('files/' + ids.mp4 + '?view=1', { headers: { Range: 'bytes=1000-1999' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-type'), 'video/mp4');
  assert.equal(part.headers.get('content-range'), 'bytes 1000-1999/4096');
  assert.equal((await part.arrayBuffer()).byteLength, 1000);
});

test('other types are never shown inline, even when asked', async () => {
  for (const id of [ids.docx, ids.html].filter(Boolean)) {
    const r = await ws('files/' + id + '?view=1');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.match(r.headers.get('content-disposition'), /^attachment;/);
    assert.match(r.headers.get('content-security-policy'), /sandbox/);
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
    await r.arrayBuffer();
  }
  // a plain download is unchanged
  const d = await ws('files/' + ids.pdf);
  assert.equal(d.headers.get('content-type'), 'application/octet-stream');
  assert.match(d.headers.get('content-disposition'), /^attachment;/);
  await d.arrayBuffer();
});

test('preview needs the same sign-in as download, and trashed files stay hidden', async () => {
  assert.equal((await fetch(w.base + '/api/workspace/files/' + ids.pdf + '?view=1')).status, 401);
  const wrongApp = await ws('files/' + ids.pdf + '?view=1', {}, token({ email: ADMIN }));
  assert.equal(wrongApp.status, 401);
  assert.equal((await ws('files/' + ids.png, { method: 'DELETE' })).status, 200);
  const r = await ws('files/' + ids.png + '?view=1');
  assert.equal(r.status, 404);
  await r.arrayBuffer();
});

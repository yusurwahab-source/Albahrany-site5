// Integration tests for the staff workspace (/workspace/, /api/workspace/*) against the real worker
// running locally (wrangler dev, local D1 and R2).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, PDF, ADMIN, AUD, WS_AUD, STAFF } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w && w.stop());

const staffTok = () => token({ email: STAFF, aud: WS_AUD });
const ownerTok = () => token({ email: ADMIN, aud: WS_AUD });
const ws = (path, opt = {}, tok = staffTok()) => fetch(w.base + '/api/workspace/' + path, {
  ...opt, headers: { 'Cf-Access-Jwt-Assertion': tok, 'X-AB-WS': '1', ...(opt.headers || {}) },
});
const wsJson = async (path, method = 'GET', body, tok) => {
  const r = await ws(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }, tok);
  return { status: r.status, body: await r.json() };
};
const upload = (folder, name, bytes, tok) => ws('folders/' + folder + '/files?name=' + encodeURIComponent(name), { method: 'PUT', body: bytes }, tok);

// ------------------------------------------------------------- access
test('without a workspace token nothing is served', async () => {
  assert.equal((await fetch(w.base + '/api/workspace/me')).status, 401);
  assert.equal((await fetch(w.base + '/workspace/')).status, 401);
  // a mangled pasted link opened as a page lands on the workspace home; a missing file stays a 404
  const okTok = token({ email: STAFF, aud: WS_AUD });
  const bad = await fetch(w.base + '/workspace/%5D(https://albahranygroup.com/workspace/)', { redirect: 'manual', headers: { 'Cf-Access-Jwt-Assertion': okTok, Accept: 'text/html' } });
  assert.equal(bad.status, 302);
  assert.equal(new URL(bad.headers.get('location'), w.base).pathname, '/workspace/');
  assert.equal((await fetch(w.base + '/workspace/nope.js', { headers: { 'Cf-Access-Jwt-Assertion': okTok } })).status, 404);
  // a refused page is an Arabic explanation with a way out, never a bare word on a white screen
  const refused = await fetch(w.base + '/workspace/', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: STAFF, aud: AUD }) } });
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get('content-type'), /text\/html/);
  const refusedHtml = await refused.text();
  assert.match(refusedHtml, /dir="rtl"/);
  assert.match(refusedHtml, /تعذّر التحقق من تسجيل الدخول/);
  assert.match(refusedHtml, /href="\/cdn-cgi\/access\/logout"/);
  assert.equal((await fetch(w.base + '/workspace/ws.js')).status, 401);
  // the dashboard's token (other Access application) does not open the workspace
  assert.equal((await ws('me', {}, token({ email: ADMIN, aud: AUD }))).status, 401);
  // a token signed with the wrong key, or expired, is refused
  assert.equal((await ws('me', {}, token({ email: STAFF, aud: WS_AUD, exp: Math.floor(Date.now() / 1000) - 3600 }))).status, 401);
});

test('a workspace token does not open the dashboard', async () => {
  const r = await fetch(w.base + '/api/admin/me', { headers: { 'Cf-Access-Jwt-Assertion': ownerTok(), 'X-AB-Admin': '1' } });
  assert.equal(r.status, 401);
});

test('an employee gets the app; the owner is the administrator', async () => {
  const page = await fetch(w.base + '/workspace/', { headers: { 'Cf-Access-Jwt-Assertion': staffTok() } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Cache-Control'), /no-store/);
  assert.match(page.headers.get('X-Robots-Tag'), /noindex/);
  assert.match(await page.text(), /مساحة العمل/);
  assert.equal((await fetch(w.base + '/workspace', { redirect: 'manual' })).status, 302);
  const staff = await wsJson('me');
  assert.equal(staff.body.email, STAFF);
  assert.equal(staff.body.admin, false);
  assert.equal((await wsJson('me', 'GET', undefined, ownerTok())).body.admin, true);
});

test('changes need the workspace header (CSRF)', async () => {
  const r = await fetch(w.base + '/api/workspace/folders', { method: 'POST', body: JSON.stringify({ name: 'x' }), headers: { 'Cf-Access-Jwt-Assertion': staffTok(), 'Content-Type': 'application/json' } });
  assert.equal(r.status, 403);
  const r2 = await ws('folders', { method: 'POST', body: JSON.stringify({ name: 'x' }), headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' } });
  assert.equal(r2.status, 403);
});

// ------------------------------------------------------------- folders and files
let project, sub, other, fileId;
const AR_NAME = 'مخطط الطابق الأول.pdf';

test('projects and folders are created; duplicates are refused', async () => {
  const p = await wsJson('folders', 'POST', { name: 'مشروع مستشفى الكرخ', parent_id: null });
  assert.equal(p.status, 201);
  project = p.body.id;
  assert.equal((await wsJson('folders', 'POST', { name: 'مشروع مستشفى الكرخ', parent_id: null })).status, 409);
  sub = (await wsJson('folders', 'POST', { name: 'المخططات', parent_id: project })).body.id;
  other = (await wsJson('folders', 'POST', { name: 'Photos', parent_id: project })).body.id;
  assert.equal((await wsJson('folders', 'POST', { name: '  ', parent_id: project })).status, 400);
  assert.equal((await wsJson('folders', 'POST', { name: 'x', parent_id: 999999 })).status, 404);
  const list = await wsJson('projects');
  assert.ok(list.body.projects.some((x) => x.id === project));
  const f = await wsJson('folders/' + project);
  assert.deepEqual(f.body.folders.map((x) => x.name).sort(), ['Photos', 'المخططات'].sort());
});

test('a file with an Arabic name is uploaded, listed and downloaded unchanged', async () => {
  const r = await upload(sub, AR_NAME, PDF);
  assert.equal(r.status, 201);
  const d = await r.json();
  fileId = d.id;
  assert.equal(d.name, AR_NAME);
  const f = await wsJson('folders/' + sub);
  assert.equal(f.body.files[0].name, AR_NAME);
  assert.equal(f.body.files[0].size, PDF.length);
  assert.deepEqual(f.body.path.map((p) => p.id), [project, sub]);
  const dl = await ws('files/' + fileId);
  assert.equal(dl.status, 200);
  assert.ok(Buffer.from(await dl.arrayBuffer()).equals(PDF));
  assert.ok(dl.headers.get('Content-Disposition').includes("filename*=UTF-8''" + encodeURIComponent(AR_NAME)));
  assert.equal(dl.headers.get('Content-Type'), 'application/octet-stream');
  assert.match(dl.headers.get('Cache-Control'), /no-store/);
  // part of a file (resumed download)
  const part = await ws('files/' + fileId, { headers: { Range: 'bytes=0-3' } });
  assert.equal(part.status, 206);
  assert.equal(Buffer.from(await part.arrayBuffer()).toString(), '%PDF');
});

test('the same name again gets a number instead of overwriting', async () => {
  const d = await (await upload(sub, AR_NAME, PDF)).json();
  assert.equal(d.name, 'مخطط الطابق الأول (2).pdf');
});

test('any file type is accepted (DWG, ZIP) and an empty file is refused', async () => {
  assert.equal((await upload(other, 'site.dwg', Buffer.from('AC1032 drawing'))).status, 201);
  assert.equal((await upload(other, 'archive.zip', Buffer.from([0x50, 0x4b, 3, 4, 0, 0]))).status, 201);
  assert.equal((await upload(other, 'empty.txt', Buffer.alloc(0))).status, 400);
});

test('a large file is sent in parts and arrives whole', async () => {
  const me = await wsJson('me');
  const { singleMax, partBytes } = me.body.limits;
  const size = singleMax + 1024 * 1024 + 7;
  const big = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4096) big[i] = i % 251;
  const start = await wsJson('uploads', 'POST', { folder_id: other, name: 'مسح الموقع.zip', size });
  assert.equal(start.status, 201);
  const { uploadId, parts } = start.body;
  assert.equal(parts, Math.ceil(size / partBytes));
  // a part with the wrong size is refused
  assert.equal((await ws('uploads/' + encodeURIComponent(uploadId) + '/1', { method: 'PUT', body: big.subarray(0, 100) })).status, 400);
  // another employee cannot add to someone else's upload
  assert.equal((await ws('uploads/' + encodeURIComponent(uploadId) + '/1', { method: 'PUT', body: big.subarray(0, partBytes) }, token({ email: 'third@example.com', aud: WS_AUD }))).status, 404);
  const etags = [];
  for (let n = 1; n <= parts; n++) {
    const r = await ws('uploads/' + encodeURIComponent(uploadId) + '/' + n, { method: 'PUT', body: big.subarray((n - 1) * partBytes, Math.min(size, n * partBytes)) });
    assert.equal(r.status, 200);
    etags.push(await r.json());
  }
  assert.equal((await wsJson('uploads/' + encodeURIComponent(uploadId) + '/complete', 'POST', { parts: etags.slice(0, 1) })).status, 400);
  const done = await wsJson('uploads/' + encodeURIComponent(uploadId) + '/complete', 'POST', { parts: etags });
  assert.equal(done.status, 201);
  const dl = await ws('files/' + done.body.id);
  assert.ok(Buffer.from(await dl.arrayBuffer()).equals(big));
  assert.equal((await wsJson('uploads', 'POST', { folder_id: other, name: 'huge.zip', size: me.body.limits.maxFileBytes + 1 })).status, 413);
});

test('a file is renamed (its type kept) and moved', async () => {
  const r = await wsJson('files/' + fileId, 'PATCH', { name: 'المخطط المعتمد' });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'المخطط المعتمد.pdf');
  assert.equal((await wsJson('files/' + fileId, 'PATCH', { folder_id: other })).status, 200);
  const f = await wsJson('folders/' + other);
  assert.ok(f.body.files.some((x) => x.id === fileId && x.name === 'المخطط المعتمد.pdf'));
  assert.equal((await wsJson('folders/' + sub, 'PATCH', { name: 'مخططات معتمدة' })).status, 200);
});

test('search finds files and folders by part of the name, with their place', async () => {
  const s = await wsJson('search?q=' + encodeURIComponent('معتمد'));
  assert.equal(s.status, 200);
  const hit = s.body.files.find((x) => x.id === fileId);
  assert.deepEqual(hit.path, ['مشروع مستشفى الكرخ', 'Photos']);
  assert.ok(s.body.folders.some((x) => x.id === sub));
  assert.equal((await wsJson('search?q=' + encodeURIComponent('%'))).status, 400);
  const pct = await wsJson('search?q=' + encodeURIComponent('%_'));
  assert.equal(pct.body.files.length, 0, 'LIKE wildcards are taken literally');
});

// ------------------------------------------------------------- trash: only the administrator deletes for good
test('an employee moves a file to the trash; only the administrator restores or deletes it', async () => {
  assert.equal((await wsJson('files/' + fileId, 'DELETE')).status, 200);
  assert.equal((await ws('files/' + fileId)).status, 404, 'hidden from employees');
  assert.ok(!(await wsJson('folders/' + other)).body.files.some((x) => x.id === fileId));
  assert.equal((await wsJson('files/' + fileId + '/purge', 'POST')).status, 403);
  assert.equal((await wsJson('files/' + fileId + '/restore', 'POST')).status, 403);
  assert.equal((await wsJson('trash')).status, 403);
  const trash = await wsJson('trash', 'GET', undefined, ownerTok());
  assert.ok(trash.body.files.some((x) => x.id === fileId && x.deleted_by === STAFF));
  assert.equal((await wsJson('files/' + fileId + '/restore', 'POST', undefined, ownerTok())).status, 200);
  assert.equal((await ws('files/' + fileId)).status, 200);
  await wsJson('files/' + fileId, 'DELETE');
  assert.equal((await wsJson('files/' + fileId + '/purge', 'POST', undefined, ownerTok())).status, 200);
  assert.equal((await ws('files/' + fileId, {}, ownerTok())).status, 404);
});

test('only empty folders can be deleted; projects only by the administrator', async () => {
  assert.equal((await wsJson('folders/' + sub, 'DELETE')).status, 409);
  const f = await wsJson('folders/' + sub);
  for (const file of f.body.files) await wsJson('files/' + file.id, 'DELETE');
  const r = await wsJson('folders/' + sub, 'DELETE');
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'trash_not_empty');
  const trash = await wsJson('trash', 'GET', undefined, ownerTok());
  for (const file of trash.body.files.filter((x) => x.folder_id === sub)) await wsJson('files/' + file.id + '/purge', 'POST', undefined, ownerTok());
  assert.equal((await wsJson('folders/' + sub, 'DELETE')).status, 200);
  const empty = (await wsJson('folders', 'POST', { name: 'مشروع فارغ', parent_id: null })).body.id;
  assert.equal((await wsJson('folders/' + empty, 'DELETE')).status, 403);
  assert.equal((await wsJson('folders/' + empty, 'DELETE', undefined, ownerTok())).status, 200);
});

// ------------------------------------------------------------- checklist
test('the project checklist: add, complete, edit, remove', async () => {
  const a = await wsJson('projects/' + project + '/checklist', 'POST', { text: 'استلام المخططات من الاستشاري' });
  assert.equal(a.status, 201);
  const b = await wsJson('projects/' + project + '/checklist', 'POST', { text: 'زيارة الموقع' });
  assert.equal((await wsJson('projects/' + project + '/checklist', 'POST', { text: '   ' })).status, 400);
  assert.equal((await wsJson('projects/' + other + '/checklist', 'POST', { text: 'x' })).status, 404, 'only projects have a checklist');
  assert.equal((await wsJson('checklist/' + a.body.id, 'PATCH', { done: true })).status, 200);
  assert.equal((await wsJson('checklist/' + b.body.id, 'PATCH', { text: 'زيارة الموقع يوم الأحد' })).status, 200);
  let list = (await wsJson('projects/' + project + '/checklist')).body.items;
  assert.deepEqual(list.map((i) => [i.text, i.done]), [['زيارة الموقع يوم الأحد', 0], ['استلام المخططات من الاستشاري', 1]]);
  const p = (await wsJson('projects')).body.projects.find((x) => x.id === project);
  assert.equal(p.open, 1);
  assert.equal(p.items, 2);
  assert.equal((await wsJson('checklist/' + b.body.id, 'DELETE')).status, 200);
  list = (await wsJson('projects/' + project + '/checklist')).body.items;
  assert.equal(list.length, 1);
});

test('export (administrator only) lists folders, files and checklists', async () => {
  assert.equal((await ws('export')).status, 403);
  const r = await ws('export', {}, ownerTok());
  assert.equal(r.status, 200);
  const m = await r.json();
  assert.equal(m.format, 'albahrany-workspace-export/1');
  assert.ok(m.folders.some((f) => f.id === project));
  assert.ok(m.files.length >= 3);
  assert.ok(m.files.every((f) => f.r2_key && Array.isArray(f.path)));
  assert.equal(m.checklists.length, 1);
});

test('the public site still works next to the workspace', async () => {
  assert.equal((await fetch(w.base + '/')).status, 200);
  assert.equal((await fetch(w.base + '/en/contact.html')).status, 200);
  assert.equal((await fetch(w.base + '/api/workspace-nope')).status, 404);
});

// ------------------------------------------------------------- administrators
test('workspace administrators come from WORKSPACE_ADMIN_EMAILS, separate from the site dashboard', async () => {
  // in the workspace list only: workspace administrator, but not a dashboard administrator
  const wsAdmin = token({ email: 'wsadmin@example.com', aud: WS_AUD });
  assert.equal((await wsJson('me', 'GET', undefined, wsAdmin)).body.admin, true);
  assert.equal((await wsJson('trash', 'GET', undefined, wsAdmin)).status, 200);
  const dash = await fetch(w.base + '/api/admin/me', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: 'wsadmin@example.com', aud: AUD }) } });
  assert.equal(dash.status, 401);
  // in the dashboard list only: an ordinary employee in the workspace
  const siteAdmin = token({ email: 'second@example.com', aud: WS_AUD });
  assert.equal((await wsJson('me', 'GET', undefined, siteAdmin)).body.admin, false);
  assert.equal((await wsJson('trash', 'GET', undefined, siteAdmin)).status, 403);
  // a staff member is not an administrator
  assert.equal((await wsJson('me', 'GET', undefined, staffTok())).body.admin, false);
});

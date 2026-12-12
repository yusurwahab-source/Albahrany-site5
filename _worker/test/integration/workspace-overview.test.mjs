// Integration tests for the workspace overview (Home, Tasks, Conversations), chat read markers and
// recent files (Workspace V2 Phase 1), against the real worker running locally.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w && w.stop());

const tok = (email) => token({ email, aud: WS_AUD });
const call = async (email, path, method = 'GET', body, headers = {}) => {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok(email), 'X-AB-WS': '1', 'Content-Type': 'application/json', ...headers },
  });
  return { status: r.status, body: await r.json() };
};
const cid = () => 'c' + Math.random().toString(36).slice(2, 14);
const say = (email, pid, text, headers) => call(email, 'projects/' + pid + '/chat', 'POST', { text, cid: cid() }, headers);
const project = async (name) => (await call(ADMIN, 'folders', 'POST', { name, parent_id: null })).body.id;
const conv = (o, pid) => o.conversations.find((c) => c.project_id === pid);

test('overview needs a workspace token', async () => {
  assert.equal((await fetch(w.base + '/api/workspace/overview')).status, 401);
});

test('overview lists open tasks across projects, oldest first', async () => {
  const a = await project('مشروع المهام أ'), b = await project('مشروع المهام ب');
  const i1 = (await call(STAFF, 'projects/' + a + '/checklist', 'POST', { text: 'مهمة أولى' })).body;
  await call(STAFF, 'projects/' + b + '/checklist', 'POST', { text: 'مهمة ثانية' });
  const i3 = (await call(STAFF, 'projects/' + a + '/checklist', 'POST', { text: 'مهمة منجزة' })).body;
  await call(STAFF, 'checklist/' + i3.id, 'PATCH', { done: true });
  const { status, body } = await call(ADMIN, 'overview');
  assert.equal(status, 200);
  const mine = body.tasks.filter((t) => t.project_id === a || t.project_id === b);
  assert.deepEqual(mine.map((t) => t.text), ['مهمة أولى', 'مهمة ثانية']);
  assert.equal(mine[0].project, 'مشروع المهام أ');
  assert.equal(mine[0].id, i1.id);
  const pa = body.projects.find((p) => p.id === a);
  assert.equal(pa.open, 1);
  assert.equal(pa.items, 2);
});

test('unread counts other people\'s live messages only', async () => {
  const p = await project('مشروع غير المقروء');
  await say(STAFF, p, 'رسالة 1');
  await say(STAFF, p, 'رسالة 2');
  await say(ADMIN, p, 'رد المدير');
  const asAdmin = (await call(ADMIN, 'overview')).body;
  assert.equal(conv(asAdmin, p).unread, 2);
  assert.equal(conv(asAdmin, p).last.text, 'رد المدير');
  assert.ok(asAdmin.unread_total >= 2);
  assert.equal(conv((await call(STAFF, 'overview')).body, p).unread, 1);
});

test('marking read clears unread, and starring an old message does not bring it back', async () => {
  const p = await project('مشروع القراءة');
  const first = (await say(STAFF, p, 'قديمة')).body;
  const second = (await say(STAFF, p, 'جديدة')).body;
  const r = await call(ADMIN, 'projects/' + p + '/chat/read', 'POST', { last_id: second.item.id });
  assert.equal(r.status, 200);
  assert.equal(conv((await call(ADMIN, 'overview')).body, p).unread, 0);
  await call(STAFF, 'chat/' + first.item.id, 'PATCH', { important: true });
  assert.equal(conv((await call(ADMIN, 'overview')).body, p).unread, 0);
  // a lower marker never moves it back
  await call(ADMIN, 'projects/' + p + '/chat/read', 'POST', { last_id: first.item.id });
  assert.equal(conv((await call(ADMIN, 'overview')).body, p).unread, 0);
});

test('expired messages are not unread and are not the last message', async () => {
  const p = await project('مشروع المنتهي');
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
  await say(STAFF, p, 'رسالة قديمة', { 'X-Test-Now': old });
  const c = conv((await call(ADMIN, 'overview')).body, p);
  assert.equal(c.unread, 0);
  assert.equal(c.last, null);
});

test('the read marker cannot pass the newest message', async () => {
  const p = await project('مشروع العلامة');
  await say(STAFF, p, 'أولى');
  await call(ADMIN, 'projects/' + p + '/chat/read', 'POST', { last_id: 999999999 });
  await say(STAFF, p, 'ثانية');
  assert.equal(conv((await call(ADMIN, 'overview')).body, p).unread, 1);
});

test('read marker for a missing project or a folder is refused', async () => {
  assert.equal((await call(ADMIN, 'projects/987654/chat/read', 'POST', { last_id: 1 })).status, 404);
  const p = await project('مشروع المجلد');
  const sub = (await call(ADMIN, 'folders', 'POST', { name: 'فرعي', parent_id: p })).body.id;
  assert.equal((await call(ADMIN, 'projects/' + sub + '/chat/read', 'POST', { last_id: 1 })).status, 404);
  assert.equal((await call(ADMIN, 'projects/' + p + '/chat/read', 'POST', { last_id: 'x' })).status, 400);
});

test('recent files come newest first with their project', async () => {
  const p = await project('مشروع الملفات الحديثة');
  const sub = (await call(ADMIN, 'folders', 'POST', { name: 'المخططات', parent_id: p })).body.id;
  for (const n of ['أول.pdf', 'ثاني.pdf']) {
    await fetch(w.base + '/api/workspace/folders/' + sub + '/files?name=' + encodeURIComponent(n), {
      method: 'PUT', body: new Uint8Array(100), headers: { 'Cf-Access-Jwt-Assertion': tok(STAFF), 'X-AB-WS': '1' },
    });
  }
  const { status, body } = await call(ADMIN, 'files/recent');
  assert.equal(status, 200);
  assert.equal(body.files[0].name, 'ثاني.pdf');
  assert.equal(body.files[0].project, 'مشروع الملفات الحديثة');
  assert.equal(body.files[0].project_id, p);
  assert.equal(body.files[0].folder_id, sub);
  assert.ok(body.files.length <= 20);
});

test('deleting a project deletes its read markers', async () => {
  const p = await project('مشروع للحذف');
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
  const m = (await say(STAFF, p, 'ستنتهي', { 'X-Test-Now': old })).body;
  await call(ADMIN, 'projects/' + p + '/chat/read', 'POST', { last_id: m.item.id });
  const del = await call(ADMIN, 'folders/' + p, 'DELETE');
  assert.equal(del.status, 200);
  // SQLite may give the next project the same id: it must start with no read marker
  const q = await project('مشروع جديد بعد الحذف');
  await say(STAFF, q, 'مرحبا');
  assert.equal(conv((await call(ADMIN, 'overview')).body, q).unread, 1);
});

test('without a read marker, old saved messages are not unread; recent ones are', async () => {
  const p = await project('مشروع الرسائل المحفوظة القديمة');
  const old = new Date(Date.now() - 20 * 24 * 3600 * 1000).toISOString();
  const kept = (await say(STAFF, p, 'قرار قديم محفوظ', { 'X-Test-Now': old })).body;
  await call(STAFF, 'chat/' + kept.item.id, 'PATCH', { important: true }, { 'X-Test-Now': old });
  await say(STAFF, p, 'رسالة اليوم');
  const c = conv((await call(ADMIN, 'overview')).body, p);
  assert.equal(c.unread, 1);
  assert.equal(c.last.text, 'رسالة اليوم');
});

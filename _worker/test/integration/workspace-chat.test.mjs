// Integration tests for the workspace project chat (wrangler dev, local D1).
// Expiry is tested by shifting the server's clock with X-Test-Now (honoured only when ENVIRONMENT=test).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, ADMIN, AUD, WS_AUD, STAFF } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w && w.stop());

const DAY = 864e5;
const at = (days) => new Date(Date.now() + days * DAY).toISOString();
const staffTok = () => token({ email: STAFF, aud: WS_AUD });
const ownerTok = () => token({ email: ADMIN, aud: WS_AUD });
async function ws(path, { method = 'GET', body, tok = staffTok(), now, headers = {} } = {}) {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok, 'X-AB-WS': '1', 'Content-Type': 'application/json', ...(now ? { 'X-Test-Now': now } : {}), ...headers },
  });
  return { status: r.status, body: await r.json() };
}
const send = (pid, text, opt = {}) => ws('projects/' + pid + '/chat', { method: 'POST', body: { text, cid: opt.cid }, ...opt });

let A, B, sub;
test('setup: two projects and a subfolder', async () => {
  A = (await ws('folders', { method: 'POST', body: { name: 'مشروع أ', parent_id: null } })).body.id;
  B = (await ws('folders', { method: 'POST', body: { name: 'مشروع ب', parent_id: null } })).body.id;
  sub = (await ws('folders', { method: 'POST', body: { name: 'فرعي', parent_id: A } })).body.id;
  assert.ok(A && B && sub);
});

test('chat needs a workspace token and the workspace header', async () => {
  const anon = await fetch(w.base + '/api/workspace/projects/' + A + '/chat');
  assert.equal(anon.status, 401);
  assert.equal((await ws('projects/' + A + '/chat', { tok: token({ email: ADMIN, aud: AUD }) })).status, 401);
  const r = await fetch(w.base + '/api/workspace/projects/' + A + '/chat', { method: 'POST', body: JSON.stringify({ text: 'x' }), headers: { 'Cf-Access-Jwt-Assertion': staffTok(), 'Content-Type': 'application/json' } });
  assert.equal(r.status, 403);
});

let cursor, first;
test('messages are sent with sender and time, in Arabic, and only to their project', async () => {
  const start = await ws('projects/' + A + '/chat');
  assert.equal(start.status, 200);
  assert.deepEqual(start.body.items, []);
  assert.equal(start.body.retention_days, 7);
  cursor = start.body.cursor;
  const r = await send(A, 'صباح الخير، المخططات وصلت؟\nسطر ثانٍ');
  assert.equal(r.status, 201);
  first = r.body.item;
  assert.equal(first.author, STAFF);
  assert.equal(first.text, 'صباح الخير، المخططات وصلت؟\nسطر ثانٍ');
  assert.ok(first.expires_at > at(6.9) && first.expires_at < at(7.1), 'expires in 7 days');
  assert.equal((await ws('projects/' + B + '/chat')).body.items.length, 0, 'not in the other project');
  assert.equal((await ws('projects/' + B + '/chat?after=0')).body.items.length, 0);
  assert.equal((await send(sub, 'x')).status, 404, 'only projects have a chat');
  assert.equal((await send(999999, 'x')).status, 404);
  assert.equal((await send(A, '   ')).status, 400);
});

test('a poll returns only what is new, then nothing', async () => {
  await send(A, 'رسالة من المالك', { tok: ownerTok() });
  const d1 = await ws('projects/' + A + '/chat?after=' + cursor);
  assert.deepEqual(d1.body.items.map((m) => m.text), ['صباح الخير، المخططات وصلت؟\nسطر ثانٍ', 'رسالة من المالك']);
  cursor = d1.body.cursor;
  const d2 = await ws('projects/' + A + '/chat?after=' + cursor);
  assert.deepEqual(d2.body.items, []);
  assert.equal(d2.body.cursor, cursor);
});

test('a retried send (same cid) is stored once', async () => {
  const cid = 'retry-cid-0001';
  const a = await send(A, 'مرة واحدة فقط', { cid });
  const b = await send(A, 'مرة واحدة فقط', { cid });
  assert.equal(a.body.item.id, b.body.item.id);
  const all = (await ws('projects/' + A + '/chat')).body.items.filter((m) => m.text === 'مرة واحدة فقط');
  assert.equal(all.length, 1);
  assert.equal((await send(B, 'مرة واحدة فقط', { cid })).status, 409, 'a cid cannot be reused in another project');
});

let keep;
test('marking a message important keeps it and shows in the saved list; the poll reports the change', async () => {
  keep = (await send(A, 'قرار: التسليم يوم ٢٠')).body.item;
  const c0 = (await ws('projects/' + A + '/chat?after=0')).body.cursor;
  const r = await ws('chat/' + keep.id, { method: 'PATCH', body: { important: true } });
  assert.equal(r.status, 200);
  assert.equal(r.body.item.expires_at, null);
  assert.equal(r.body.item.important_by, STAFF);
  const d = await ws('projects/' + A + '/chat?after=' + c0);
  assert.deepEqual(d.body.items.map((m) => m.id), [keep.id], 'only the changed message comes back');
  const saved = await ws('projects/' + A + '/chat?important=1');
  assert.deepEqual(saved.body.items.map((m) => m.id), [keep.id]);
  assert.equal((await ws('projects/' + B + '/chat?important=1')).body.items.length, 0);
  assert.equal((await ws('chat/' + keep.id, { method: 'PATCH', body: { important: 'yes' } })).status, 400);
});

test('ordinary messages expire after 7 days; important ones stay', async () => {
  // a week later nobody sees the old ordinary messages
  const later = await ws('projects/' + A + '/chat', { now: at(7.5) });
  assert.deepEqual(later.body.items.map((m) => m.id), [keep.id]);
  assert.deepEqual((await ws('projects/' + A + '/chat?after=0', { now: at(7.5) })).body.items.map((m) => m.id), [keep.id]);
  // the next message sent deletes them for good
  await send(B, 'رسالة بعد أسبوع', { now: at(7.5) });
  const now = await ws('projects/' + A + '/chat');
  assert.deepEqual(now.body.items.map((m) => m.id), [keep.id], 'deleted from the database, not only hidden');
  assert.equal((await ws('chat/' + first.id, { method: 'PATCH', body: { important: true } })).status, 404, 'an expired message cannot be saved');
  // the important one survives any time
  assert.deepEqual((await ws('projects/' + A + '/chat', { now: at(400) })).body.items.map((m) => m.id), [keep.id]);
});

test('unmarking makes the message ordinary again with a fresh 7 days', async () => {
  const r = await ws('chat/' + keep.id, { method: 'PATCH', body: { important: false }, now: at(10) });
  assert.equal(r.status, 200);
  assert.ok(r.body.item.expires_at > at(16.9) && r.body.item.expires_at < at(17.1));
  assert.deepEqual((await ws('projects/' + A + '/chat?important=1')).body.items, []);
  assert.equal((await ws('projects/' + A + '/chat', { now: at(16) })).body.items.length, 1, 'still there 6 days later');
  assert.equal((await ws('projects/' + A + '/chat', { now: at(17.5) })).body.items.length, 0, 'gone after 7 days');
  // unmarking an ordinary message does not extend its life
  const o = (await send(A, 'عادية')).body.item;
  const u = await ws('chat/' + o.id, { method: 'PATCH', body: { important: false }, now: at(3) });
  assert.equal(u.body.item.expires_at, o.expires_at);
  // mark again for the next tests
  await ws('chat/' + keep.id, { method: 'PATCH', body: { important: true } });
});

test('older messages load page by page', async () => {
  for (let i = 0; i < 105; i++) await send(B, 'رسالة رقم ' + i);
  const page1 = await ws('projects/' + B + '/chat');
  assert.equal(page1.body.items.length, 100);
  assert.equal(page1.body.more, true);
  assert.equal(page1.body.items[99].text, 'رسالة رقم 104');
  const page2 = await ws('projects/' + B + '/chat?before=' + page1.body.items[0].id);
  assert.equal(page2.body.more, false);
  assert.ok(page2.body.items.length >= 5);
});

test('a project with saved messages cannot be deleted; export carries only saved messages', async () => {
  const empty = (await ws('folders', { method: 'POST', body: { name: 'مشروع للحذف', parent_id: null } })).body.id;
  const m = (await send(empty, 'مهمة')).body.item;
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: true } });
  const del = await ws('folders/' + empty, { method: 'DELETE', tok: ownerTok() });
  assert.equal(del.status, 409);
  assert.equal(del.body.error, 'has_saved_messages');
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: false } });
  assert.equal((await ws('folders/' + empty, { method: 'DELETE', tok: ownerTok() })).status, 200, 'ordinary messages go with the project');

  const r = await fetch(w.base + '/api/workspace/export', { headers: { 'Cf-Access-Jwt-Assertion': ownerTok() } });
  const x = await r.json();
  assert.deepEqual(x.important_messages.map((s) => s.id), [keep.id]);
  assert.equal(x.important_messages[0].text, 'قرار: التسليم يوم ٢٠');
});

test('the rest of the workspace still works', async () => {
  const me = await ws('me');
  assert.equal(me.body.chat_retention_days, 7);
  assert.equal((await ws('projects/' + A + '/checklist', { method: 'POST', body: { text: 'مهمة' } })).status, 201);
  assert.equal((await ws('folders/' + A)).status, 200);
  assert.equal((await fetch(w.base + '/')).status, 200);
});

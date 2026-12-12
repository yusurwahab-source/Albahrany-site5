// Integration tests for voice messages in the project chat (wrangler dev, local D1 and R2).
// Expiry is tested by shifting the server's clock with X-Test-Now (honoured only when ENVIRONMENT=test);
// the recordings are looked up directly in the local bucket to prove they are moved and deleted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { startWorker, token, ROOT, ADMIN, WS_AUD, STAFF } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker({ scheduled: true }); });
after(() => w && w.stop());

const DAY = 864e5;
const at = (days) => new Date(Date.now() + days * DAY).toISOString();
const staffTok = () => token({ email: STAFF, aud: WS_AUD });
const ownerTok = () => token({ email: ADMIN, aud: WS_AUD });
const fx = (name) => readFileSync(join(ROOT, '_worker', 'test', 'fixtures', name));
const WEBM = fx('voice-2s.webm'), M4A = fx('voice-2s.m4a'), LONG = fx('voice-70s.webm');

async function ws(path, { method = 'GET', body, tok = staffTok(), now, headers = {} } = {}) {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok, 'X-AB-WS': '1', 'Content-Type': 'application/json', ...(now ? { 'X-Test-Now': now } : {}), ...headers },
  });
  return { status: r.status, body: await r.json() };
}
async function voice(pid, bytes, { cid = crypto.randomUUID(), ms = 2000, type = 'audio/webm', now, tok = staffTok() } = {}) {
  const r = await fetch(w.base + '/api/workspace/projects/' + pid + '/chat/voice?cid=' + cid + '&ms=' + ms, {
    method: 'POST', body: bytes,
    headers: { 'Cf-Access-Jwt-Assertion': tok, 'X-AB-WS': '1', 'Content-Type': type, ...(now ? { 'X-Test-Now': now } : {}) },
  });
  return { status: r.status, body: await r.json(), cid };
}
const play = (id, { headers = {}, method = 'GET', now } = {}) => fetch(w.base + '/api/workspace/chat/' + id + '/audio',
  { method, headers: { 'Cf-Access-Jwt-Assertion': staffTok(), ...(now ? { 'X-Test-Now': now } : {}), ...headers } });
/** true if the object is in the local workspace bucket */
function inBucket(key) {
  try {
    execFileSync(process.execPath, [join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'r2', 'object', 'get', 'albahrany-workspace-files/' + key,
      '--local', '--persist-to', join(w.dir, 'state'), '--pipe'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 << 20 });
    return true;
  } catch (e) { return false; }
}

let A, B;
test('setup: two projects', async () => {
  A = (await ws('folders', { method: 'POST', body: { name: 'مشروع صوت أ', parent_id: null } })).body.id;
  B = (await ws('folders', { method: 'POST', body: { name: 'مشروع صوت ب', parent_id: null } })).body.id;
  assert.ok(A && B);
  const me = await ws('me');
  assert.deepEqual(me.body.voice, { max_ms: 60000, bitrate: 24000 });
});

let v1;
test('a WebM/Opus recording is stored as sent, with its real length, as an ordinary 7-day message', async () => {
  const r = await voice(A, WEBM, { ms: 99999 }); // the page's own figure is not trusted when the file states its length
  assert.equal(r.status, 201);
  v1 = { ...r.body.item, cid: r.cid };
  assert.equal(v1.text, '');
  assert.equal(v1.audio_type, 'audio/webm');
  assert.equal(v1.audio_size, WEBM.length);
  assert.ok(v1.audio_ms > 1700 && v1.audio_ms < 2100, 'length from the file: ' + v1.audio_ms);
  assert.equal(v1.author, STAFF);
  assert.ok(v1.expires_at > at(6.9) && v1.expires_at < at(7.1));
  assert.equal(v1.audio_key, undefined, 'the storage key is never sent to the page');
  assert.ok(inBucket('chat-voice/' + A + '/' + r.cid + '.webm'));
  const list = await ws('projects/' + A + '/chat');
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].audio_type, 'audio/webm');
  assert.equal(list.body.items[0].audio_key, undefined);
});

test('a retried upload with the same cid is not stored twice; a cid from another project is refused', async () => {
  const again = await voice(A, WEBM, { cid: v1.cid });
  assert.equal(again.status, 200);
  assert.equal(again.body.item.id, v1.id);
  assert.equal((await ws('projects/' + A + '/chat')).body.items.length, 1);
  assert.equal((await voice(B, WEBM, { cid: v1.cid })).status, 409);
  assert.equal((await ws('projects/' + B + '/chat')).body.items.length, 0);
  assert.ok(!inBucket('chat-voice/' + B + '/' + v1.cid + '.webm'), 'no stray copy left behind');
});

test('an MP4/AAC recording (older iPhones) is accepted with its length', async () => {
  const r = await voice(A, M4A, { type: 'audio/mp4' });
  assert.equal(r.status, 201);
  assert.equal(r.body.item.audio_type, 'audio/mp4');
  assert.ok(r.body.item.audio_ms > 1700 && r.body.item.audio_ms < 2100);
  assert.ok(inBucket('chat-voice/' + A + '/' + r.cid + '.m4a'));
});

test('the server refuses what is not a short recording, whatever the page says', async () => {
  const long = await voice(A, LONG, { ms: 5000 });
  assert.equal(long.status, 413);
  assert.equal(long.body.error, 'voice_long');
  const pdf = await voice(A, new TextEncoder().encode('%PDF-1.4 '.repeat(50)), { type: 'audio/webm' });
  assert.equal(pdf.status, 415);
  assert.equal(pdf.body.error, 'voice_format');
  const big = new Uint8Array(600 * 1024); big.set(WEBM.subarray(0, 200));
  const tooBig = await voice(A, big);
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.body.error, 'voice_size');
  assert.equal((await voice(A, new Uint8Array(0))).status, 400);
  assert.equal((await voice(999999, WEBM)).status, 404);
  const noCid = await fetch(w.base + '/api/workspace/projects/' + A + '/chat/voice', { method: 'POST', body: WEBM, headers: { 'Cf-Access-Jwt-Assertion': staffTok(), 'X-AB-WS': '1' } });
  assert.equal(noCid.status, 400);
  const csrf = await fetch(w.base + '/api/workspace/projects/' + A + '/chat/voice?cid=' + crypto.randomUUID(), { method: 'POST', body: WEBM, headers: { 'Cf-Access-Jwt-Assertion': staffTok() } });
  assert.equal(csrf.status, 403, 'needs the workspace header');
  assert.equal((await ws('projects/' + A + '/chat')).body.items.length, 2, 'nothing refused was stored');
});

test('playback: private, only for signed-in staff, whole file or a range (iPhone Safari)', async () => {
  const anon = await fetch(w.base + '/api/workspace/chat/' + v1.id + '/audio');
  assert.equal(anon.status, 401);
  const full = await play(v1.id);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('Content-Type'), 'audio/webm');
  assert.match(full.headers.get('Cache-Control'), /^private/);
  assert.equal(full.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), WEBM);
  const part = await play(v1.id, { headers: { Range: 'bytes=0-1' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('Content-Range'), 'bytes 0-1/' + WEBM.length);
  assert.equal((await part.arrayBuffer()).byteLength, 2);
  const head = await play(v1.id, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Length'), String(WEBM.length));
  assert.equal(full.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  const text = (await ws('projects/' + A + '/chat', { method: 'POST', body: { text: 'رسالة نصية' } })).body.item;
  assert.equal((await play(text.id)).status, 404, 'a text message has no recording');
  assert.equal((await play(999999)).status, 404);
});

test('starring moves the recording to kept storage; unstarring moves it back for a new 7 days', async () => {
  const kept = 'chat-kept/' + A + '/' + v1.cid + '.webm', temp = 'chat-voice/' + A + '/' + v1.cid + '.webm';
  const s = await ws('chat/' + v1.id, { method: 'PATCH', body: { important: true } });
  assert.equal(s.status, 200);
  assert.equal(s.body.item.expires_at, null);
  assert.equal(s.body.item.audio_key, undefined);
  assert.ok(inBucket(kept) && !inBucket(temp));
  assert.equal((await play(v1.id)).status, 200);
  const saved = await ws('projects/' + A + '/chat?important=1');
  assert.equal(saved.body.items[0].audio_type, 'audio/webm');
  const u = await ws('chat/' + v1.id, { method: 'PATCH', body: { important: false } });
  assert.ok(u.body.item.expires_at > at(6.9));
  assert.ok(inBucket(temp) && !inBucket(kept));
  assert.equal((await play(v1.id)).status, 200);
  await ws('chat/' + v1.id, { method: 'PATCH', body: { important: true } }); // keep it for the next tests
  assert.ok(inBucket(kept));
});

test('expired voice messages disappear and their recordings are deleted; starred ones stay', async () => {
  const old = await voice(A, WEBM);
  const oldKey = 'chat-voice/' + A + '/' + old.cid + '.webm';
  assert.ok(inBucket(oldKey));
  const later = at(8);
  assert.equal((await play(old.body.item.id, { now: later })).status, 404, 'hidden once its time is over');
  // the next message sent (any project) deletes expired rows and their recordings
  await ws('projects/' + B + '/chat', { method: 'POST', body: { text: 'بعد أسبوع' }, now: later });
  assert.ok(!inBucket(oldKey), 'recording deleted from R2');
  const list = await ws('projects/' + A + '/chat', { now: later });
  assert.deepEqual(list.body.items.map((m) => m.id), [v1.id], 'only the starred voice message is left');
  assert.equal((await play(v1.id, { now: later })).status, 200);
  assert.ok(inBucket('chat-kept/' + A + '/' + v1.cid + '.webm'));
});

test('the daily tidy-up (cron) also deletes expired recordings, even with no new message', async () => {
  const r = await voice(A, WEBM);
  const key = 'chat-voice/' + A + '/' + r.cid + '.webm';
  assert.ok(inBucket(key));
  w.sql("UPDATE ws_chat SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = " + r.body.item.id);
  const run = await fetch(w.base + '/__scheduled?cron=' + encodeURIComponent('0 3 * * *'));
  assert.equal(run.status, 200);
  for (let i = 0; i < 20 && inBucket(key); i++) await new Promise((ok) => setTimeout(ok, 250)); // runs in waitUntil
  assert.ok(!inBucket(key), 'recording deleted by the scheduled tidy-up');
  assert.ok(inBucket('chat-kept/' + A + '/' + v1.cid + '.webm'), 'starred one untouched');
});

test('export includes starred voice messages with their storage key', async () => {
  const r = await fetch(w.base + '/api/workspace/export', { headers: { 'Cf-Access-Jwt-Assertion': ownerTok() } });
  const m = await r.json();
  const v = m.important_messages.find((x) => x.id === v1.id);
  assert.equal(v.audio_key, 'chat-kept/' + A + '/' + v1.cid + '.webm');
  assert.equal(v.audio_type, 'audio/webm');
  assert.ok(v.audio_ms > 1700);
});

test('deleting a project deletes its ordinary recordings', async () => {
  const r = await voice(B, WEBM);
  const key = 'chat-voice/' + B + '/' + r.cid + '.webm';
  assert.ok(inBucket(key));
  const del = await ws('folders/' + B, { method: 'DELETE', tok: ownerTok() });
  assert.equal(del.status, 200);
  assert.ok(!inBucket(key));
  // a project with a starred voice message cannot be deleted (as with starred text)
  assert.equal((await ws('folders/' + A, { method: 'DELETE', tok: ownerTok() })).body.error, 'has_saved_messages');
});

test('only the workspace page may use the microphone', async () => {
  const page = await fetch(w.base + '/workspace/', { headers: { 'Cf-Access-Jwt-Assertion': staffTok() } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Permissions-Policy'), /microphone=\(self\)/);
  assert.match(page.headers.get('Permissions-Policy'), /camera=\(\)/);
  const home = await fetch(w.base + '/');
  assert.match(home.headers.get('Permissions-Policy'), /microphone=\(\)/);
  const admin = await fetch(w.base + '/admin/', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN }) } });
  assert.match(admin.headers.get('Permissions-Policy') || '', /microphone=\(\)/);
});

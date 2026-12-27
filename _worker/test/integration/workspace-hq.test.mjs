// Integration tests: the workspace's door to the company brain (wrangler dev; the brain's own code
// stands behind it, hq-stand-in.mjs). Only listed requests pass, with the caller's own identity.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { startWorker, token, requestForm, PDF, WS_AUD, STAFF, ADMIN } from '../helpers.mjs';
import { startHq } from '../hq-stand-in.mjs';

const VOICE = readFileSync(new URL('../fixtures/voice-2s.webm', import.meta.url));
const LONG = readFileSync(new URL('../fixtures/voice-70s.webm', import.meta.url));
let w, hq, stt, sttText = 'سجل المشروع الجديد';
before(async () => {
  hq = await startHq({ owner: ADMIN, staff: STAFF });
  stt = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ text: sttText, transcription_info: { language: 'ar', language_probability: 0.95 } })); }); });
  await new Promise((r) => stt.listen(0, '127.0.0.1', r));
  w = await startWorker({ extraEnv: ['HQ_TEST_URL=' + hq.url, 'STT_TEST_URL=http://127.0.0.1:' + stt.address().port, 'STT_DAILY_MINUTES=1', 'HQ_DICTATION=1'] });
});
after(() => { if (w) w.stop(); if (hq) hq.close(); if (stt) stt.close(); });

const call = (path, { method = 'GET', body, email = ADMIN, headers = {} } = {}) => fetch(w.base + '/api/workspace/hq/' + path, {
  method, body: body === undefined || body instanceof Uint8Array ? body : JSON.stringify(body),
  headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json', ...headers },
});
const read = async (...a) => { const r = await call(...a); return { status: r.status, body: await r.json() }; };

test('a person the brain does not know is told so without losing the workspace session', async () => {
  assert.deepEqual((await read('me', { email: 'other@example.com' })).body, { ok: true, available: false });
  assert.deepEqual(await read('summary', { email: 'other@example.com' }), { status: 403, body: { ok: false, error: 'hq_no_access' } });
  assert.deepEqual((await read('me')).body, { ok: true, available: true, name: 'نور', role: 'owner', dictation: true });
});

test('sign-in by cookie works too, and the cookie itself is not passed on', async () => {
  const r = await fetch(w.base + '/api/workspace/hq/me', { headers: { Cookie: 'CF_Authorization=' + token({ email: ADMIN, aud: WS_AUD }) + '; other=secret' } });
  assert.equal((await r.json()).available, true);
  const h = hq.state.tokens.at(-1);
  assert.equal(h.cookie, undefined);
  assert.ok(h['cf-access-jwt-assertion']);
});

test('conversation, history and attachments; one person cannot open another\'s conversation', async () => {
  const up = await read('attachments?name=' + encodeURIComponent('صورة موقع.png'), { method: 'POST', body: new Uint8Array([1, 2, 3]), headers: { 'Content-Type': 'image/png' } });
  assert.equal(up.status, 201);
  assert.deepEqual([up.body.name, up.body.mime, hq.state.uploads[0].size], ['صورة موقع.png', 'image/png', 3]);
  const ref = { r2Key: up.body.r2Key, name: up.body.name, mime: up.body.mime };
  const a = await read('chat', { method: 'POST', body: { text: 'اعطني ملخص', attachments: [ref], externalMessageId: 'x1' } });
  assert.equal(a.status, 200);
  assert.equal(a.body.files[0].versionId, 'ver_1');
  assert.deepEqual(hq.state.chats[0].attachments, [ref]);
  const id = a.body.conversationId;
  assert.equal((await read('conversations/' + id + '/messages')).body.results.length, 2);
  assert.equal((await read('conversations/' + id + '/messages', { email: STAFF })).status, 404);
  assert.equal((await read('conversations', { email: STAFF })).body.results.length, 0);
});

test('files are downloads only', async () => {
  const r = await call('files/ver_1');
  assert.equal(r.status, 200);
  const cd = r.headers.get('Content-Disposition');
  assert.match(cd, /^attachment/);
  assert.equal(decodeURIComponent(cd.split("''")[1]), 'ملخص المشروع.pdf');
  assert.match(r.headers.get('Content-Security-Policy'), /sandbox/);
  assert.equal(await r.text(), '%PDF-test');
});

test('a long task\'s details and the file it returned', async () => {
  const j = (await read('jobs/job_1')).body;
  assert.deepEqual([j.status, j.progress[0].text, j.artifacts[0].id], ['running', 'قرأ جدول الكميات', 'art_1']);
  assert.equal(await (await call('files/job/art_1')).text(), 'DOCX-test');
});

test('the real conversation code answers through the workspace, by rule, without any model', async () => {
  hq.state.real = true;
  const body = { text: 'شنو المهام المفتوحة؟', attachments: [], externalMessageId: 'real-1' };
  const a = await read('chat', { method: 'POST', body });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.match(a.body.reply, /مراجعة جدول الكميات/);
  const b = await read('chat', { method: 'POST', body });
  assert.deepEqual([b.body.duplicate, b.body.reply], [true, a.body.reply]);
  assert.equal((await read('conversations/' + a.body.conversationId + '/messages')).body.results.length, 2);
  assert.equal((await read('conversations/' + a.body.conversationId + '/messages', { email: STAFF })).status, 404);
  assert.equal((await hq.state.db.prepare('SELECT COUNT(*) n FROM costs').bind().first()).n, 0);
  hq.state.real = false;
});

test('approvals and settings follow the brain\'s permissions', async () => {
  const s = (await read('summary')).body;
  assert.equal(s.approvals.length, 1);
  assert.equal((await read('approvals/' + s.approvals[0].id, { method: 'POST', body: { decision: 'approved' }, email: STAFF })).status, 403);
  assert.equal((await read('approvals/' + s.approvals[0].id, { method: 'POST', body: { decision: 'approved' } })).status, 200);
  assert.deepEqual((await read('approvals/' + s.approvals[0].id, { method: 'POST', body: { decision: 'approved' } })).body, { ok: false, error: 'already_decided' });
  assert.equal((await read('settings', { method: 'POST', body: { key: 'quality.mode', value: 'economy' }, email: STAFF })).status, 403);
  assert.equal((await read('settings', { method: 'POST', body: { key: 'quality.mode', value: 'economy' } })).body.values['quality.mode'], 'economy');
});

test('one employee: the real brain takes the role, and names who did the work', async () => {
  hq.state.real = true;
  const say = (body) => read('chat', { method: 'POST', body: { externalMessageId: 'r-' + Math.random(), ...body } });
  assert.equal((await say({ text: 'مرحبا', role: 'nobody' })).status, 400);
  const note = await say({ text: 'سجل ملاحظة: المخزن مغلق يوم الجمعة', role: 'cost_estimator' });
  assert.deepEqual([note.status, note.body.role.name], [200, 'knowledge_manager'], 'the one who did it, not the one asked for');
  const list = (await read('conversations/' + note.body.conversationId + '/messages')).body.results;
  assert.deepEqual(list.map((m) => m.role && m.role.name), [null, 'knowledge_manager']);
  hq.state.real = false;
});

test('costs, skills and system state', async () => {
  const s = (await read('system')).body;
  assert.deepEqual(s.parts.map((p) => p.key), ['ai', 'jobs', 'telegram', 'background', 'backup', 'files']);
  assert.ok(s.costs && Array.isArray(s.costs.people));
  assert.equal((await read('system', { email: STAFF })).body.costs.people, null);
  const list = (await read('skills')).body.results;
  assert.ok(list.length >= 7 && list.every((x) => x.title && x.realRuns === 0));
});

test('research: the list and one record with the result of our check', async () => {
  const [r] = (await read('research', { email: STAFF })).body.results;
  assert.deepEqual([r.jobId, r.state, r.counts.quoteFound, r.counts.notConfirmed], ['job_r', 'checked', 1, 1]);
  assert.deepEqual((await read('research/job_r')).body.statements.map((s) => s.check || s.kind), ['quote_found', 'not_confirmed', 'inference', 'assumption']);
  assert.equal((await read('research/job_none')).status, 404);
});

test('the team: seen by everyone, switched by the owner only', async () => {
  const t = (await read('roles', { email: STAFF })).body;
  assert.equal(t.can_edit, false);
  assert.equal(t.roles.find((r) => r.name === 'cost_estimator').working, true);
  assert.equal((await read('roles/marketing_agent', { method: 'POST', body: { enabled: false }, email: STAFF })).status, 403);
  assert.deepEqual((await read('roles/marketing_agent', { method: 'POST', body: { enabled: false } })).body, { name: 'marketing_agent', enabled: false, ok: true });
  assert.equal((await read('roles/marketing_agent')).body.history[0].type, 'disabled');
});

test('nothing outside the list passes, and changes need the same-site header', async () => {
  const before = hq.state.tokens.length;
  for (const p of ['memory/search?q=x', 'health', 'conversations/..%2F..%2Fmemory/messages', 'chat/x', 'files/a%2Fb']) assert.equal((await call(p)).status, 404, p);
  assert.equal((await read('chat', { method: 'POST', body: { text: 'x' }, headers: { 'X-AB-WS': '0' } })).body.error, 'csrf');
  assert.equal(hq.state.tokens.length, before, 'the brain was never asked');
});

test('dictation returns text, stores nothing, and respects the daily limit', async () => {
  const say = (body, q = '') => read('voice' + q, { method: 'POST', body: new Uint8Array(body), headers: { 'Content-Type': 'audio/webm' } });
  assert.deepEqual((await say(VOICE)).body, { ok: true, text: sttText, uncertain: false });
  assert.equal((await say(LONG)).body.error, 'voice_long');
  assert.equal((await say(Buffer.from('not a recording'))).body.error, 'voice_format');
  sttText = 'اشتركوا في القناة';
  assert.equal((await say(VOICE)).body.error, 'stt_empty', 'words Whisper makes up from silence are never offered');
  const rows = JSON.parse(w.sql("SELECT (SELECT COUNT(*) FROM ws_voice_transcripts) t, (SELECT COUNT(*) FROM ws_ai_usage WHERE kind = 'stt' AND actor = '" + ADMIN + "') u"))[0].results[0];
  assert.deepEqual(rows, { t: 0, u: 2 });
  w.sql("UPDATE ws_ai_usage SET input_tokens = 59000 WHERE kind = 'stt'");
  assert.equal((await say(VOICE)).body.error, 'stt_limit');
});

test('a person the brain does not know gets nothing from any request, and a request without the page\'s mark is refused', async () => {
  const requests = [['POST', 'chat'], ['POST', 'attachments?name=a.txt'], ['GET', 'conversations'], ['GET', 'conversations/cnv_1/messages'], ['GET', 'summary'], ['POST', 'approvals/apr_1'],
    ['POST', 'jobs/job_1/cancel'], ['GET', 'jobs/job_1'], ['GET', 'files/job/art_1'], ['GET', 'research'], ['GET', 'research/job_r'], ['GET', 'roles'], ['GET', 'roles/cost_estimator'],
    ['POST', 'roles/cost_estimator'], ['GET', 'system'], ['GET', 'skills'], ['GET', 'settings'], ['POST', 'settings'], ['GET', 'files/ver_1'], ['POST', 'tasks/tsk_1/updates']];
  const listed = readFileSync(new URL('../../src/api/workspace-hq.js', import.meta.url), 'utf8').match(/^ {2}\['(GET|POST)'/gm).length;
  assert.equal(requests.length, listed, 'every request on the list is tried here');
  const before = hq.state.chats.length + hq.state.uploads.length;
  for (const [method, path] of requests) {
    const body = method === 'POST' ? {} : undefined;
    assert.deepEqual(await read(path, { method, body, email: 'other@example.com' }), { status: 403, body: { ok: false, error: 'hq_no_access' } }, method + ' ' + path);
    if (method === 'POST') assert.deepEqual(await read(path, { method, body, headers: { 'X-AB-WS': '' } }), { status: 403, body: { ok: false, error: 'csrf' } }, path);
  }
  assert.deepEqual((await read('chat', { method: 'POST', body: {}, headers: { Origin: 'https://evil.example' } })).body, { ok: false, error: 'csrf' });
  assert.equal(hq.state.chats.length + hq.state.uploads.length, before);
});

test('only listed addresses and methods reach the brain', async () => {
  const seen = hq.state.tokens.length;
  for (const [method, path] of [['GET', 'chat'], ['DELETE', 'jobs/job_1'], ['PUT', 'settings'], ['GET', 'identities'], ['POST', 'jobs'], ['GET', 'files/..%2f..%2fapi%2fme'], ['GET', 'files/%2e%2e/x'], ['GET', 'jobs/job_1%0a'], ['GET', 'summary/'], ['GET', 'files/' + 'a'.repeat(81)]]) {
    assert.equal((await call(path, { method })).status, 404, method + ' ' + path);
  }
  assert.equal(hq.state.tokens.length, seen);
  // the address of a listed request is rebuilt: what the caller adds to it is dropped
  await call('summary?as=usr_owner');
  assert.equal(hq.state.tokens.length, seen + 1);
});

test('a body without a stated size, or too big for a message, stops at the door', async () => {
  const stream = () => new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1])); c.close(); } });
  const headers = { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }), 'X-AB-WS': '1' };
  const uploads = hq.state.uploads.length;
  const r = await fetch(w.base + '/api/workspace/hq/attachments?name=a.bin', { method: 'POST', headers, body: stream(), duplex: 'half' });
  assert.deepEqual([r.status, (await r.json()).error, hq.state.uploads.length], [411, 'no_size', uploads]);
  const chats = hq.state.chats.length;
  assert.equal((await read('chat', { method: 'POST', body: { text: 'أ'.repeat(600000) } })).status, 413);
  assert.equal(hq.state.chats.length, chats);
});

test('a downloaded file cannot hide its real ending behind direction marks', async () => {
  await hq.state.db.prepare("INSERT INTO exec_artifacts (id, job_id, remote_id, name, r2_key, bytes, sha256, created_at) VALUES ('art_bidi', 'job_1', 'r9', ?, 'docs/2', 9, 'y', '2026-01-01T00:00:00Z')").bind('عرض\u202Efdp.exe').run();
  const cd = (await call('files/job/art_bidi')).headers.get('Content-Disposition');
  assert.equal(decodeURIComponent(cd.split("''")[1]), 'عرض_fdp.exe');
});

test('a website request reaches the brain after it is saved, without its file; a brain that fails changes nothing for the visitor', async () => {
  const post = (fd, n) => fetch(w.base + '/api/requests', { method: 'POST', body: fd, headers: { 'CF-Connecting-IP': '198.51.100.' + n } });
  const until = async (n) => { for (let i = 0; i < 50 && hq.state.intake.length < n; i++) await new Promise((r) => setTimeout(r, 100)); };
  const good = await post(requestForm({ idem: 'intake-0001' }, [{ name: 'secret-plan.pdf', bytes: PDF, type: 'application/pdf' }]), 1);
  const { ref } = await good.json();
  await until(1);
  const sent = hq.state.intake[0];
  assert.deepEqual(Object.keys(sent).sort(), ['contact', 'id', 'name', 'services', 'text']);
  assert.equal(sent.id, ref);
  assert.ok(!JSON.stringify(sent).includes('secret-plan'), 'no attachment, not even its name');
  assert.ok(await hq.state.db.prepare('SELECT id FROM opportunities WHERE source_ref = ?').bind(ref).first());
  // the same send again: the same answer, and nothing new for the brain
  assert.equal((await (await post(requestForm({ idem: 'intake-0001' }), 1)).json()).ref, ref);
  // refused by the form: the brain never hears of it
  assert.equal((await post(requestForm({ details: 'short' }), 2)).status, 422);
  hq.state.intakeDown = true;
  const bad = await post(requestForm(), 3), answer = await bad.json();
  assert.deepEqual([bad.status, Object.keys(answer), answer.ok], [201, ['ok', 'ref'], true]);
  await until(3);
  hq.state.intakeDown = false;
  assert.deepEqual(hq.state.intake.slice(1).map((r) => r.id), [answer.ref, answer.ref], 'tried twice, nothing else was sent');
});

test('when the brain is down only its own pages say so', async () => {
  hq.close();
  const r = await read('summary');
  assert.deepEqual(r, { status: 502, body: { ok: false, error: 'hq_unavailable' } });
  assert.equal((await fetch(w.base + '/api/workspace/overview', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }) } })).status, 200);
});

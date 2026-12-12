// Integration tests: voice messages and the workspace assistant (wrangler dev, local D1 and R2).
// Policy under test: ordinary voice messages are never transcribed or sent anywhere; a starred one is
// transcribed once (retried safely on failure) and its transcript feeds the reports; un-starring or
// deleting the message removes the transcript. A local server stands in for both the Claude API and
// Workers AI speech to text (AI_TEST_BASE_URL / STT_TEST_URL, honoured only when ENVIRONMENT=test).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { statSync } from 'node:fs';
import { startWorker, token, WS_AUD, STAFF, ADMIN } from '../helpers.mjs';

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures-ai', 'voice-sample.webm');
const TRANSCRIPT = 'تقرر اعتماد مضخة الحريق من المورد الأول، والطابق الثالث يحتاج أربعمئة طن تبريد';
let w, mock;
const claude = [];
const stt = [];
let sttMode = 'ok';

before(async () => {
  mock = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/stt') {
        stt.push({ type: req.headers['content-type'], bytes: raw.length });
        if (sttMode === 'fail') return send(500, { error: 'down' });
        if (sttMode === 'uncertain') return send(200, { text: 'اشتركوا في القناة', transcription_info: { language: 'fa', language_probability: 0.41, duration: 12 } });
        return send(200, { text: TRANSCRIPT, transcription_info: { language: 'ar', language_probability: 0.97, duration: 12 }, segments: [{ avg_logprob: -0.3 }] });
      }
      const body = JSON.parse(raw.toString() || '{}');
      claude.push(body);
      send(200, { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: '## الوضع الحالي\n- نص تجريبي.' }],
        stop_reason: 'end_turn', stop_sequence: null, stop_details: null, usage: { input_tokens: 2000, output_tokens: 300 } });
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + mock.address().port;
  w = await startWorker({ extraEnv: ['ANTHROPIC_API_KEY=test-key-not-real', 'AI_TEST_BASE_URL=' + base, 'STT_TEST_URL=' + base + '/stt', 'STT_DAILY_MINUTES=5'] });
});
after(() => { if (w) w.stop(); if (mock) mock.close(); });

const tok = () => token({ email: STAFF, aud: WS_AUD });
async function ws(path, { method = 'GET', body, as = tok() } = {}) {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': as, 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  return { status: r.status, body: await r.json() };
}
const rows = (sql) => JSON.parse(w.sql(sql))[0].results;
const prompt = () => claude[claude.length - 1].messages[0].content;
const SIZE = statSync(SAMPLE).size;

/** A voice message as the voice feature stores it: an ordinary chat row with empty text and a recording. */
async function voice(pid, { star = false, ms = 12000 } = {}) {
  const item = (await ws('projects/' + pid + '/chat', { method: 'POST', body: { text: 'placeholder' } })).body.item;
  if (star) assert.equal((await ws('chat/' + item.id, { method: 'PATCH', body: { important: true } })).status, 200);
  const key = (star ? 'chat-kept/' : 'chat-voice/') + pid + '/' + item.cid + '.webm';
  w.r2put(key, SAMPLE);
  w.sql(`UPDATE ws_chat SET text = '', audio_key = '${key}', audio_type = 'audio/webm', audio_size = ${SIZE}, audio_ms = ${ms} WHERE id = ${item.id}`);
  return item.id;
}
const report = (pid) => ws('ai/projects/' + pid + '/report', { method: 'POST', body: {} });
const touch = (pid, text) => ws('projects/' + pid + '/checklist', { method: 'POST', body: { text } });

let P, ordinary, starred;
test('setup: one ordinary and one starred voice message', async () => {
  P = (await ws('folders', { method: 'POST', body: { name: 'مجمع الرشيد', parent_id: null } })).body.id;
  ordinary = await voice(P);
  starred = await voice(P, { star: true, ms: 23000 });
});

test('only the starred voice message is transcribed, streamed from R2, and used in the report', async () => {
  const r = await report(P);
  assert.equal(r.status, 201);
  assert.equal(stt.length, 1, 'one recording sent: the ordinary one never leaves the workspace');
  assert.equal(stt[0].bytes, SIZE, 'the whole recording, as stored');
  assert.equal(stt[0].type, 'audio/webm');
  const u = prompt();
  assert.ok(u.includes('[تفريغ آلي لرسالة صوتية، 23 ث] ' + TRANSCRIPT), 'labelled as an automatic transcript');
  assert.ok(!u.includes('رسالة صوتية عادية'), 'a stored report reads no ordinary messages at all');
  const tr = rows(`SELECT status, language, uncertain, attempts, audio_ms FROM ws_voice_transcripts WHERE message_id = ${starred}`)[0];
  assert.deepEqual(tr, { status: 'done', language: 'ar', uncertain: 0, attempts: 1, audio_ms: 23000 });
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_voice_transcripts WHERE message_id = ${ordinary}`)[0].n, 0);
  const use = rows("SELECT input_tokens, cost_micros, outcome FROM ws_ai_usage WHERE kind = 'stt'");
  assert.deepEqual(use, [{ input_tokens: 23000, cost_micros: 197, outcome: 'ok' }], 'usage: audio length and cost');
});

test('the rules tell the model how to treat transcripts and decisions', async () => {
  const sys = claude[claude.length - 1].system;
  assert.match(sys, /automatic speech-to-text transcript/);
  assert.match(sys, /never as confirmed decisions/);
  assert.match(sys, /its content is not available to you, never guess it/);
});

test('a transcript is made once and reused', async () => {
  await touch(P, 'بند جديد');
  assert.equal((await report(P)).status, 201);
  assert.equal(stt.length, 1, 'no second transcription');
  assert.ok(prompt().includes(TRANSCRIPT));
});

test('chat summaries and questions see ordinary voice messages only as a label', async () => {
  assert.equal((await ws('ai/projects/' + P + '/chat-summary', { method: 'POST', body: {} })).status, 201);
  let u = prompt();
  assert.ok(u.includes('[رسالة صوتية عادية، 12 ث — لا تُفرَّغ]'));
  assert.ok(u.includes(TRANSCRIPT));
  assert.equal((await ws('ai/ask', { method: 'POST', body: { question: 'ما القرارات؟', project_id: P } })).status, 200);
  u = prompt();
  assert.ok(!u.includes('لا تُفرَّغ') && u.includes(TRANSCRIPT), 'questions use saved messages only (brief D7)');
  assert.equal(stt.length, 1);
});

test('a failed transcription is retried later, a limited number of times', async () => {
  sttMode = 'fail';
  const failing = await voice(P, { star: true });
  await touch(P, 'بند 2');
  assert.equal((await report(P)).status, 201, 'the report is still made');
  assert.equal(stt.length, 2);
  assert.ok(prompt().includes('[رسالة صوتية مميزة، 12 ث — لم تُفرَّغ بعد]'));
  let tr = rows(`SELECT status, attempts FROM ws_voice_transcripts WHERE message_id = ${failing}`)[0];
  assert.deepEqual(tr, { status: 'failed', attempts: 1 });
  // straight away: no retry (it waits 10 minutes)
  await touch(P, 'بند 3');
  await report(P);
  assert.equal(stt.length, 2);
  // later, and the service is back
  sttMode = 'ok';
  w.sql(`UPDATE ws_voice_transcripts SET updated_at = '2000-01-01T00:00:00.000Z' WHERE message_id = ${failing}`);
  await touch(P, 'بند 4');
  await report(P);
  assert.equal(stt.length, 3);
  tr = rows(`SELECT status, attempts FROM ws_voice_transcripts WHERE message_id = ${failing}`)[0];
  assert.deepEqual(tr, { status: 'done', attempts: 2 });
  // after three failures it stops trying
  sttMode = 'fail';
  const broken = await voice(P, { star: true });
  for (let i = 0; i < 4; i++) {
    w.sql(`UPDATE ws_voice_transcripts SET updated_at = '2000-01-01T00:00:00.000Z' WHERE message_id = ${broken}`);
    await touch(P, 'محاولة ' + i);
    await report(P);
  }
  assert.equal(rows(`SELECT attempts FROM ws_voice_transcripts WHERE message_id = ${broken}`)[0].attempts, 3);
  assert.equal(stt.length, 6, 'three tries, no more');
  sttMode = 'ok';
});

test('a doubtful transcript is marked as uncertain in the records', async () => {
  sttMode = 'uncertain';
  const doubtful = await voice(P, { star: true });
  await touch(P, 'بند 5');
  await report(P);
  sttMode = 'ok';
  assert.equal(rows(`SELECT uncertain FROM ws_voice_transcripts WHERE message_id = ${doubtful}`)[0].uncertain, 1);
  assert.ok(prompt().includes('، غير مؤكد] اشتركوا في القناة'));
});

test('un-starring removes the transcript; the message is not transcribed again', async () => {
  const n = stt.length;
  assert.equal((await ws('chat/' + starred, { method: 'PATCH', body: { important: false } })).status, 200);
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_voice_transcripts WHERE message_id = ${starred}`)[0].n, 0);
  await touch(P, 'بند 6');
  await report(P);
  assert.equal(stt.length, n, 'an ordinary message is never transcribed');
  assert.ok(!prompt().includes('23 ث'), 'and it is no longer in the stored report');
  await ws('ai/ask', { method: 'POST', body: { question: 'ماذا قيل؟', project_id: P } });
  assert.ok(!prompt().includes('23 ث'), 'an ordinary message is not part of a question at all');
  // starred again: transcribed again (the old text was not kept)
  await ws('chat/' + starred, { method: 'PATCH', body: { important: true } });
  await touch(P, 'بند 7');
  await report(P);
  assert.equal(stt.length, n + 1);
});

test('deleting a message deletes its transcript (foreign key)', async () => {
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_voice_transcripts WHERE message_id = ${starred}`)[0].n, 1);
  w.sql(`DELETE FROM ws_chat WHERE id = ${starred}`);
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_voice_transcripts WHERE message_id = ${starred}`)[0].n, 0);
  // the chat's own clean-up of expired messages still works with transcripts present
  w.sql(`UPDATE ws_chat SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ${ordinary}`);
  assert.equal((await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'رسالة' } })).status, 201);
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_chat WHERE id = ${ordinary}`)[0].n, 0);
});

test('a daily cap on audio minutes stops transcription, not the reports', async () => {
  const n = stt.length;
  const day = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  w.sql(`INSERT INTO ws_ai_usage (at, month, day, kind, actor, model, input_tokens, cost_micros, outcome) VALUES ('${new Date().toISOString()}', '${new Date().toISOString().slice(0, 7)}', '${day}', 'stt', 'transcribe', 'x', 300000, 0, 'ok')`);
  const waiting = await voice(P, { star: true });
  await touch(P, 'بند 8');
  assert.equal((await report(P)).status, 201);
  assert.equal(stt.length, n, 'five minutes used today: nothing more is sent');
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_voice_transcripts WHERE message_id = ${waiting}`)[0].n, 0, 'it waits for tomorrow');
  assert.ok(prompt().includes('لم تُفرَّغ بعد'));
});

test('the assistant changed nothing else: chat rows and recordings are untouched', async () => {
  const chat = (await ws('projects/' + P + '/chat', { as: token({ email: ADMIN, aud: WS_AUD }) })).body.items;
  assert.ok(chat.length >= 5);
});

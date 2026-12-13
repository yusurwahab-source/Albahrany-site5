// Integration tests for the Workspace V2 final review (Phase 6): privacy and data-integrity rules from the
// brief that the earlier phases missed. A local server stands in for the Claude API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w, mock;
let reply = '## الملخص\n- لا شيء.';
before(async () => {
  mock = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: typeof reply === 'function' ? reply(body) : reply }],
        stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 } }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  w = await startWorker({ extraEnv: ['ANTHROPIC_API_KEY=test-key-not-real', 'AI_TEST_BASE_URL=http://127.0.0.1:' + mock.address().port, 'MEMORY_APPROVER_EMAILS=' + ADMIN] });
});
after(() => { if (w) w.stop(); if (mock) mock.close(); });

const OTHER = 'colleague@example.com';
const tok = (email) => token({ email, aud: WS_AUD });
async function ws(path, { method = 'GET', body, as = STAFF } = {}) {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok(as), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  return { status: r.status, body: await r.json() };
}
const rows = (sql) => JSON.parse(w.sql(sql))[0].results;
const iso = (days) => new Date(Date.now() + days * 864e5).toISOString();

let P;
test('setup', async () => {
  P = (await ws('folders', { method: 'POST', body: { name: 'مشروع المراجعة النهائية', parent_id: null } })).body.id;
  assert.ok(P);
});

test('a memory draft from a suggestion stays «غير مؤكد» and is never approved in the same step; un-saving its message clears what Maha restated', async () => {
  const m = (await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'تقرر اعتماد لوحات تحكم سيمنز للمشروع' } })).body.item;
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: true } });
  reply = () => JSON.stringify({ events: [], memory: [
    { message_id: m.id, title: 'اعتماد لوحات تحكم سيمنز', type: 'decision', body: 'تقرر اعتماد لوحات تحكم سيمنز.' },
    { message_id: m.id, title: 'قرار ثانٍ عن اللوحات', type: 'decision', body: 'نص مقترح ثانٍ.' }] });
  assert.equal((await ws('ai/suggestions/run', { method: 'POST', body: {}, as: ADMIN })).body.created, 2);
  const [s1, s2] = (await ws('ai/suggestions')).body.suggestions.sort((a, b) => a.id - b.id);
  // an approver ticks direct approval and «confirmed»: the server keeps it a pending, uncertain version
  const r = await ws('memory', { method: 'POST', as: ADMIN, body: { scope: 'project', project_id: P, type: 'decision', title: s1.proposal.title, body: s1.proposal.body,
    certainty: 'confirmed', storage: 'github', approve: true, source_ref: 'ai:' + s1.id } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'pending');
  const v = rows(`SELECT v.certainty, v.status, r.current_version FROM mem_versions v JOIN mem_records r ON r.id = v.record_id WHERE r.uid = '${r.body.uid}'`)[0];
  assert.deepEqual([v.certainty, v.status, v.current_version], ['uncertain', 'pending', null]);
  assert.equal((await ws('memory/' + r.body.uid)).body.source.kept, true);
  await ws('ai/suggestions/' + s2.id + '/dismiss', { method: 'POST', body: {} });
  // un-saving the message: every suggestion from it goes (accepted and dismissed too), the record says its source is gone
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: false } });
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_ai_suggestions WHERE message_id = ${m.id}`)[0].n, 0);
  assert.equal((await ws('memory/' + r.body.uid)).body.source.kept, false);
});

test('deleting a workspace-only record for real: its replacement link is undone and its titles leave the activity log', async () => {
  const rec = (b) => ws('memory', { method: 'POST', as: ADMIN, body: { scope: 'project', project_id: P, type: 'specification', certainty: 'confirmed', storage: 'workspace', approve: true, ...b } });
  const oldUid = (await rec({ title: 'رقم هاتف المورد القديم', body: 'نص خاص قديم.' })).body.uid;
  const newUid = (await rec({ title: 'رقم هاتف المورد الجديد SECRETTITLE', body: 'نص خاص جديد.', supersedes: oldUid })).body.uid;
  assert.equal(rows(`SELECT status FROM mem_records WHERE uid = '${oldUid}'`)[0].status, 'superseded');
  assert.ok(rows(`SELECT COUNT(*) n FROM audit_log WHERE detail LIKE '%SECRETTITLE%'`)[0].n > 0);
  assert.equal((await ws('memory/' + newUid, { method: 'DELETE', as: ADMIN })).status, 200);
  const old = rows(`SELECT status, superseded_by FROM mem_records WHERE uid = '${oldUid}'`)[0];
  assert.deepEqual([old.status, old.superseded_by], ['active', null], 'the replaced record is current again');
  assert.equal(rows(`SELECT COUNT(*) n FROM audit_log WHERE detail LIKE '%SECRETTITLE%'`)[0].n, 0);
  assert.ok(rows(`SELECT COUNT(*) n FROM audit_log WHERE action LIKE '%mem-delete' AND target = 'mem:${newUid}'`)[0].n === 1, 'who deleted it, and when, stays');
});

test('a draft is its author\'s: others do not see its text in the record history', async () => {
  const uid = (await ws('memory', { method: 'POST', as: ADMIN, body: { scope: 'company', type: 'policy', title: 'سياسة المراجعة', body: 'النص المعتمد.', certainty: 'decision', storage: 'workspace', approve: true } })).body.uid;
  assert.equal((await ws('memory/' + uid + '/versions', { method: 'POST', body: { title: 'سياسة المراجعة', body: 'مسودة DRAFTTEXT', certainty: 'decision', draft: true } })).status, 201);
  assert.ok((await ws('memory/' + uid)).body.versions.some((v) => v.body.includes('DRAFTTEXT')), 'the author sees it');
  assert.ok(!(await ws('memory/' + uid, { as: OTHER })).body.versions.some((v) => v.body.includes('DRAFTTEXT')), 'a colleague does not');
});

test('a kept chat summary is deleted only by whoever kept it, or an administrator', async () => {
  await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'رسالة عادية للملخص' } });
  reply = '## الملخص\n- رسالة واحدة.';
  const s = (await ws('ai/projects/' + P + '/chat-summary', { method: 'POST', body: {} })).body;
  const id = (s.summary || s.report).id;
  assert.equal((await ws('ai/reports/' + id + '/keep', { method: 'POST', body: {} })).status, 200);
  const r = await ws('ai/reports/' + id, { method: 'DELETE', as: OTHER });
  assert.deepEqual([r.status, r.body.error], [403, 'kept_by_other']);
  assert.equal((await ws('ai/reports/' + id, { method: 'DELETE', as: ADMIN })).status, 200);
});

test('Home lists the next seven days after today, not later', async () => {
  const add = (title, days) => w.sql(`INSERT INTO ws_events (title, category, project_id, all_day, start_at, end_at, span_start, span_end, status, source, created_at, created_by, updated_at, updated_by)
    VALUES ('${title}', 'meeting', ${P}, 0, '${iso(days)}', '${iso(days + 0.04)}', '${iso(days)}', '${iso(days + 0.04)}', 'active', 'manual', '${iso(0)}', '${STAFF}', '${iso(0)}', '${STAFF}')`);
  add('اجتماع بعد ثلاثة أيام', 3);
  add('اجتماع بعد عشرين يومًا', 20);
  const week = (await ws('overview')).body.agenda.week.map((e) => e.title);
  assert.ok(week.includes('اجتماع بعد ثلاثة أيام'));
  assert.ok(!week.includes('اجتماع بعد عشرين يومًا'));
});

test('dismissing a suggestion and a manual run are in the activity log', async () => {
  assert.ok(rows("SELECT COUNT(*) n FROM audit_log WHERE action LIKE '%ai-suggestion-dismiss'")[0].n >= 1);
  assert.ok(rows("SELECT COUNT(*) n FROM audit_log WHERE action LIKE '%ai-suggestions-run'")[0].n >= 1);
});

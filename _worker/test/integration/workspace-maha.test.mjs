// Integration tests for Maha's Phase 5 behaviour (brief D6, D7, D2b): questions send a selection (the
// approved memory records and approved file cards that match, the agenda for the period, a compact
// summary), references become links only for what was sent, agenda deadlines that passed are an
// alert, and suggestions from saved messages wait for a person. A local server stands in for the
// Claude API and answers as each test asks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w, mock;
const calls = [];
let reply = 'لا توجد معلومة معتمدة.';
before(async () => {
  mock = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      calls.push(body);
      const text = typeof reply === 'function' ? reply(body) : reply;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }],
        stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 2000, output_tokens: 300 } }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  w = await startWorker({ extraEnv: ['ANTHROPIC_API_KEY=test-key-not-real', 'AI_TEST_BASE_URL=http://127.0.0.1:' + mock.address().port,
    'AI_USER_DAILY_LIMIT=50', 'AI_MONTHLY_BUDGET_USD=10', 'MEMORY_APPROVER_EMAILS=' + ADMIN] });
});
after(() => { if (w) w.stop(); if (mock) mock.close(); });

const staffTok = () => token({ email: STAFF, aud: WS_AUD });
const ownerTok = () => token({ email: ADMIN, aud: WS_AUD });
async function ws(path, { method = 'GET', body, tok = staffTok() } = {}) {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok, 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  return { status: r.status, body: await r.json() };
}
const rows = (sql) => JSON.parse(w.sql(sql))[0].results;
const prompt = () => calls[calls.length - 1].messages[0].content;
const iso = (days) => new Date(Date.now() + days * 864e5).toISOString();

let P, Q, oldUid, newUid, policyUid, okFile, hiddenFile, savedId;
test('setup: projects, memory records (one superseded), files (one approved for Maha), agenda', async () => {
  P = (await ws('folders', { method: 'POST', body: { name: 'مستشفى النور', parent_id: null } })).body.id;
  Q = (await ws('folders', { method: 'POST', body: { name: 'برج الرافدين', parent_id: null } })).body.id;
  const rec = (b) => ws('memory', { method: 'POST', tok: ownerTok(), body: { storage: 'github', certainty: 'confirmed', approve: true, confirm_scan: true, ...b } });
  oldUid = (await rec({ scope: 'project', project_id: P, type: 'specification', title: 'مواصفة مضخات المياه المبردة', body: 'مضختان عاملتان وواحدة احتياط.' })).body.uid;
  const r2 = await rec({ scope: 'project', project_id: P, type: 'specification', title: 'مواصفة مضخات المياه المبردة المعدلة', body: 'ثلاث مضخات عاملة وواحدة احتياط بمحركات IE3.', supersedes: oldUid });
  assert.equal(r2.status, 201, JSON.stringify(r2.body));
  newUid = r2.body.uid;
  policyUid = (await rec({ scope: 'company', type: 'policy', title: 'سياسة فترة الضمان على منظومات التبريد', body: 'سنتان من الاستلام الابتدائي.' })).body.uid;
  await rec({ scope: 'project', project_id: Q, type: 'price', title: 'سعر مضخات برج الرافدين', body: 'عرض آخر لا يخص مستشفى النور.' });
  // approved but «في مساحة العمل فقط»: never sent to Maha
  await rec({ scope: 'project', project_id: P, type: 'specification', storage: 'workspace', title: 'مواصفة مضخات خاصة WSONLY1', body: 'سجل خاص بالمضخات.' });
  // not approved: a pending record and a draft (proposed by staff), and a pending new version of the current spec
  await ws('memory', { method: 'POST', body: { scope: 'project', project_id: P, type: 'specification', title: 'مواصفة مضخات مقترحة PENDING1', body: 'مضخات مقترحة.', certainty: 'uncertain', storage: 'workspace' } });
  await ws('memory', { method: 'POST', body: { scope: 'project', project_id: P, type: 'specification', title: 'مواصفة مضخات مسودة DRAFT1', body: 'مضخات مسودة.', certainty: 'uncertain', storage: 'workspace', draft: true } });
  assert.equal(rows(`SELECT status FROM mem_records WHERE uid = '${oldUid}'`)[0].status, 'superseded');
  // files: rows only (Maha sees cards, never contents)
  const sub = (await ws('folders', { method: 'POST', body: { name: 'العروض', parent_id: P } })).body.id;
  w.sql(`INSERT INTO ws_files (folder_id, name, size, type, r2_key, created_at, created_by, category, description, ai_ok, ai_ok_by, ai_ok_at) VALUES
    (${sub}, 'عرض سعر المضخات النهائي.pdf', 100, 'application/pdf', 'test/a', '${iso(-2)}', '${STAFF}', 'quotation', 'عرض المورد مع ضمان سنتين', 1, '${STAFF}', '${iso(-2)}'),
    (${sub}, 'عرض سعر المضخات السري.pdf', 100, 'application/pdf', 'test/b', '${iso(-2)}', '${STAFF}', 'quotation', 'غير معتمد', 0, NULL, NULL)`);
  [okFile, hiddenFile] = rows("SELECT id FROM ws_files ORDER BY id").map((x) => x.id);
  w.sql(`INSERT INTO ws_files (folder_id, name, size, type, r2_key, created_at, created_by, category, ai_ok, ai_ok_by, ai_ok_at, deleted_at, deleted_by)
    VALUES (${sub}, 'عرض سعر المضخات المحذوف.pdf', 100, 'application/pdf', 'test/c', '${iso(-2)}', '${STAFF}', 'quotation', 1, '${STAFF}', '${iso(-2)}', '${iso(-1)}', '${STAFF}')`);
  // agenda: a deadline whose date passed three days ago, and a meeting tomorrow
  w.sql(`INSERT INTO ws_events (title, category, project_id, all_day, start_date, end_date, span_start, span_end, status, source, created_at, created_by, updated_at, updated_by)
    VALUES ('تسليم مخططات المضخات', 'deadline', ${P}, 1, '${iso(-3).slice(0, 10)}', '${iso(-2).slice(0, 10)}', '${iso(-3.2)}', '${iso(-2.2)}', 'active', 'manual', '${iso(-9)}', '${STAFF}', '${iso(-9)}', '${STAFF}'),
    ('اجتماع مع الاستشاري', 'meeting', ${P}, 0, NULL, NULL, '${iso(1)}', '${iso(1.05)}', 'active', 'manual', '${iso(-1)}', '${STAFF}', '${iso(-1)}', '${STAFF}')`);
  w.sql(`UPDATE ws_events SET start_at = span_start, end_at = span_end WHERE all_day = 0`);
  savedId = (await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'تقرر اعتماد المورد الجديد للمضخات' } })).body.item.id;
  await ws('chat/' + savedId, { method: 'PATCH', body: { important: true } });
  await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'رسالة عادية عن المضخات 5521' } });
});

test('a project question sends the matching memory (current and superseded, marked), approved file cards only, the agenda and a summary', async () => {
  reply = `المواصفة الحالية ثلاث مضخات [سجل:${newUid}] واستُبدلت السابقة [سجل:${oldUid}]. العرض: [ملف:${okFile}] و[ملف:${hiddenFile}] وسجل مختلق [سجل:01ZZZZZZZZZZZZZZZZZZZZZZZZ].`;
  const r = await ws('ai/ask', { method: 'POST', body: { question: 'ما المواصفة المعتمدة لمضخات المياه المبردة؟ وأين عرض السعر؟', project_id: P } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const u = prompt();
  assert.ok(u.includes(`uid="${newUid}" status="active"`), 'the current record');
  assert.ok(u.includes(`uid="${oldUid}" status="superseded"`) && u.includes(`superseded_by="${newUid}"`), 'the old one, marked as replaced');
  assert.ok(!u.includes('سعر مضخات برج الرافدين'), 'another project\'s records stay out of a project question');
  assert.ok(u.includes('عرض سعر المضخات النهائي.pdf') && u.includes(`<file id="${okFile}"`), 'an approved file card');
  assert.ok(!u.includes('السري'), 'a file not approved for Maha never reaches the prompt');
  assert.ok(!u.includes('المحذوف'), 'nor a deleted one');
  assert.ok(!u.includes('WSONLY1'), 'a workspace-only record never reaches the prompt');
  assert.ok(!u.includes('PENDING1') && !u.includes('DRAFT1') && !u.includes('مضخات مقترحة'), 'unapproved records never reach the prompt');
  assert.ok(u.includes('اجتماع مع الاستشاري') && u.includes('its date has passed'), 'the agenda, with a passed deadline marked');
  assert.ok(u.includes('تقرر اعتماد المورد الجديد') && !u.includes('5521'), 'saved messages yes, ordinary chat no');
  // references: only what was sent; anything else is removed from the answer
  assert.deepEqual(r.body.refs.records.map((x) => x.uid), [newUid, oldUid]);
  assert.equal(r.body.refs.records[1].status, 'superseded');
  assert.deepEqual(r.body.refs.files.map((x) => x.id), [okFile]);
  assert.ok(!r.body.answer.includes(`[ملف:${hiddenFile}]`) && !r.body.answer.includes("01ZZZ") && r.body.answer.includes(`[ملف:${okFile}]`));
  assert.match(calls[calls.length - 1].system, /ست مها/);
});

test('a company question finds company knowledge; nothing matching sends an empty memory block', async () => {
  reply = 'سنتان [سجل:' + policyUid + '].';
  let r = await ws('ai/ask', { method: 'POST', body: { question: 'ما سياسة الضمان على منظومات التبريد؟' } });
  assert.equal(r.status, 200);
  assert.ok(prompt().includes(`uid="${policyUid}"`));
  assert.deepEqual(r.body.refs.records.map((x) => x.uid), [policyUid]);
  reply = 'لا توجد معلومة معتمدة.';
  r = await ws('ai/ask', { method: 'POST', body: { question: 'ما رقم هاتف مدير المصاعد؟' } });
  assert.ok(prompt().includes('(no approved memory record matches this question)'));
  assert.deepEqual(r.body.refs, { records: [], files: [] });
});

test('a question about the coming days still shows deadlines whose date passed', async () => {
  await ws('ai/ask', { method: 'POST', body: { question: 'ما المواعيد غدًا؟', project_id: P } });
  const u = prompt();
  assert.ok(u.includes('اجتماع مع الاستشاري'), 'tomorrow');
  assert.ok(u.includes('تسليم مخططات المضخات') && u.includes('its date has passed'), 'and the passed deadline');
});

test('withdrawing a file from Maha removes it from the next question', async () => {
  w.sql(`UPDATE ws_files SET ai_ok = 0 WHERE id = ${okFile}`);
  await ws('ai/ask', { method: 'POST', body: { question: 'أين عرض سعر المضخات؟', project_id: P } });
  assert.ok(!prompt().includes('عرض سعر المضخات النهائي.pdf'));
  w.sql(`UPDATE ws_files SET ai_ok = 1 WHERE id = ${okFile}`);
});

test('an agenda deadline whose date passed is an alert (no AI call)', async () => {
  const n = calls.length;
  const r = await ws('ai');
  const a = r.body.alerts.find((x) => x.type === 'deadline_passed' && x.project_id === P);
  assert.ok(a, JSON.stringify(r.body.alerts));
  assert.deepEqual(a.items, ['تسليم مخططات المضخات']);
  assert.equal(calls.length, n);
});

let evSugg, memSugg;
test('suggestions: only saved messages, one call, checked proposals, considered once', async () => {
  const dated = (await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'الاجتماع مع المالك يوم الخميس الساعة 10:00' } })).body.item;
  await ws('chat/' + dated.id, { method: 'PATCH', body: { important: true } });
  const ordinary = (await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'موعد عادي غدا 7788' } })).body.item;
  reply = () => JSON.stringify({
    events: [{ message_id: dated.id, title: 'اجتماع مع المالك', category: 'meeting', date: iso(4).slice(0, 10), time: '10:00' },
      { message_id: ordinary.id, title: 'من رسالة عادية', category: 'meeting', date: iso(1).slice(0, 10), time: null },
      { message_id: dated.id, title: 'تاريخ مستحيل', category: 'meeting', date: '2001-01-01', time: null }],
    memory: [{ message_id: savedId, title: 'اعتماد المورد الجديد للمضخات', type: 'decision', body: 'حسب رسالة: تقرر اعتماد المورد الجديد للمضخات.' },
      { message_id: savedId, title: 'نوع غير صالح', type: 'policy', body: 'x x x' }],
  });
  assert.equal((await ws('ai/suggestions/run', { method: 'POST', body: {} })).status, 403, 'administrators only (the schedule runs it daily)');
  const n = calls.length;
  const r = await ws('ai/suggestions/run', { method: 'POST', body: {}, tok: ownerTok() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(calls.length, n + 1, 'one call');
  const u = prompt();
  assert.ok(u.includes('الاجتماع مع المالك') && u.includes('تقرر اعتماد المورد'), 'saved messages with a date or a decision');
  assert.ok(!u.includes('7788'), 'ordinary messages are never used');
  assert.equal(r.body.created, 2, 'the proposals from ordinary messages, impossible dates and wrong types are dropped');
  const list = (await ws('ai/suggestions')).body.suggestions;
  evSugg = list.find((s) => s.kind === 'event'); memSugg = list.find((s) => s.kind === 'memory');
  assert.equal(evSugg.proposal.time, '10:00');
  assert.equal(memSugg.proposal.type, 'decision');
  assert.equal((await ws('ai')).body.suggestions.length, 2, 'shown on Maha\'s page');
  assert.equal((await ws('ai/projects/' + P)).body.suggestions.length, 2, 'and on the project\'s Maha tab');
  // a second run considers nothing new and makes no call
  const again = await ws('ai/suggestions/run', { method: 'POST', body: {}, tok: ownerTok() });
  assert.equal(again.body.considered, 0);
  assert.equal(calls.length, n + 1);
});

test('accepting: the event or record is saved by a person and marked as coming from Maha; dismissed ones do not return', async () => {
  const p = evSugg.proposal;
  const start = new Date(Date.parse(p.date + 'T' + p.time + ':00Z') - 3 * 3600e3).toISOString();
  const r = await ws('agenda', { method: 'POST', body: { title: p.title, category: p.category, project_id: P, all_day: false, start_at: start, suggestion_id: evSugg.id } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(rows(`SELECT source FROM ws_events WHERE id = ${r.body.event.id}`)[0].source, 'ai:' + evSugg.id);
  assert.equal(rows(`SELECT status FROM ws_ai_suggestions WHERE id = ${evSugg.id}`)[0].status, 'accepted');
  const twice = await ws('agenda', { method: 'POST', body: { title: p.title, category: p.category, project_id: P, all_day: false, start_at: start, suggestion_id: evSugg.id } });
  assert.equal(twice.body.error, 'suggestion_used', 'saving the same suggestion twice makes no second event');
  // a memory draft keeps the source ai:<id>; a made-up suggestion id is refused
  assert.equal((await ws('memory', { method: 'POST', body: { scope: 'project', project_id: P, type: 'decision', title: 'x مسودة', body: 'نص', certainty: 'uncertain', storage: 'workspace', source_ref: 'ai:999999' } })).body.error, 'suggestion_used');
  assert.equal((await ws('ai/suggestions/' + memSugg.id + '/dismiss', { method: 'POST', body: {} })).status, 200);
  assert.equal((await ws('memory', { method: 'POST', body: { scope: 'project', project_id: P, type: 'decision', title: 'مسودة', body: 'نص', certainty: 'uncertain', storage: 'workspace', source_ref: 'ai:' + memSugg.id } })).body.error, 'suggestion_used', 'a dismissed suggestion cannot be accepted');
  assert.equal((await ws('ai/suggestions')).body.suggestions.length, 0);
});

test('un-saving a message deletes its pending suggestions; a new star makes it a candidate again', async () => {
  const m = (await ws('projects/' + P + '/chat', { method: 'POST', body: { text: 'تم الاتفاق على التوريد بعد يومين' } })).body.item;
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: true } });
  reply = () => JSON.stringify({ events: [{ message_id: m.id, title: 'توريد', category: 'delivery', date: iso(2).slice(0, 10), time: null }], memory: [] });
  assert.equal((await ws('ai/suggestions/run', { method: 'POST', body: {}, tok: ownerTok() })).body.created, 1);
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: false } });
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_ai_suggestions WHERE message_id = ${m.id}`)[0].n, 0);
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_ai_processed WHERE message_id = ${m.id}`)[0].n, 0);
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: true } });
  assert.equal((await ws('ai/suggestions/run', { method: 'POST', body: {}, tok: ownerTok() })).body.considered, 1);
});

test('a cut-off or non-JSON reply marks nothing: the messages are considered again', async () => {
  const m = (await ws('projects/' + Q + '/chat', { method: 'POST', body: { text: 'تقرر تأجيل التسليم إلى يوم الأحد' } })).body.item;
  await ws('chat/' + m.id, { method: 'PATCH', body: { important: true } });
  reply = 'عذرًا، {"events": [';
  const bad = await ws('ai/suggestions/run', { method: 'POST', body: {}, tok: ownerTok() });
  assert.equal(bad.body.error, 'bad_reply');
  assert.equal(rows(`SELECT COUNT(*) n FROM ws_ai_processed WHERE message_id = ${m.id}`)[0].n, 0);
  reply = () => JSON.stringify({ events: [], memory: [] });
  assert.equal((await ws('ai/suggestions/run', { method: 'POST', body: {}, tok: ownerTok() })).body.considered, 1);
});

test('a starred voice message goes only through its finished transcript, marked when uncertain; an ordinary voice message never', async () => {
  const fake = (important) => {
    w.sql(`INSERT INTO ws_chat (project_id, rev, author, text, audio_key, audio_ms, audio_type, created_at, expires_at, important_at)
      VALUES (${Q}, (SELECT COALESCE(MAX(rev), 0) + 1 FROM ws_chat), '${STAFF}', '', 'chat-voice/x${important}', 4000, 'audio/webm', '${iso(-0.1)}', ${important ? 'NULL' : `'${iso(6)}'`}, ${important ? `'${iso(-0.05)}'` : 'NULL'})`);
    return rows('SELECT MAX(id) id FROM ws_chat')[0].id;
  };
  const starred = fake(1), ordinary = fake(0);
  w.sql(`INSERT INTO ws_voice_transcripts (message_id, project_id, status, text, language, uncertain, created_at, updated_at) VALUES
    (${starred}, ${Q}, 'done', 'تقرر الاجتماع يوم الخميس VOICE1', 'ar', 1, '${iso(0)}', '${iso(0)}'),
    (${ordinary}, ${Q}, 'done', 'تقرر شيء ORDINARYVOICE', 'ar', 0, '${iso(0)}', '${iso(0)}')`);
  reply = () => JSON.stringify({ events: [], memory: [] });
  await ws('ai/suggestions/run', { method: 'POST', body: {}, tok: ownerTok() });
  const u = prompt();
  assert.ok(u.includes('VOICE1') && u.includes('uncertain="yes"'));
  assert.ok(!u.includes('ORDINARYVOICE'));
});

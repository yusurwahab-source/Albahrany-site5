// Integration tests for Workspace V2 Phase 2 (brief D2 and D2b), against the real worker running
// locally: the file index card, «متاح لست مها» and what the assistant may see, moving many files,
// moving a folder, and copying a file. A small local server stands in for the Claude API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w, mock;
const calls = [];
before(async () => {
  mock = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      calls.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: '## الخلاصة\n- تقرير تجريبي.' }],
        stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100 } }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  w = await startWorker({ extraEnv: ['ANTHROPIC_API_KEY=test-key-not-real', 'AI_TEST_BASE_URL=http://127.0.0.1:' + mock.address().port, 'AI_USER_DAILY_LIMIT=30', 'AI_MONTHLY_BUDGET_USD=10'] });
});
after(() => { if (w) w.stop(); if (mock) mock.close(); });

const tok = (email) => token({ email, aud: WS_AUD });
const call = async (path, method = 'GET', body, email = STAFF) => {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok(email), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  return { status: r.status, body: await r.json() };
};
const upload = async (folder, name, bytes = new Uint8Array(64).fill(1), extra = '') => {
  const r = await fetch(w.base + '/api/workspace/folders/' + folder + '/files?name=' + encodeURIComponent(name) + extra, {
    method: 'PUT', body: bytes, headers: { 'Cf-Access-Jwt-Assertion': tok(STAFF), 'X-AB-WS': '1' },
  });
  return { status: r.status, body: await r.json() };
};
const folder = async (name, parent = null) => (await call('folders', 'POST', { name, parent_id: parent }, ADMIN)).body.id;
const filesIn = async (id) => (await call('folders/' + id)).body.files;
const fileIn = async (id, name) => (await filesIn(id)).find((f) => f.name === name);
const bytesOf = async (id) => new Uint8Array(await (await fetch(w.base + '/api/workspace/files/' + id, { headers: { 'Cf-Access-Jwt-Assertion': tok(STAFF) } })).arrayBuffer());

test('the categories come with /me; an upload gets the category its name suggests and is not for Maha', async () => {
  const me = (await call('me')).body;
  assert.equal(me.categories.length, 11);
  assert.deepEqual(me.categories[0], { key: 'quotation', label: 'عروض الأسعار' });
  const p = await folder('مشروع الفهرسة');
  const r = await upload(p, 'عرض سعر مكيفات.pdf');
  assert.equal(r.status, 201);
  assert.equal(r.body.category, 'quotation');
  const f = await fileIn(p, 'عرض سعر مكيفات.pdf');
  assert.equal(f.category, 'quotation');
  assert.equal(f.ai_ok, 0);
  await upload(p, 'ملاحظات.txt');
  const plain = await fileIn(p, 'ملاحظات.txt');
  assert.equal(plain.category, null);
  assert.equal(plain.suggested, null);
});

test('an upload can carry one category, description and approval for the whole selection', async () => {
  const p = await folder('مشروع الرفع المصنف');
  const r = await upload(p, 'IMG_1.jpg', undefined, '&category=report&description=' + encodeURIComponent('صور الفحص') + '&ai_ok=1');
  assert.equal(r.status, 201);
  const f = await fileIn(p, 'IMG_1.jpg');
  assert.deepEqual([f.category, f.description, f.ai_ok], ['report', 'صور الفحص', 1]);
  assert.equal((await upload(p, 'x.pdf', undefined, '&category=nonsense')).status, 400);
});

test('the file card: category, description and «متاح لست مها», checked', async () => {
  const p = await folder('مشروع البطاقة');
  const id = (await upload(p, 'ملف.pdf')).body.id;
  assert.equal((await call('files/' + id, 'PATCH', { category: 'contract', description: 'عقد التوريد', ai_ok: true })).status, 200);
  let f = await fileIn(p, 'ملف.pdf');
  assert.deepEqual([f.category, f.description, f.ai_ok], ['contract', 'عقد التوريد', 1]);
  assert.equal((await call('files/' + id, 'PATCH', { category: 'bad' })).status, 400);
  assert.equal((await call('files/' + id, 'PATCH', { description: 'x'.repeat(301) })).status, 400);
  await call('files/' + id, 'PATCH', { category: null, description: '' });
  f = await fileIn(p, 'ملف.pdf');
  assert.deepEqual([f.category, f.description, f.ai_ok], [null, null, 1]);
  // the description is searchable
  await call('files/' + id, 'PATCH', { description: 'مواصفات مضخة الحريق الرئيسية' });
  const s = (await call('search?q=' + encodeURIComponent('مضخة الحريق'))).body;
  assert.ok(s.files.some((x) => x.id === id));
});

test('many files at once; the Files list filters by category and approval', async () => {
  const p = await folder('مشروع الدفعة');
  const a = (await upload(p, 'a.pdf')).body.id, b = (await upload(p, 'b.pdf')).body.id;
  const r = await call('files/index', 'POST', { ids: [a, b], category: 'invoice', ai_ok: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.ai_changed, 2);
  const list = (await call('files/recent?category=invoice&approved=1')).body.files.map((f) => f.id);
  assert.ok(list.includes(a) && list.includes(b));
  assert.equal((await call('files/index', 'POST', { ids: [a] })).status, 400);
  assert.equal((await call('files/index', 'POST', { ids: [a, 999999], category: 'other' })).status, 404);
  assert.equal((await call('files/recent?category=zzz')).status, 400);
});

test('Maha sees only approved files, never others; withdrawing approval clears her cached report', async () => {
  const p = await folder('مشروع خصوصية الملفات');
  const secret = (await upload(p, 'رواتب الموظفين السرية.xlsx')).body.id;
  const shared = (await upload(p, 'مخطط الطابق الأرضي.pdf')).body.id;
  await call('files/' + shared, 'PATCH', { ai_ok: true, description: 'النسخة المعتمدة' });
  const before = calls.length;
  const rep = await call('ai/projects/' + p + '/report', 'POST', {});
  assert.equal(rep.status, 201, JSON.stringify(rep.body));
  assert.equal(calls.length, before + 1);
  const prompt = JSON.stringify(calls[calls.length - 1]);
  assert.ok(!prompt.includes('رواتب الموظفين السرية'), 'an unapproved file never reaches the model');
  assert.ok(prompt.includes('مخطط الطابق الأرضي.pdf'));
  assert.ok(prompt.includes('المخططات الهندسية') && prompt.includes('النسخة المعتمدة'));
  assert.ok(prompt.includes('never seen the contents of any file'));
  assert.ok((await call('ai/projects/' + p)).body.report);
  // withdraw: the cached report goes
  await call('files/' + shared, 'PATCH', { ai_ok: false });
  assert.equal((await call('ai/projects/' + p)).body.report, null);
  await call('ai/projects/' + p + '/report', 'POST', {});
  assert.ok(!JSON.stringify(calls[calls.length - 1]).includes('مخطط الطابق الأرضي'));
  assert.ok(secret);
});

test('moving many files: clashes are reported, then kept both or skipped; ids and contents stay', async () => {
  const p = await folder('مشروع النقل');
  const src = await folder('وارد', p), dst = await folder('معتمد', p);
  const a = (await upload(src, 'تقرير.pdf', new Uint8Array([1, 2, 3]))).body.id;
  const b = (await upload(src, 'جدول.xlsx')).body.id;
  await upload(dst, 'تقرير.pdf', new Uint8Array([9]));
  const first = await call('files/move', 'POST', { ids: [a, b], folder_id: dst });
  assert.equal(first.status, 409);
  assert.deepEqual(first.body.conflicts, ['تقرير.pdf']);
  assert.equal((await filesIn(src)).length, 2, 'nothing moved');
  const skip = await call('files/move', 'POST', { ids: [a, b], folder_id: dst, on_conflict: 'skip' });
  assert.deepEqual([skip.body.moved, skip.body.skipped], [1, 1]);
  const keep = await call('files/move', 'POST', { ids: [a], folder_id: dst, on_conflict: 'keep_both' });
  assert.deepEqual([keep.body.moved, keep.body.renamed], [1, 1]);
  const moved = await fileIn(dst, 'تقرير (2).pdf');
  assert.equal(moved.id, a);
  assert.deepEqual([...(await bytesOf(a))], [1, 2, 3]);
  assert.equal((await filesIn(src)).length, 0);
  assert.equal((await call('files/move', 'POST', { ids: [], folder_id: dst })).status, 400);
  assert.equal((await call('files/move', 'POST', { ids: [a], folder_id: 999999 })).status, 404);
});

test('moving a folder: not a project, not into itself, not to the top, not too deep; clashes asked', async () => {
  const p = await folder('مشروع نقل المجلدات'), q = await folder('مشروع آخر');
  const f = await folder('مخططات', p), sub = await folder('قديم', f);
  const fid = (await upload(sub, 'لوحة.pdf')).body.id;
  assert.equal((await call('folders/' + p + '/move', 'POST', { parent_id: q })).status, 409);
  assert.equal((await call('folders/' + f + '/move', 'POST', { parent_id: sub })).body.error, 'into_itself');
  assert.equal((await call('folders/' + f + '/move', 'POST', { parent_id: f })).body.error, 'into_itself');
  assert.equal((await call('folders/' + f + '/move', 'POST', { parent_id: null })).status, 400);
  // into the other project, which already has a folder of that name
  await folder('مخططات', q);
  const clash = await call('folders/' + f + '/move', 'POST', { parent_id: q });
  assert.equal(clash.status, 409);
  assert.deepEqual(clash.body.conflicts, ['مخططات']);
  const ok = await call('folders/' + f + '/move', 'POST', { parent_id: q, on_conflict: 'keep_both' });
  assert.deepEqual([ok.status, ok.body.name], [200, 'مخططات (2)']);
  const tree = (await call('folders/' + sub)).body;
  assert.deepEqual(tree.path.map((x) => x.name), ['مشروع آخر', 'مخططات (2)', 'قديم']);
  assert.equal(tree.files[0].id, fid);
  // depth: a chain as deep as allowed cannot take a folder with a subfolder
  const me = (await call('me')).body;
  let deep = q;
  for (let i = 0; i < me.limits.maxDepth; i++) deep = await folder('م' + i, deep);
  assert.equal((await call('folders/' + f + '/move', 'POST', { parent_id: deep })).body.error, 'depth');
});

test('copying a file: a new file with the same contents and card, not for Maha; clashes asked', async () => {
  const p = await folder('مشروع النسخ'), d = await folder('نسخ', p);
  const id = (await upload(p, 'كتالوج Carrier.pdf', new Uint8Array([5, 6, 7, 8]))).body.id;
  await call('files/' + id, 'PATCH', { description: 'الطبعة 2026', ai_ok: true });
  const c = await call('files/' + id + '/copy', 'POST', { folder_id: d });
  assert.equal(c.status, 201);
  assert.notEqual(c.body.id, id);
  const copy = await fileIn(d, 'كتالوج Carrier.pdf');
  assert.deepEqual([copy.category, copy.description, copy.ai_ok], ['catalogue', 'الطبعة 2026', 0]);
  assert.deepEqual([...(await bytesOf(c.body.id))], [5, 6, 7, 8]);
  assert.equal((await call('files/' + id + '/copy', 'POST', { folder_id: d })).status, 409);
  const again = await call('files/' + id + '/copy', 'POST', { folder_id: d, on_conflict: 'keep_both' });
  assert.equal(again.body.name, 'كتالوج Carrier (2).pdf');
  assert.equal((await call('files/' + id + '/copy', 'POST', { folder_id: d, on_conflict: 'skip' })).body.skipped, 1);
  // the original is untouched
  assert.equal((await fileIn(p, 'كتالوج Carrier.pdf')).ai_ok, 1);
});

test('withdrawing approval deletes the daily report too, whatever its text; trashing an approved file withdraws it', async () => {
  const p = await folder('مشروع سحب الاعتماد');
  const id = (await upload(p, 'تقرير الموقع.pdf')).body.id;
  await call('files/' + id, 'PATCH', { ai_ok: true });
  const d = await call('ai/daily', 'POST', {});
  assert.ok([200, 201].includes(d.status), JSON.stringify(d.body));
  assert.ok((await call('ai')).body.daily, 'a daily report exists');
  // the stand-in model never repeats the file name, yet the report must go
  await call('files/' + id, 'PATCH', { ai_ok: false });
  assert.equal((await call('ai')).body.daily, null);
  // trash: approval is withdrawn with it
  await call('files/' + id, 'PATCH', { ai_ok: true });
  await call('ai/daily', 'POST', {});
  assert.equal((await call('files/' + id, 'DELETE')).status, 200);
  assert.equal((await call('ai')).body.daily, null);
  await call('files/' + id + '/restore', 'POST', {}, ADMIN);
  assert.equal((await fileIn(p, 'تقرير الموقع.pdf')).ai_ok, 0);
});

test('a move of 25 files is one request; more is refused', async () => {
  const p = await folder('مشروع النقل الكبير'), a = await folder('أ', p), b = await folder('ب', p);
  const ids = [];
  for (let i = 0; i < 26; i++) ids.push((await upload(a, 'ملف ' + i + '.pdf')).body.id);
  assert.equal((await call('files/move', 'POST', { ids, folder_id: b })).status, 400);
  const r = await call('files/move', 'POST', { ids: ids.slice(0, 25), folder_id: b });
  assert.equal(r.body.moved, 25);
  assert.equal((await filesIn(b)).length, 25);
  const w = await call('files/index', 'POST', { ids: ids.slice(0, 25), ai_ok: true });
  assert.equal(w.body.ai_changed, 25);
  assert.equal((await call('files/index', 'POST', { ids: ids.slice(0, 25), ai_ok: false })).body.ai_changed, 25);
});

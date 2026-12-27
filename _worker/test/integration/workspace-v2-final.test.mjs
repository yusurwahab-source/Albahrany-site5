// Integration tests for the Workspace V2 final review (Phase 6): privacy and data-integrity rules from the
// brief that the earlier phases missed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker({ extraEnv: ['MEMORY_APPROVER_EMAILS=' + ADMIN] }); });
after(() => { if (w) w.stop(); });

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

test('Home lists the next seven days after today, not later', async () => {
  const add = (title, days) => w.sql(`INSERT INTO ws_events (title, category, project_id, all_day, start_at, end_at, span_start, span_end, status, source, created_at, created_by, updated_at, updated_by)
    VALUES ('${title}', 'meeting', ${P}, 0, '${iso(days)}', '${iso(days + 0.04)}', '${iso(days)}', '${iso(days + 0.04)}', 'active', 'manual', '${iso(0)}', '${STAFF}', '${iso(0)}', '${STAFF}')`);
  add('اجتماع بعد ثلاثة أيام', 3);
  add('اجتماع بعد عشرين يومًا', 20);
  const week = (await ws('overview')).body.agenda.week.map((e) => e.title);
  assert.ok(week.includes('اجتماع بعد ثلاثة أيام'));
  assert.ok(!week.includes('اجتماع بعد عشرين يومًا'));
});

test('alerts: what needs a look, for every project or one, without any AI', async () => {
  await ws('projects/' + P + '/checklist', { method: 'POST', body: { text: 'بانتظار المخططات المعدلة' } });
  const Q = (await ws('folders', { method: 'POST', body: { name: 'مشروع بلا تنبيه', parent_id: null } })).body.id;
  const all = await ws('alerts');
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.alerts.filter((a) => a.project_id === P).map((a) => [a.type, a.items]), [['waiting', ['بانتظار المخططات المعدلة']]]);
  assert.deepEqual((await ws('alerts?project=' + Q)).body.alerts, []);
  assert.equal((await ws('alerts?project=' + P)).body.alerts.length, 1);
  assert.equal((await ws('alerts?project=x')).status, 404);
  assert.equal((await fetch(w.base + '/api/workspace/alerts')).status, 401, 'staff only');
});

test('the old assistant is gone: its addresses answer «not found»', async () => {
  for (const [path, method] of [['ai', 'GET'], ['ai/ask', 'POST'], ['ai/daily', 'POST'], ['ai/projects/' + P, 'GET'], ['ai/suggestions', 'GET']]) {
    assert.equal((await ws(path, { method, body: method === 'POST' ? {} : undefined })).status, 404, path);
  }
});

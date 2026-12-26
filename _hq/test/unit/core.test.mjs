import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { saveMemory, searchMemory, correctMemory, approveMemory, getMemory, ftsQuery } from '../../src/lib/memory.js';
import { createTask, addTaskUpdate, runFollowUps, listTasks, createReminder, dueReminders } from '../../src/lib/tasks.js';
import { userByEmail, userByTelegramId } from '../../src/lib/identity.js';
import worker from '../../src/index.js';

const events = async (db, type) => (await db.prepare('SELECT * FROM events WHERE type = ?').bind(type).all()).results;

test('migrations apply on a fresh database', () => {
  const db = makeDb();
  const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['users', 'memory_records', 'documents', 'document_versions', 'tasks', 'events', 'costs', 'skills', 'knowledge_gaps']) assert.ok(tables.includes(t), t);
});

test('identity: known users resolve, unknown and inactive do not', async () => {
  const db = makeDb(); await seedUsers(db);
  assert.equal((await userByEmail(db, 'OWNER@example.test')).role, 'owner');
  assert.equal((await userByTelegramId(db, 1003)).name, 'Mahmoud');
  assert.equal(await userByTelegramId(db, 9999), null);
  await db.prepare("UPDATE users SET active = 0 WHERE id = 'usr_staff'").run();
  assert.equal(await userByTelegramId(db, 1003), null);
});

test('Test 3: a decision is saved and recalled with source, author and date', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  const rec = await saveMemory(db, u.owner, { type: 'decision', title: 'قناة التواصل', body: 'نستخدم تيليگرام كجسر نقل فقط بدل واتساب', sourceRef: 'msg_1', approve: true });
  assert.equal(rec.status, 'approved'); assert.equal(rec.confidence, 'owner_stated');
  const found = await searchMemory(db, u.partner, 'تيليگرام');
  assert.equal(found.length, 1);
  assert.equal(found[0].source_ref, 'msg_1'); assert.equal(found[0].author_id, 'usr_owner'); assert.ok(found[0].created_at);
  assert.equal((await events(db, 'memory.saved')).length, 1);
});

test('Test 5: a corrected fact stops being returned as current, history keeps it', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  const old = await saveMemory(db, u.owner, { type: 'fact', title: 'سعر المورد', body: 'سعر الضاغط 9000 دولار', approve: true });
  const fresh = await correctMemory(db, u.owner, old.id, { body: 'سعر الضاغط 9500 دولار بعد التحديث', approve: true });
  const now = await searchMemory(db, u.owner, 'الضاغط');
  assert.deepEqual(now.map((r) => r.id), [fresh.id]);
  const all = await searchMemory(db, u.owner, 'الضاغط', { includeHistory: true });
  assert.equal(all.length, 2);
  const o = await getMemory(db, u.owner, old.id);
  assert.equal(o.status, 'superseded'); assert.equal(o.superseded_by, fresh.id); assert.equal(fresh.supersedes, old.id);
  await assert.rejects(() => correctMemory(db, u.owner, old.id, { body: 'x y' }), /superseded/);
});

test('Test 8: an unknown question returns nothing instead of a guess', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await saveMemory(db, u.owner, { title: 'ملاحظة', body: 'اجتماع المورد يوم الأحد' });
  assert.deepEqual(await searchMemory(db, u.owner, 'رأس المال المسجل للشركة'), []);
  assert.equal(ftsQuery('  "؟!  '), '');
});

test('Test 9: permissions hide restricted and private records and log refusals', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await saveMemory(db, u.owner, { title: 'هامش الربح', body: 'هامش مشروع زاخو سري', visibility: 'restricted' });
  await saveMemory(db, u.owner, { title: 'ملاحظة خاصة', body: 'ملاحظة زاخو شخصية', visibility: 'private' });
  await saveMemory(db, u.staff, { title: 'خاص محمود', body: 'ملاحظة زاخو لمحمود', visibility: 'private' });
  await saveMemory(db, u.owner, { title: 'عام', body: 'مشروع زاخو غرف تجميد' });
  assert.equal((await searchMemory(db, u.owner, 'زاخو')).length, 3);   // not Mahmoud's private note
  // D-038: the three users see the same company information; private notes stay personal
  assert.deepEqual((await searchMemory(db, u.partner, 'زاخو')).map((r) => r.title).sort(), ['عام', 'هامش الربح'].sort());
  assert.equal((await searchMemory(db, u.staff, 'زاخو')).length, 3);   // shared + restricted + own private
  db.raw.exec("UPDATE permissions SET scope = 'shared' WHERE role = 'staff' AND action IN ('memory.read','memory.write')");
  assert.equal((await searchMemory(db, u.staff, 'زاخو')).length, 2);   // the matrix is data: narrowing a role hides restricted records again
  await assert.rejects(() => saveMemory(db, u.staff, { title: 'a', body: 'b', visibility: 'restricted' }), /visibility/);
  const draft = await saveMemory(db, u.staff, { title: 'اقتراح', body: 'نغير المورد', approve: true });
  assert.equal(draft.status, 'draft');                                  // staff cannot self-approve
  await assert.rejects(() => approveMemory(db, u.partner, draft.id), /not allowed/);
  assert.equal((await events(db, 'access.denied')).length, 1);
  assert.equal((await approveMemory(db, u.owner, draft.id)).approved_by, 'usr_owner');
});

test('Test 4: a task for Mahmoud is reminded and escalated once when there is no update', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  const t0 = Date.now();
  const task = await createTask(db, u.owner, { title: 'متابعة المورد', assigneeId: 'usr_staff', followUpAt: new Date(t0 + 3600e3).toISOString() });
  assert.deepEqual(await runFollowUps(db, t0 + 60e3), []);
  const notices = await runFollowUps(db, t0 + 2 * 3600e3);
  assert.deepEqual(notices.map((n) => [n.userId, n.kind]), [['usr_staff', 'task_reminder'], ['usr_owner', 'task_no_update']]);
  assert.deepEqual(await runFollowUps(db, t0 + 3 * 3600e3), []);          // not repeated
  await addTaskUpdate(db, u.staff, task.id, { text: 'حچيت ويا المورد', followUpAt: new Date(t0 + 5 * 3600e3).toISOString() });
  assert.deepEqual(await runFollowUps(db, t0 + 4 * 3600e3), []);
  assert.equal((await runFollowUps(db, t0 + 6 * 3600e3)).length, 2);      // next missed follow-up escalates again
  await addTaskUpdate(db, u.staff, task.id, { text: 'تم', status: 'done' });
  assert.equal((await listTasks(db, u.owner)).length, 0);
  await assert.rejects(() => createTask(db, u.owner, { title: 'x', assigneeId: 'nobody' }), /assignee/);
});

test('reminders fire once', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await createReminder(db, u.owner, { text: 'اتصلي بالعميل', dueAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await dueReminders(db)).length, 1);
  assert.equal((await dueReminders(db)).length, 0);
});

test('events are append-only', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await saveMemory(db, u.owner, { title: 'a b', body: 'c d' });
  assert.throws(() => db.raw.exec('DELETE FROM events'), /append-only/);
  assert.throws(() => db.raw.exec("UPDATE events SET type = 'x'"), /append-only/);
});

test('HTTP: unknown callers get 401 and are logged; health is open', async () => {
  const db = makeDb(); await seedUsers(db);
  const env = { HQ_DB: db, ENVIRONMENT: 'test' };
  assert.equal((await worker.fetch(new Request('https://hq.test/health'), env)).status, 200);
  assert.equal((await worker.fetch(new Request('https://hq.test/api/me'), env)).status, 401);
  assert.equal((await worker.fetch(new Request('https://hq.test/api/me', { headers: { 'Cf-Access-Jwt-Assertion': 'a.b.c' } }), env)).status, 401);
  assert.equal((await events(db, 'access.denied')).length, 2);
});

test('core rules reported by the brain stream', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  const { setSetting } = await import('../../src/lib/settings.js');
  // 1. follow-ups respect the project switch
  const at = new Date().toISOString();
  await db.prepare("INSERT INTO entities (id, kind, name, created_at) VALUES ('prj_q', 'project', 'Quiet', ?)").bind(at).run();
  const t0 = Date.now();
  await createTask(db, u.owner, { title: 'quiet', assigneeId: 'usr_staff', projectId: 'prj_q', followUpAt: new Date(t0 + 1000).toISOString() });
  await setSetting(db, u.owner, 'feature.auto_followups', false, { projectId: 'prj_q' });
  assert.deepEqual(await runFollowUps(db, t0 + 3600e3), []);
  await setSetting(db, u.owner, 'feature.auto_followups', true, { projectId: 'prj_q' });
  assert.equal((await runFollowUps(db, t0 + 3600e3)).length, 2);
  // 3. an approved record is corrected only by an approver
  const rec = await saveMemory(db, u.owner, { type: 'fact', title: 'حقيقة', body: 'معتمدة من المالكة', approve: true });
  await assert.rejects(() => correctMemory(db, u.staff, rec.id, { body: 'تغيير بدون صلاحية' }), /not allowed/);
  const draft = await saveMemory(db, u.staff, { title: 'مسودة', body: 'نص أولي' });
  assert.equal((await correctMemory(db, u.staff, draft.id, { body: 'نص مصحح' })).supersedes, draft.id);
});

test('stream routes are matched before the body is read; public ones skip identity', async () => {
  const db = makeDb(); await seedUsers(db);
  const { streamRoutes } = await import('../../src/index.js');
  streamRoutes.push({ method: 'POST', pattern: /^\/hook\/x$/, public: true, handler: async (req) => new Response(await req.text()) });
  streamRoutes.push({ method: 'POST', pattern: /^\/api\/private$/, handler: async () => new Response('in') });
  const env = { HQ_DB: db, ENVIRONMENT: 'test' };
  assert.equal(await (await worker.fetch(new Request('https://hq.test/hook/x', { method: 'POST', body: 'raw' }), env)).text(), 'raw');
  assert.equal((await worker.fetch(new Request('https://hq.test/api/private', { method: 'POST', body: 'x' }), env)).status, 401);
  streamRoutes.length = 0;
});

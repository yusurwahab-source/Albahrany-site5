import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { makeRoutes } from '../../src/api/telegram.js';
import { runChannels } from '../../src/lib/channels/run.js';
import { createTask, addTaskUpdate, createReminder } from '../../src/lib/tasks.js';
import { setSetting } from '../../src/lib/settings.js';
import worker, { channels } from '../../src/index.js';

async function setup() {
  const db = makeDb(); const users = await seedUsers(db);
  const sent = [];
  const env = { HQ_DB: db, ENVIRONMENT: 'test', TELEGRAM_BOT_TOKEN: '555:T' };
  const deps = { fetch: async (u, i) => { if (u.endsWith('/getMe')) return Response.json({ ok: true, result: { username: 'hq_test_bot' } }); sent.push(JSON.parse(i.body)); return Response.json({ ok: true, result: { message_id: sent.length } }); } };
  const routes = makeRoutes(deps);
  const call = async (method, path, user) => {
    for (const r of routes) {
      const m = r.method === method && path.split('?')[0].match(r.pattern);
      if (m) return (await r.handler(new Request('https://hq.test' + path, { method }), env, user, m)).json();
    }
  };
  return { db, users, env, deps, sent, call };
}
const iso = (ms) => new Date(ms).toISOString();
const NOON = Date.parse('2026-12-20T09:00:00Z');            // 12:00 Baghdad, outside both brief windows

test('reminders and missed follow-ups go to the right person once, and show in the workspace', async () => {
  const s = await setup(); const now = Date.now();
  await createReminder(s.db, s.users.owner, { text: 'اتصال تجريبي', dueAt: iso(now - 1000) });
  // The follow-up time must lie after the task's creation, or no follow-up is due. On a loaded machine
  // a few milliseconds are not enough, so the gap is generous.
  await createTask(s.db, s.users.owner, { title: 'مهمة تجريبية', assigneeId: 'usr_staff', followUpAt: iso(Date.now() + 300) });
  await new Promise((r) => setTimeout(r, 340));
  channels.fetch = s.deps.fetch;                              // the Worker's own scheduled run now drives the channels too
  try { await worker.scheduled({}, s.env); } finally { delete channels.fetch; }
  await runChannels(s.env, s.deps); await runChannels(s.env, s.deps);
  const mine = s.sent.filter((m) => !/الصباح|اليوم/.test(m.text));
  assert.deepEqual(mine.map((m) => m.chat_id).sort(), ['1001', '1001', '1003']);
  assert.ok(mine.some((m) => m.chat_id === '1001' && /اتصال تجريبي/.test(m.text)));
  assert.ok(mine.some((m) => m.chat_id === '1003' && /مهمة تجريبية/.test(m.text)));
  const list = (await s.call('GET', '/api/notices?unread=1', s.users.staff)).results.filter((n) => n.kind === 'task_reminder');
  assert.equal(list.length, 1); assert.equal(list[0].telegram, 'sent');
  assert.deepEqual(await s.call('POST', `/api/notices/${list[0].id}/read`, s.users.owner), { ok: false });   // not theirs
  assert.deepEqual(await s.call('POST', `/api/notices/${list[0].id}/read`, s.users.staff), { ok: true });
  assert.equal((await s.call('GET', '/api/notices?unread=1', s.users.staff)).results.filter((n) => n.kind === 'task_reminder').length, 0);
});

const pending = (s, id, userId, atMs, data = {}) => s.db.prepare("INSERT INTO events (id, at, actor_kind, type, subject_kind, subject_id, data) VALUES (?,?, 'system', 'notice.pending', 'user', ?, ?)").bind(id, iso(atMs), userId, JSON.stringify({ userId, kind: 'reminder', text: 'ت', ...data })).run();

test('notices off, no Telegram, or an old backlog: kept in the workspace, not pushed', async () => {
  const s = await setup();
  await pending(s, 'e_old', 'usr_owner', NOON - 3 * 86400e3);
  await s.db.prepare("UPDATE users SET telegram_id = NULL WHERE id = 'usr_partner'").run();
  await pending(s, 'e_none', 'usr_partner', NOON);
  await runChannels(s.env, s.deps, NOON);
  await setSetting(s.db, s.users.owner, 'feature.notifications', false);
  await pending(s, 'e_mute', 'usr_owner', NOON);
  await runChannels(s.env, s.deps, NOON);
  assert.equal(s.sent.length, 0);
  assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM notices').first()).n, 3);
});

test('a notice for an unknown user does not block the others', async () => {
  const s = await setup();
  await pending(s, 'e1', 'usr_ghost', NOON - 2000); await pending(s, 'e2', 'usr_owner', NOON);
  await runChannels(s.env, s.deps, NOON);
  assert.equal(s.sent.length, 1);
});

test('Test 7 (rule-based part): each person gets one personal morning brief respecting permissions', async () => {
  const s = await setup();
  const morning = Date.parse('2026-12-20T05:00:00Z');       // 08:00 Baghdad
  const mk = (u, title, due, over = {}) => createTask(s.db, u, { title, dueAt: due, followUpAt: '2027-06-01T00:00:00Z', ...over });
  await mk(s.users.owner, 'متأخرة', '2026-12-18T10:00:00Z', { assigneeId: 'usr_staff' });
  await mk(s.users.owner, 'لليوم', '2026-12-20T20:30:00Z', { assigneeId: 'usr_staff' });   // 23:30 Baghdad, still today
  await mk(s.users.owner, 'لباچر', '2026-12-20T21:30:00Z', { assigneeId: 'usr_staff' });   // 00:30 Baghdad next day
  await mk(s.users.owner, 'سرية', '2026-12-20T10:00:00Z', { visibility: 'restricted' });
  await runChannels(s.env, s.deps, morning - 2 * 3600e3); assert.equal(s.sent.length, 0);  // 06:00: too early
  await runChannels(s.env, s.deps, morning); await runChannels(s.env, s.deps, morning + 60e3);
  assert.deepEqual(s.sent.map((m) => m.chat_id).sort(), ['1001', '1003']);                 // nothing for the partner: no empty brief
  const staff = s.sent.find((m) => m.chat_id === '1003').text, owner = s.sent.find((m) => m.chat_id === '1001').text;
  assert.match(staff, /متأخرة/); assert.match(staff, /لليوم/); assert.doesNotMatch(staff, /لباچر|سرية/);
  assert.match(owner, /سرية/);
});

test('the evening summary lists what was closed today; automations off stops briefs', async () => {
  const s = await setup();
  const t = await createTask(s.db, s.users.owner, { title: 'شغلة خلصت', assigneeId: 'usr_staff' });
  await addTaskUpdate(s.db, s.users.staff, t.id, { text: 'تم', status: 'done' });
  await s.db.prepare("UPDATE tasks SET closed_at = '2026-12-20T09:00:00.000Z' WHERE id = ?").bind(t.id).run();
  // many older finished tasks must not push today's out of the summary
  for (let i = 0; i < 205; i++) await s.db.prepare("INSERT INTO tasks (id, title, status, assignee_id, due_at, closed_at, created_at) VALUES (?, 'قديمة', 'done', 'usr_staff', '2026-01-01', '2026-01-02', '2026-01-01')").bind('old' + i).run();
  const evening = Date.parse('2026-12-20T15:30:00Z');       // 18:30 Baghdad
  await setSetting(s.db, s.users.owner, 'feature.automations', false);
  await runChannels(s.env, s.deps, evening); assert.equal(s.sent.length, 0);
  await setSetting(s.db, s.users.owner, 'feature.automations', true);
  await runChannels(s.env, s.deps, evening);
  assert.match(s.sent.find((m) => m.chat_id === '1003').text, /شغلة خلصت/);
});

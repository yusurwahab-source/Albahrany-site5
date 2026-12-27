// T-030: planted cases are found and reach the right person, once. Names, files and figures are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { findAlerts, promiseDue } from '../../src/lib/brain/alerts.js';
import { runCoordination } from '../../src/lib/brain/coordination.js';
import { registerProject, setProjectState } from '../../src/lib/brain/store.js';
import { parseOffice } from '../../src/lib/brain/control.js';
import { saveMemory, correctMemory } from '../../src/lib/memory.js';
import { createTask, addTaskUpdate } from '../../src/lib/tasks.js';
import { setSetting } from '../../src/lib/settings.js';
import { rolesActivity } from '../../src/lib/roles.js';

const NOW = Date.parse('2030-03-20T07:00:00Z');                          // 10:00 in Baghdad
const ago = (days) => new Date(NOW - days * 864e5).toISOString();
async function setup() {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db };
  const users = [u.owner, u.partner, u.staff];
  const task = async (title, { days = 0, ...input } = {}, by = u.owner) => { const t = await createTask(db, by, { title, ...input }); await db.prepare('UPDATE tasks SET created_at = ?, last_update_at = ? WHERE id = ?').bind(ago(days), ago(days), t.id).run(); return t; };
  const note = async (body, days, by = u.owner, extra = {}) => { const m = await saveMemory(db, by, { type: 'note', title: body, body, ...extra }); await db.prepare('UPDATE memory_records SET created_at = ? WHERE id = ?').bind(ago(days), m.id).run(); return m; };
  const project = async (name, days, state) => { const p = await registerProject(db, u.owner, name); await db.prepare('UPDATE entities SET created_at = ? WHERE id = ?').bind(ago(days), p.id).run(); if (state) await setProjectState(db, u.owner, p.id, state); return p; };
  const file = async (id, kind, { project: p = null, sentDays = null, by = 'usr_owner', visibility = 'shared', days = 40 } = {}) => {
    await db.prepare('INSERT INTO documents (id, title, kind, project_id, visibility, owner_id, current_version_id, created_at) VALUES (?,?,?,?,?,?,?,?)').bind(id, id, kind, p, visibility, visibility === 'private' ? by : null, 'v_' + id, ago(days)).run();
    await db.prepare('INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, added_by, created_at) VALUES (?,?,?,?,?,1,?,?)').bind('v_' + id, id, id, id + '.pdf', id, by, ago(days)).run();
    if (sentDays !== null) await db.prepare("INSERT INTO document_states (id, version_id, state, at, source, evidence, added_by, created_at) VALUES (?,?,'sent',?,'person','x',?,?)").bind('s_' + id, 'v_' + id, ago(sentDays).slice(0, 10), by, ago(sentDays)).run();
  };
  const kinds = async (user) => (await findAlerts(db, user, users, NOW)).map((a) => a.kind).sort();
  const notices = async () => (await db.prepare("SELECT subject_id, data FROM events WHERE type = 'notice.pending' AND data LIKE '%early_alert%' ORDER BY rowid").all()).results.map((e) => ({ to: e.subject_id, text: JSON.parse(e.data).text }));
  return { db, u, env, task, note, project, file, kinds, notices, run: (ms = NOW) => runCoordination(env, ms) };
}

test('forgotten and late tasks: the person hears about theirs, the owner decides about what is long overdue', async () => {
  const { u, task, kinds } = await setup();
  await task('ترتيب المخزن', { days: 20, assigneeId: u.staff.id }); await task('مهمة جديدة', { days: 3, assigneeId: u.staff.id });
  await task('رد المورد', { days: 1, assigneeId: u.partner.id, dueAt: ago(9) }); await task('قريبة', { days: 1, assigneeId: u.partner.id, dueAt: ago(2) });
  await task('سر', { days: 20, visibility: 'private' }, u.partner);
  assert.deepEqual(await kinds(u.staff), ['task']); assert.deepEqual(await kinds(u.owner), ['late']); assert.deepEqual(await kinds(u.partner), ['task']);
});

test('a promise is due on its date, its weekday, or after a week, and a corrected one is left alone', async () => {
  const said = '2030-03-10T08:00:00Z';                                    // a Sunday
  assert.equal(promiseDue('المورد وعد يرد يوم الخميس', said), '2030-03-14'); assert.equal(promiseDue('المورد وعدنا يرد', said), '2030-03-17');
  assert.equal(promiseDue('المقاول تعهد يكمل 2030-04-01', said), '2030-04-01'); assert.equal(promiseDue('الموعد يوم الخميس', said), null); assert.equal(promiseDue('المورد وعد بالتسليم 01/02', said), '2030-03-17');
  const { db, u, note, kinds } = await setup();
  const m = await note('المورد وعد يرد يوم الخميس', 10); await note('المقاول تعهد يكمل 2030-04-01', 10); await note('أنا وعدت الزبون بالرد', 10, u.staff);
  assert.deepEqual(await kinds(u.owner), ['promise']); assert.deepEqual(await kinds(u.staff), ['promise']);
  await correctMemory(db, u.owner, m.id, { body: 'المورد رد ودز العرض', approve: true }); assert.deepEqual(await kinds(u.owner), []);
});

test('a sent offer without a contract after it wants a follow-up; a signed, closed or unfollowed project does not', async () => {
  const { db, u, project, file, kinds } = await setup();
  const a = await project('مجمع النخيل', 60), b = await project('دار السلام', 60), c = await project('برج دجلة', 60, 'cancelled'), d = await project('فندق الزيتون', 60);
  await file('offer-a', 'our_quotation', { project: a.id, sentDays: 10, by: 'usr_partner' }); await file('draft-a', 'our_quotation', { project: a.id }); await file('rfq-a', 'rfq', { project: a.id, sentDays: 20 });
  await file('offer-b', 'our_quotation', { project: b.id, sentDays: 20 }); await file('contract-b', 'signed_contract', { project: b.id, days: 5 });
  await file('offer-c', 'our_quotation', { project: c.id, sentDays: 20 }); await file('offer-d', 'our_quotation', { project: d.id, sentDays: 20 });
  assert.deepEqual(await kinds(u.partner), ['quote']); assert.deepEqual(await kinds(u.owner), ['quote']);
  await setSetting(db, u.owner, 'feature.auto_followups', false, { projectId: d.id }); assert.deepEqual(await kinds(u.owner), []);
});

test('stalled projects, unsettled contradictions, reviews nobody did and an unusual cost go to the owner', async () => {
  const { db, u, project, file, kinds } = await setup();
  const p = await project('مجمع النخيل', 60, 'open'); await project('مسجل فقط', 60);
  await db.prepare("INSERT INTO knowledge_gaps (id, question, why, status, created_at) VALUES ('g','الضمان 12 أو 24 شهر؟','contradiction','asked',?), ('g2','شنو رقم الهاتف؟',NULL,'open',?)").bind(ago(5), ago(5)).run();
  await file('spec', 'spec'); await file('offer', 'boq');
  await db.prepare("INSERT INTO review_flags (id, item_kind, item_id, cause_kind, cause_id, cause_key, what, visibility, created_at) VALUES ('f','document','offer','document','spec','k','انعتمدت نسخة ثانية','shared',?)").bind(ago(8)).run();
  for (let i = 2; i < 12; i++) await db.prepare("INSERT INTO costs (id, at, kind, usd) VALUES (?, ?, 'model', 0.2)").bind('c' + i, ago(i)).run();
  await db.prepare("INSERT INTO costs (id, at, kind, usd) VALUES ('big', ?, 'model', 4)").bind(ago(1)).run();
  assert.deepEqual(await kinds(u.owner), ['conflict', 'cost', 'project', 'review']); assert.deepEqual(await kinds(u.staff), []);
  await db.prepare("UPDATE costs SET usd = 2 WHERE id != 'big'").run(); assert.ok(!(await kinds(u.owner)).includes('cost'));   // four dollars is not unusual then
  await setProjectState(db, u.owner, p.id, 'on_hold'); assert.ok(!(await kinds(u.owner)).includes('project'));
});

test('one short notice a day, off by default, nothing repeated until two weeks later, and once more at most', async () => {
  const { db, u, task, run, notices } = await setup();
  for (let i = 0; i < 9; i++) await task(`مهمة منسية ${i}`, { days: 20 });
  await run(); assert.equal((await notices()).length, 0);
  await setSetting(db, u.owner, 'feature.early_alerts', true);
  await run(NOW - 5 * 3600e3); assert.equal((await notices()).length, 0);   // five in the morning
  await run(); await run(NOW + 60e3); let n = await notices();
  assert.equal(n.length, 1); assert.equal(n[0].to, 'usr_owner'); assert.equal(n[0].text.match(/^- /gm).length, 7); assert.match(n[0].text, /وبعد 2 غيرها/);
  await run(NOW + 864e5); n = await notices(); assert.equal(n.length, 2); assert.equal(n[1].text.match(/^- /gm).length, 2);
  await run(NOW + 2 * 864e5); assert.equal((await notices()).length, 2);
  await run(NOW + 16 * 864e5); assert.equal((await notices()).length, 3); await run(NOW + 40 * 864e5); await run(NOW + 60 * 864e5);
  assert.ok((await notices()).length <= 4);
  assert.equal((await rolesActivity(db, u.owner)).find((r) => r.name === 'operations_manager').working, false);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM costs').first()).n, 0);
});

test('asked in conversation it shows everything at once, also when the alerts are off, but not in the group', async () => {
  const { db, u, env } = await setup();
  const old = await createTask(db, u.owner, { title: 'ترتيب المخزن' }); await db.prepare("UPDATE tasks SET created_at = '2020-01-01', last_update_at = '2020-01-01' WHERE id = ?").bind(old.id).run();
  const say = async (text, extra) => (await handleMessage(env, u.owner, { text, ...extra }, {})).reply;
  assert.match(await say('شنو يحتاج انتباهي؟'), /للمتابعة:\n- مهمة بدون موعد[^\n]*ترتيب المخزن/);
  assert.doesNotMatch(await say('شنو يحتاج انتباهي', { channel: 'telegram_group', externalId: '-9' }), /ترتيب/);
  assert.match(await say('شغل التنبيه المبكر'), /التنبيه المبكر: اشتغل/); assert.match(await say('وقف التنبيهات المبكرة'), /التنبيه المبكر: توقف/);
  await addTaskUpdate(db, u.owner, old.id, { text: 'خلصت', status: 'done' }); assert.match(await say('شنو يحتاج انتباهي'), /ماكو شي منسي/);
  assert.equal(parseOffice('شنو يحتاج مراجعة'), 'coordination'); assert.equal(parseOffice('المورد يحتاج متابعة باجر'), null);
});

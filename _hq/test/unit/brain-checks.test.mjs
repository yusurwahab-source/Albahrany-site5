// T-033: one real check for the security, automation, skills and risk roles; T-023: the paid review of a study. Everything is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { parseCheck, asksRisks, asksStudyReview, parseOffice } from '../../src/lib/brain/control.js';
import { LIMITS } from '../../src/lib/brain/checks.js';
import { runCoordination } from '../../src/lib/brain/coordination.js';
import { registerProject } from '../../src/lib/brain/store.js';
import { requirePermission } from '../../src/lib/permissions.js';
import { createTask } from '../../src/lib/tasks.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled } from '../../src/lib/roles.js';
import { startJob, advanceJobs, listJobs } from '../../src/lib/exec/index.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';

const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); let s = steps[calls.length - 1]; if (typeof s === 'function') s = s(req); if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
async function setup() {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const say = (user, text, extra = {}, deps = {}) => handleMessage(env, user, { text, ...extra }, deps);
  const task = async (user, title, days, input = {}) => { const t = await createTask(db, user, { title, ...input }); await db.prepare('UPDATE tasks SET created_at = ? WHERE id = ?').bind(ago(days), t.id).run(); return t; };
  return { db, u, env, say, task };
}
const group = { channel: 'telegram_group', externalId: '-9' };

test('short requests name one check each, and sentences about the same words do not', () => {
  for (const [t, role] of Object.entries({ 'راجع الأمان': 'security_reviewer', 'راجع الصلاحيات': 'security_reviewer', 'شنو الشغل اللي يتكرر؟': 'automation_engineer', 'راجع المهارات': 'skills_developer', 'شكو شغل مكرر': null, 'راجع مهارات الموظف الجديد': null, 'الأمان مهم بالموقع': null })) assert.equal(parseCheck(t), role, t);
  assert.equal(parseOffice('شكو شغل مكرر'), 'coordination');
  assert.ok(asksRisks('راجع مخاطر هذا المشروع')); assert.ok(!asksRisks('راجع العقد وشوف المخاطر'));
  assert.ok(asksStudyReview('راجع الدراسة')); assert.ok(!asksStudyReview('راجع الدراسة وغير السعر'));
});

test('security: who may change what, refusals and changes, without a model and never in the group', async () => {
  const { db, u, say } = await setup();
  await assert.rejects(requirePermission(db, u.staff, 'settings.write'));
  await setSetting(db, u.owner, 'feature.heavy_tasks', false); await setRoleEnabled(db, u.owner, 'marketing_agent', false);
  const r = await say(u.owner, 'راجع الأمان');
  assert.match(r.reply, new RegExp(`${u.owner.name}: [^\n]*الإعدادات`)); assert.match(r.reply, new RegExp(`${u.staff.name}: settings\\.write \\(1\\)`));
  assert.match(r.reply, /الأعمال الثقيلة: إيقاف/); assert.match(r.reply, /إيقاف موظف رقمي: marketing_agent/); assert.ok(r.reply.includes(LIMITS.security_reviewer));
  const g = await say(u.owner, 'راجع الأمان', group); assert.doesNotMatch(g.reply, /settings/); assert.match(g.reply, /بالمحادثة الخاصة/);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM costs').first()).n, 0);
  await setRoleEnabled(db, u.owner, 'security_reviewer', false); assert.match((await say(u.owner, 'راجع الأمان')).reply, /متوقف/);
});

test('repeated work: three times on different days counts, one busy afternoon and other people\'s private tasks do not', async () => {
  const { u, say, task } = await setup();
  for (const d of [30, 20, 10]) await task(u.owner, 'إرسال تقرير المخزن الأسبوعي', d);
  for (let i = 0; i < 3; i++) await task(u.owner, 'اتصال بمورد الأنابيب', 5);
  for (const d of [30, 20, 10]) await task(u.partner, 'موعد طبيب الأسنان', d, { visibility: 'private' });
  const r = (await say(u.owner, 'شنو الشغل اللي يتكرر')).reply;
  assert.match(r, /تقرير المخزن الأسبوعي \(3 مرات، تقريباً كل 10 يوم/); assert.doesNotMatch(r, /الأنابيب|الأسنان/); assert.ok(r.includes(LIMITS.automation_engineer));
  assert.match((await say(u.partner, 'شنو الشغل اللي يتكرر')).reply, /الأسنان/);
  assert.match((await say(u.staff, 'شنو الشغل اللي يتكرر', group)).reply, /المخزن/);
});

test('skills: real runs, failures and cost; a cancelled job is no failure and an unused skill is said to be unproven', async () => {
  const { db, u, say } = await setup();
  const job = (id, status, usd, reason = null) => db.prepare("INSERT INTO exec_jobs (id, owner_id, goal, status, stop_reason, runtime, model, network, budget_usd, usd, skills, deadline_at, created_at, finished_at) VALUES (?, 'usr_owner', 'x', ?, ?, (SELECT name FROM exec_runtimes LIMIT 1), 'm', '{}', 2, ?, '[{\"name\":\"docx\",\"version\":1}]', '2026-12-20', '2026-12-20', '2026-12-20T10:00:00Z')").bind(id, status, reason, usd).run();
  await job('a', 'done', 0.5); await job('b', 'done', 1.5); await job('c', 'failed', 0.2); await job('d', 'stopped', 0.1, 'cancelled');
  const r = (await say(u.owner, 'راجع المهارات')).reply;
  assert.match(r, /docx \([^)]*\): 3 مرات، نجحت 2، ما كملت 1، معدل الكلفة 1\.00 دولار، آخرها 2026-12-20/); assert.match(r, /ما مجربة بشغل فعلي بعد: [^\n]*xlsx/); assert.ok(r.includes(LIMITS.skills_developer));
});

test('risks of a project: the recorded ones, most serious first, and only what the reader may see', async () => {
  const { db, u, say, task } = await setup();
  const p = await registerProject(db, u.owner, 'مجمع النخيل'), other = await registerProject(db, u.owner, 'برج دجلة'); await task(u.owner, 'مهمة برج', 20, { projectId: other.id, dueAt: ago(8) });
  await task(u.owner, 'استلام المواقع', 20, { projectId: p.id, assigneeId: u.staff.id, dueAt: ago(5) }); await task(u.owner, 'ترتيب الجدول', 2, { projectId: p.id });
  await task(u.partner, 'سر الشريك', 20, { projectId: p.id, visibility: 'private', dueAt: ago(9) });
  await db.batch([
    db.prepare("INSERT INTO documents (id, title, kind, project_id, visibility, current_version_id, created_at) VALUES ('d','offer','our_quotation',?,'restricted','v',?)").bind(p.id, ago(15)),
    db.prepare("INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, added_by, created_at) VALUES ('v','d','k','offer.pdf','h',1,'usr_owner',?)").bind(ago(15)),
    db.prepare("INSERT INTO document_states (id, version_id, state, at, source, evidence, added_by, created_at) VALUES ('s','v','sent',?,'person','x','usr_owner',?)").bind(ago(12), ago(12)),
  ]);
  const r = (await say(u.owner, 'راجع مخاطر مشروع مجمع النخيل')).reply;
  assert.ok(r.indexOf('مهام متأخرة') < r.indexOf('offer.pdf') && r.indexOf('offer.pdf') < r.indexOf('ما مسجل بالمشروع'), r); assert.match(r, /استلام المواقع/); assert.doesNotMatch(r, /سر الشريك|مهمة برج/); assert.match(r, /^- 1 مهام متأخرة/m); assert.ok(r.includes(LIMITS.risk_analyst));
  assert.doesNotMatch((await say(u.owner, 'راجع مخاطر مشروع مجمع النخيل', group)).reply, /offer\.pdf/);
  assert.match((await say(u.owner, 'راجع المخاطر')).reply, /لأي مشروع/);
});

test('through the model too: the role uses its tool, and its limits are written by code', async () => {
  const { u, say } = await setup();
  const m = scripted((q) => { assert.match(q.system, /- security_check /); return { tool: 'security_check', args: {} }; }, { reply: 'المالكة بس تغير الإعدادات.', basis: 'company', sources: ['activity_log'] });
  const r = await say(u.owner, 'منو عنده صلاحيات على الإعدادات', {}, m); assert.equal(m.calls.length, 2); assert.ok(r.reply.includes(LIMITS.security_reviewer)); assert.equal(r.sources[0].title, 'سجل النشاط');
});

test('a study follows the internet rules of research', async () => {
  const { u, say } = await setup();
  const m = scripted({ tool: 'start_heavy_job', args: { goal: 'دراسة', skills: ['study', 'xlsx', 'pptx'] } }, (q) => { assert.match(q.messages.at(-1).content, /ERROR .*شغل البحث المعمق/); return { reply: 'ما بديت.', basis: 'chat' }; });
  assert.equal((await say(u.owner, 'ادرس سوق المبردات بالكامل', {}, m)).pending.length, 0);
});

test('a finished study: a review is offered once, prepared with what its limit has left, and starts only after a yes', async () => {
  const { db, u, env, say } = await setup();
  const files = new Map();
  env.HQ_FILES = { async put(k, v) { files.set(k, new Uint8Array(v)); }, async delete(k) { files.delete(k); }, async get(k) { const v = files.get(k); return v ? { arrayBuffer: async () => v.slice().buffer } : null; } };
  const runtime = createMockRuntime({ steps: [{ text: 'done', usd: 0.5, files: [{ name: 'report.txt', content: 'x' }] }] }), registry = { mock: runtime };
  await setSetting(db, u.owner, 'feature.deep_research', true); db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  assert.match((await say(u.owner, 'راجع الدراسة')).reply, /ما لكيت دراسة/);
  const job = await startJob(env, u.owner, { goal: 'دراسة سوق المبردات', budgetUsd: 1, network: 'open', skills: ['study', 'xlsx'], taskRef: 't1' }, { registry });
  for (const i of [1, 2, 3]) await advanceJobs(env, { registry, now: Date.now() + i * 60000 });
  assert.equal((await listJobs(env, u.owner))[0].status, 'done');
  await runCoordination(env); await runCoordination(env);
  const offers = (await db.prepare("SELECT data FROM events WHERE type = 'notice.pending' AND data LIKE '%review_offer%'").all()).results;
  assert.equal(offers.length, 1); assert.match(JSON.parse(offers[0].data).text, /راجع الدراسة/);
  assert.match((await say(u.owner, 'راجع الدراسة', group)).reply, /بالمحادثة الخاصة/);
  const r = await say(u.owner, 'راجع الدراسة'); assert.match(r.reply, /حد الكلفة 1\.5 دولار/); assert.equal((await listJobs(env, u.owner)).length, 1);
  await say(u.owner, 'نعم', { conversationId: r.conversationId }, { jobs: { listJobs, reviewJob: async (e, user, id, input) => (await import('../../src/lib/exec/index.js')).reviewJob(e, user, id, input, { registry }) } });
  const jobs = await listJobs(env, u.owner), review = jobs.find((j) => j.reviewOf === job.id); assert.ok(review); assert.equal(review.budgetUsd, 1.5); assert.equal(review.role, 'quality_assurance');
  assert.match((await say(u.owner, 'راجع الدراسة')).reply, /عدها مراجعة/);
});

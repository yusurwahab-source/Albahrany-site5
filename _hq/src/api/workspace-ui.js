// What the staff workspace shows beside the conversation: work summary, approvals, files, settings.
// The workspace reaches these routes through its own Worker (service binding) with the caller's
// Access token, so the caller is identified here exactly as for every other route.
import { json, nowIso, HttpError } from '../lib/util.js';
import { logEvent, userActor } from '../lib/events.js';
import { requirePermission, scopeFor, visibilityWhere } from '../lib/permissions.js';
import { approveMemory, getMemory } from '../lib/memory.js';
import { listTasks } from '../lib/tasks.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { spend } from '../lib/resources.js';
import { listJobs } from '../lib/exec/index.js';
import { jobTitle } from '../lib/util.js';
import { listRoles, setRoleEnabled } from '../lib/roles.js';
import { roleProfiles } from '../lib/brain/profiles.js';
import { routes as systemRoutes } from './workspace-system.js';

/** The only settings the workspace panel may change, with the values each accepts. */
const isBool = (v) => typeof v === 'boolean';
const SETTINGS = {
  'quality.mode': { fallback: 'balanced', ok: (v) => ['economy', 'balanced', 'maximum'].includes(v) },
  'budget.monthly_usd': { fallback: 0, ok: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10000 },
  'feature.heavy_tasks': { fallback: true, ok: isBool },
  'feature.automations': { fallback: true, ok: isBool },
  'work.background_paused': { fallback: false, ok: isBool },
  'feature.internet_research': { fallback: true, ok: isBool },
  'feature.deep_research': { fallback: false, ok: isBool },
  'feature.auto_followups': { fallback: true, ok: isBool },
  'feature.notifications': { fallback: true, ok: isBool },
};

/** Approvals this person may decide: addressed to them, or to nobody in particular when they are the owner. */
const mayDecide = (user, a) => a.approver_id === user.id || (!a.approver_id && user.role === 'owner');

async function pendingApprovals(db, user) {
  const rows = (await db.prepare(`SELECT a.*, u.name AS by_name FROM approvals a LEFT JOIN users u ON u.id = a.requested_by
      WHERE a.status = 'pending' AND (a.approver_id = ? OR (a.approver_id IS NULL AND ? = 'owner')) ORDER BY a.created_at LIMIT 50`)
    .bind(user.id, user.role).all()).results;
  const out = [];
  for (const a of rows) {
    const item = { id: a.id, kind: a.subject_kind, title: a.note || a.subject_kind, detail: null, requested_by: a.by_name || a.requested_by, created_at: a.created_at };
    if (a.subject_kind === 'memory_record') {
      const rec = await getMemory(db, user, a.subject_id);
      if (rec) { item.title = rec.title; item.detail = rec.body; }
    }
    out.push(item);
  }
  // drafts of company memory wait for an approver even when nobody opened a formal request
  const scope = await scopeFor(db, user, 'memory.approve');
  if (scope) {
    const v = visibilityWhere(scope, user, 'm');
    const drafts = (await db.prepare(`SELECT m.id, m.title, m.body, m.created_at, u.name AS by_name FROM memory_records m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.status = 'draft' AND m.visibility != 'private' AND ${v.sql}
          AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.subject_kind = 'memory_record' AND a.subject_id = m.id AND a.status = 'pending')
        ORDER BY m.created_at DESC LIMIT 20`).bind(...v.args).all()).results;
    for (const d of drafts) out.push({ id: d.id, kind: 'memory_record', title: d.title, detail: d.body, requested_by: d.by_name, created_at: d.created_at });
  }
  return out;
}

const ACTIVE = ['queued', 'running', 'stopping'];
/** The newest long tasks, reduced to what the page shows (listJobs applies each job's visibility). */
async function recentJobs(env, user, money) {
  if (!(await scopeFor(env.HQ_DB, user, 'job.read'))) return [];
  return (await listJobs(env, user)).slice(0, 10).map((j) => ({
    id: j.id, goal: jobTitle(j.goal), status: j.status, active: ACTIVE.includes(j.status), stop_reason: j.stopReason,
    last_progress: j.lastProgress ? j.lastProgress.slice(0, 200) : null,
    ...(money ? { usd: j.usd, budget_usd: j.budgetUsd } : {}),
  }));
}

async function recentFiles(db, user) {
  const scope = await scopeFor(db, user, 'document.read');
  if (!scope) return [];
  const v = visibilityWhere(scope, user, 'd');
  return (await db.prepare(`SELECT v.id AS versionId, v.file_name AS name, v.bytes, v.created_at, d.kind FROM documents d
      JOIN document_versions v ON v.id = d.current_version_id WHERE ${v.sql} ORDER BY v.created_at DESC LIMIT 10`).bind(...v.args).all()).results;
}

async function costs(db, user) {
  if (!(await scopeFor(db, user, 'costs.read'))) return null;
  const s = await spend(db);
  return { month_usd: s.spent, reserved_usd: s.reserved, budget_usd: await getSetting(db, 'budget.monthly_usd', {}, 0) };
}

async function summary(request, env, user) {
  const db = env.HQ_DB;
  const tasks = (await listTasks(db, user)).slice(0, 30).map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, due_at: t.due_at }));
  const money = await costs(db, user);
  return json({
    tasks, approvals: await pendingApprovals(db, user), jobs: await recentJobs(env, user, money), files: await recentFiles(db, user), costs: money, paused: await getSetting(db, 'work.background_paused', {}, false),
  });
}

async function decide(request, env, user, match) {
  const db = env.HQ_DB;
  const id = match[1];
  const body = await request.json().catch(() => ({}));
  if (!['approved', 'rejected'].includes(body.decision)) throw new HttpError(400, 'bad_request', 'decision must be approved or rejected');
  const note = String(body.note || '').trim().slice(0, 500) || null;
  if (id.startsWith('mem_')) { await decideMemory(db, user, id, body.decision, note); return json({ id, status: body.decision }); }

  const a = await db.prepare('SELECT * FROM approvals WHERE id = ?').bind(id).first();
  if (!a || !mayDecide(user, a)) throw new HttpError(404, 'not_found');
  if (a.subject_kind === 'memory_record') await requirePermission(db, user, 'memory.approve');
  // claimed first, so two taps (or two people) can never both decide it
  const res = await db.prepare("UPDATE approvals SET status = ?, decided_at = ?, approver_id = ? WHERE id = ? AND status = 'pending'").bind(body.decision, nowIso(), user.id, id).run();
  if (!res.meta.changes) throw new HttpError(409, 'already_decided');
  await logEvent(db, { actor: userActor(user), type: 'approval.' + body.decision, subjectKind: a.subject_kind, subjectId: a.subject_id, data: { approval: id, note } });
  if (a.subject_kind === 'memory_record') {
    const rec = await getMemory(db, user, a.subject_id);
    if (rec && rec.status === 'draft') await decideMemory(db, user, rec.id, body.decision, note);
  }
  return json({ id, status: body.decision });
}

async function decideMemory(db, user, id, decision, note) {
  await requirePermission(db, user, 'memory.approve');
  const rec = await getMemory(db, user, id);
  if (!rec) throw new HttpError(404, 'not_found');
  if (rec.status !== 'draft') throw new HttpError(409, 'already_decided');
  if (decision === 'approved') { await approveMemory(db, user, id); return; }
  await db.prepare("UPDATE memory_records SET status = 'rejected', updated_at = ? WHERE id = ? AND status = 'draft'").bind(nowIso(), id).run();
  await logEvent(db, { actor: userActor(user), type: 'memory.rejected', subjectKind: 'memory_record', subjectId: id, data: { note } });
}

async function readSettings(db, user) {
  await requirePermission(db, user, 'settings.read');
  const values = {};
  const money = await costs(db, user);
  for (const [key, s] of Object.entries(SETTINGS)) {
    if (key.startsWith('budget.') && !money) continue; // amounts are for people who may see costs
    values[key] = await getSetting(db, key, {}, s.fallback);
  }
  const models = (await db.prepare(`SELECT m.id, m.provider, m.tier FROM models m JOIN providers p ON p.name = m.provider
      WHERE m.enabled = 1 AND p.enabled = 1 ORDER BY m.input_usd_mtok`).all()).results;
  return { values, costs: money, models, can_edit: !!(await scopeFor(db, user, 'settings.write')) };
}

async function writeSetting(request, env, user) {
  const { key, value } = await request.json().catch(() => ({}));
  const s = Object.prototype.hasOwnProperty.call(SETTINGS, key) ? SETTINGS[key] : null;
  if (!s || !s.ok(value)) throw new HttpError(400, 'bad_request', 'not a valid value for this setting');
  await setSetting(env.HQ_DB, user, key, value);
  return json(await readSettings(env.HQ_DB, user));
}

// ---- digital employees ------------------------------------------------------------------------
// Everything shown comes from the registry, the events and the jobs. Who asked and what about is not
// shown: a role may have worked in somebody's private conversation.
const ALWAYS_ON = 'executive_orchestrator';   // the conversation itself; switching it off would change nothing
const TURN_MS = 15 * 60000;                   // a start without an end is older than any turn: the turn was cut off
const JOBS_ACTIVE = `status IN (${ACTIVE.map((s) => `'${s}'`).join(',')})`;

const GOALS = { find_offers: 'إيجاد نسخ العروض', compare_offers: 'جدول المقارنة', check_comparison: 'تدقيق العملة والنطاق', answer: 'الإجابة عن طلب', by_rule: 'الإجابة من السجلات' };
const MAKES = new Set(['find_offers', 'compare_offers', 'check_comparison']);   // work with a result of its own, not the reply itself

async function team(request, env, user) {
  const db = env.HQ_DB;
  const roles = await listRoles(db, user), profiles = await roleProfiles(env, user);
  const now = Date.now(), month = nowIso(now - 30 * 864e5);
  const turns = (await db.prepare(`SELECT subject_id name, MAX(CASE WHEN type = 'role.started' THEN at END) started, MAX(CASE WHEN type = 'role.finished' THEN at END) finished,
      SUM(CASE WHEN type = 'role.finished' AND at >= ? AND json_extract(data, '$.outcome') = 'done' THEN 1 ELSE 0 END) done
      FROM events WHERE subject_kind = 'role' GROUP BY subject_id`).bind(month).all()).results;
  const jobs = (await db.prepare(`SELECT role name, MAX(COALESCE(finished_at, created_at)) last, SUM(CASE WHEN ${JOBS_ACTIVE} THEN 1 ELSE 0 END) active,
      SUM(CASE WHEN status = 'done' AND finished_at >= ? THEN 1 ELSE 0 END) done FROM exec_jobs WHERE role IS NOT NULL GROUP BY role`).bind(month).all()).results;
  // work handed from one employee to another today: who, to whom and how it ended, never what about
  const handed = (await db.prepare(`SELECT from_role, role, goal, status, code, attempts, created_at, finished_at FROM brain_delegations WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 12`).bind(nowIso(now - 864e5)).all()).results;
  const titleOf = new Map(roles.map((r) => [r.name, r.definition.title_ar]));
  const turnOf = new Map(turns.map((t) => [t.name, t])), jobOf = new Map(jobs.map((j) => [j.name, j]));
  return json({
    can_edit: !!(await scopeFor(db, user, 'roles.write')),
    handovers: handed.map((d) => ({ from: titleOf.get(d.from_role) || d.from_role, to: titleOf.get(d.role) || d.role, role: d.role, goal: GOALS[d.goal] || (/^(?:create|update)_/.test(d.goal) ? 'تسجيل مهمة أو تذكير' : 'جزء من طلب'), made: MAKES.has(d.goal),
      // begun and never ended: the turn was cut off
      status: d.status === 'working' && now - Date.parse(d.created_at) > TURN_MS ? 'failed' : d.status, code: d.code, at: d.finished_at || d.created_at })),
    roles: roles.map((r) => {
      const t = turnOf.get(r.name) || {}, j = jobOf.get(r.name) || {};
      const inTurn = !!t.started && !(t.finished >= t.started) && now - Date.parse(t.started) < TURN_MS;
      return {
        name: r.name, department: r.department, title: r.definition.title_ar, mission: r.definition.mission_ar || null, approval: r.definition.approval_ar || null, skills: r.definition.skills || [],
        enabled: r.status !== 'disabled', always_on: r.name === ALWAYS_ON, working: inTurn || j.active > 0,
        last_at: [t.started, t.finished, j.last].filter(Boolean).sort().pop() || null, done_30d: (t.done || 0) + (j.done || 0),
        ...profiles[r.name],
      };
    }),
  });
}

async function teamMember(request, env, user, match) {
  const db = env.HQ_DB, name = match[1];
  if (!(await listRoles(db, user)).some((r) => r.name === name)) throw new HttpError(404, 'not_found');
  const rows = (await db.prepare(`SELECT type, at, data FROM events WHERE subject_kind = 'role' AND subject_id = ?
      AND type IN ('role.finished','role.refused','role.enabled','role.disabled') ORDER BY at DESC, rowid DESC LIMIT 15`).bind(name).all()).results;
  const jobs = (await scopeFor(db, user, 'job.read')) ? (await listJobs(env, user)).filter((j) => j.role === name).slice(0, 5) : [];
  return json({
    history: rows.map((e) => ({ type: e.type.slice(5), at: e.at, outcome: JSON.parse(e.data || '{}').outcome || null })),
    jobs: jobs.map((j) => ({ id: j.id, goal: jobTitle(j.goal), status: j.status, at: j.finishedAt || j.createdAt })),
  });
}

async function switchMember(request, env, user, match) {
  const { enabled } = await request.json().catch(() => ({}));
  if (typeof enabled !== 'boolean' || match[1] === ALWAYS_ON) throw new HttpError(400, 'bad_request', 'this role cannot be set to that');
  await setRoleEnabled(env.HQ_DB, user, match[1], enabled);
  return json({ name: match[1], enabled });
}

export const routes = [
  ...systemRoutes,
  { method: 'GET', pattern: /^\/api\/workspace\/roles$/, handler: team },
  { method: 'GET', pattern: /^\/api\/workspace\/roles\/(\w+)$/, handler: teamMember },
  { method: 'POST', pattern: /^\/api\/workspace\/roles\/(\w+)$/, handler: switchMember },
  { method: 'GET', pattern: /^\/api\/workspace\/summary$/, handler: summary },
  { method: 'POST', pattern: /^\/api\/workspace\/approvals\/((?:apr|mem)_\w+)$/, handler: decide },
  { method: 'GET', pattern: /^\/api\/workspace\/settings$/, handler: async (request, env, user) => json(await readSettings(env.HQ_DB, user)) },
  { method: 'POST', pattern: /^\/api\/workspace\/settings$/, handler: writeSetting },
];

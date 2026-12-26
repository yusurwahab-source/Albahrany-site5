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

/** The only settings the workspace panel may change, with the values each accepts. */
const isBool = (v) => typeof v === 'boolean';
const SETTINGS = {
  'quality.mode': { fallback: 'balanced', ok: (v) => ['economy', 'balanced', 'maximum'].includes(v) },
  'budget.monthly_usd': { fallback: 0, ok: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10000 },
  'feature.heavy_tasks': { fallback: true, ok: isBool },
  'feature.automations': { fallback: true, ok: isBool },
  'work.background_paused': { fallback: false, ok: isBool },
  'feature.internet_research': { fallback: true, ok: isBool },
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
/** Long tasks as the execution stream lists them (it applies each job's visibility), reduced to what the page shows. */
async function recentJobs(env, user, listJobs) {
  if (!listJobs) return [];
  const list = await listJobs(env, user, { activeOnly: false });
  return (Array.isArray(list) ? list : list.results || []).slice(0, 10).map((j) => ({
    id: j.id, goal: String(j.goal || '').slice(0, 200), status: j.status, active: ACTIVE.includes(j.status), stop_reason: j.stopReason || null,
    deadline_at: j.deadlineAt || null, usd: j.usd, budget_usd: j.budgetUsd,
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
  return { month_usd: (await spend(db)).month, budget_usd: await getSetting(db, 'budget.monthly_usd', {}, 0) };
}

async function summary(env, user, listJobs) {
  const db = env.HQ_DB;
  const tasks = (await listTasks(db, user)).slice(0, 30).map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, due_at: t.due_at }));
  const money = await costs(db, user);
  const jobs = await recentJobs(env, user, listJobs);
  if (!money) for (const j of jobs) { delete j.usd; delete j.budget_usd; }
  return json({
    tasks, approvals: await pendingApprovals(db, user), jobs, files: await recentFiles(db, user), costs: money, paused: await getSetting(db, 'work.background_paused', {}, false),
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

async function download(request, env, user, match) {
  const db = env.HQ_DB;
  const v = visibilityWhere(await requirePermission(db, user, 'document.read'), user, 'd');
  const row = await db.prepare(`SELECT v.r2_key, v.file_name, v.mime FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ? AND ${v.sql}`)
    .bind(match[1], ...v.args).first();
  const obj = row && await env.HQ_FILES.get(row.r2_key);
  if (!obj) throw new HttpError(404, 'not_found');
  await logEvent(db, { actor: userActor(user), type: 'document.downloaded', subjectKind: 'document_version', subjectId: match[1] });
  // always a download, never a page: a stored HTML or SVG file must not run on the workspace's address
  return new Response(obj.body, { headers: {
    'Content-Type': row.mime || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
    'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(row.file_name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()),
  } });
}

/**
 * The routes. Long tasks belong to the execution stream: pass its listJobs and cancelJob here when
 * wiring (src/lib/exec/index.js); without them the page simply shows no long tasks.
 */
export function createRoutes({ listJobs = null, cancelJob = null } = {}) {
  return [
    { method: 'GET', pattern: /^\/api\/workspace\/summary$/, handler: (request, env, user) => summary(env, user, listJobs) },
    { method: 'POST', pattern: /^\/api\/workspace\/approvals\/((?:apr|mem)_\w+)$/, handler: decide },
    { method: 'POST', pattern: /^\/api\/workspace\/jobs\/(\w+)\/cancel$/, handler: async (request, env, user, match) => {
      if (!cancelJob) throw new HttpError(404, 'not_found');
      await cancelJob(env, user, match[1]);
      return json({ id: match[1] });
    } },
    { method: 'GET', pattern: /^\/api\/workspace\/settings$/, handler: async (request, env, user) => json(await readSettings(env.HQ_DB, user)) },
    { method: 'POST', pattern: /^\/api\/workspace\/settings$/, handler: writeSetting },
    { method: 'GET', pattern: /^\/api\/workspace\/files\/(\w+)$/, handler: download },
  ];
}
export const routes = createRoutes();

// Tasks, updates, reminders and the follow-up rule: when a task passes its follow-up time with
// no update, the requester is told once (escalation) and the assignee is reminded.
import { newId, nowIso, HttpError } from './util.js';
import { logEvent, userActor } from './events.js';
import { requirePermission, visibilityWhere } from './permissions.js';
import { getSetting } from './settings.js';

export async function createTask(db, user, input) {
  await requirePermission(db, user, 'task.write');
  const title = String(input.title || '').trim();
  if (!title) throw new HttpError(400, 'bad_request', 'title is required');
  if (input.assigneeId) {
    const a = await db.prepare('SELECT id FROM users WHERE id = ? AND active = 1').bind(input.assigneeId).first();
    if (!a) throw new HttpError(400, 'bad_request', 'unknown assignee');
  }
  const id = newId('tsk');
  const at = nowIso();
  await db.prepare(`INSERT INTO tasks (id, title, details, priority, assignee_id, requester_id, project_id, due_at, follow_up_at, last_update_at, source_ref, visibility, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, title, input.details || null, input.priority || 'normal', input.assigneeId || null, user.id, input.projectId || null,
      input.dueAt || null, input.followUpAt || input.dueAt || null, at, input.sourceRef || null, input.visibility || 'shared', at).run();
  await logEvent(db, { actor: userActor(user), type: 'task.created', subjectKind: 'task', subjectId: id, data: { assignee: input.assigneeId || null, due: input.dueAt || null } });
  return getTask(db, user, id);
}

export async function getTask(db, user, id) {
  const scope = await requirePermission(db, user, 'task.read');
  const v = visibilityWhere(scope, user);
  // tasks have no owner_id column: a private task belongs to its requester
  const sql = v.sql.replace('owner_id', 'requester_id');
  return db.prepare(`SELECT * FROM tasks WHERE id = ? AND ${sql}`).bind(id, ...v.args).first();
}

export async function listTasks(db, user, { status = null, assigneeId = null } = {}) {
  const scope = await requirePermission(db, user, 'task.read');
  const v = visibilityWhere(scope, user);
  const conds = [v.sql.replace('owner_id', 'requester_id')];
  const args = [...v.args];
  if (status) { conds.push('status = ?'); args.push(status); } else conds.push("status NOT IN ('done','cancelled')");
  if (assigneeId) { conds.push('assignee_id = ?'); args.push(assigneeId); }
  const res = await db.prepare(`SELECT * FROM tasks WHERE ${conds.join(' AND ')} ORDER BY COALESCE(due_at, '9999') LIMIT 200`).bind(...args).all();
  return res.results || [];
}

export async function addTaskUpdate(db, user, taskId, { text, status = null, followUpAt = undefined }) {
  await requirePermission(db, user, 'task.write');
  const task = await getTask(db, user, taskId);
  if (!task) throw new HttpError(404, 'not_found');
  const at = nowIso();
  await db.prepare('INSERT INTO task_updates (id, task_id, author_id, text, created_at) VALUES (?,?,?,?,?)').bind(newId('upd'), taskId, user.id, String(text || '').trim() || '(status change)', at).run();
  const closed = status === 'done' || status === 'cancelled';
  await db.prepare('UPDATE tasks SET last_update_at = ?, status = COALESCE(?, status), follow_up_at = ?, escalated_at = NULL, closed_at = ? WHERE id = ?')
    .bind(at, status, closed ? null : (followUpAt === undefined ? task.follow_up_at : followUpAt), closed ? at : null, taskId).run();
  await logEvent(db, { actor: userActor(user), type: closed ? 'task.closed' : 'task.updated', subjectKind: 'task', subjectId: taskId, data: { status } });
  return getTask(db, user, taskId);
}

/** Called by the scheduler. Returns the notices to deliver; marks each task so it escalates once per missed follow-up. */
export async function runFollowUps(db, nowMs = Date.now()) {
  const now = nowIso(nowMs);
  const res = await db.prepare(`SELECT * FROM tasks WHERE status NOT IN ('done','cancelled') AND follow_up_at IS NOT NULL
      AND follow_up_at <= ? AND last_update_at <= follow_up_at AND escalated_at IS NULL`).bind(now).all();
  const notices = [];
  for (const t of res.results || []) {
    // "stop following this project" is a setting (system or project); a switched-off task is left untouched
    if (!(await getSetting(db, 'feature.auto_followups', { projectId: t.project_id, taskId: t.id }, true))) continue;
    await db.prepare('UPDATE tasks SET escalated_at = ? WHERE id = ?').bind(now, t.id).run();
    if (t.assignee_id) notices.push({ userId: t.assignee_id, kind: 'task_reminder', taskId: t.id, title: t.title });
    if (t.requester_id && t.requester_id !== t.assignee_id) notices.push({ userId: t.requester_id, kind: 'task_no_update', taskId: t.id, title: t.title });
    await logEvent(db, { type: 'task.escalated', subjectKind: 'task', subjectId: t.id, data: { follow_up_at: t.follow_up_at } });
  }
  return notices;
}

export async function createReminder(db, user, { text, dueAt, forUserId = null, taskId = null }) {
  await requirePermission(db, user, 'task.write');
  if (!text || !dueAt) throw new HttpError(400, 'bad_request', 'text and dueAt are required');
  const id = newId('rem');
  await db.prepare('INSERT INTO reminders (id, user_id, text, due_at, task_id, created_at) VALUES (?,?,?,?,?,?)').bind(id, forUserId || user.id, text, dueAt, taskId, nowIso()).run();
  await logEvent(db, { actor: userActor(user), type: 'reminder.created', subjectKind: 'reminder', subjectId: id });
  return id;
}
export async function dueReminders(db, nowMs = Date.now()) {
  const now = nowIso(nowMs);
  const res = await db.prepare('SELECT * FROM reminders WHERE sent_at IS NULL AND due_at <= ?').bind(now).all();
  for (const r of res.results || []) await db.prepare('UPDATE reminders SET sent_at = ? WHERE id = ?').bind(now, r.id).run();
  return res.results || [];
}

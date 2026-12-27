// The office roles at work: who is on duty in a turn, and the two checks that belong to nobody else,
// what stands still (operations manager) and what collides (coordination officer). Read from the records, no model.
import { listRoles, startRole, finishRole } from '../roles.js';
import { getSetting } from '../settings.js';
import { listTasks } from '../tasks.js';
import { contentWords } from './text.js';
import { openGaps } from './gaps.js';
import { projectList } from './projects.js';
import { waitingReview, builtOnOlder } from './depend.js';

const DAY = 864e5, SILENT_DAYS = 7, APPROVAL_DAYS = 2, IDLE_PROJECT_DAYS = 30;

/** Who works in this turn. A role starts once, when its work really starts. */
export function dutyRoster(ctx) {
  const working = new Set();
  let rows = null;
  const find = async (name) => (rows ||= await listRoles(ctx.db, ctx.user)).find((r) => r.name === name) || null;
  const self = {
    find,
    working: (name) => working.has(name),
    /** The role when it is switched off, everywhere or for this project or conversation, else null. */
    async off(name) {
      const row = await find(name);
      return row && (row.status === 'disabled' || (await getSetting(ctx.db, 'feature.' + name, { projectId: ctx.conv.project_id, taskId: ctx.conv.id }, true)) === false) ? row : null;
    },
    async begin(name) {
      if (working.has(name) || !(await find(name))) return;
      await startRole(ctx.db, name, { taskRef: ctx.messageId });
      working.add(name);
    },
    async end(outcome = 'done', name = null) {
      for (const n of name ? [name] : [...working]) if (working.delete(n)) await finishRole(ctx.db, n, { taskRef: ctx.messageId, outcome });
    },
    /** Whose answer it is: only somebody who began the work, null when nobody did. */
    async credit(name) { const row = name && await find(name); ctx.by = row ? { name: row.name, title: row.definition.title_ar } : null; },
    /** The executive role a tool belongs to. */
    async owner(tool) { await find(''); return rows.find((r) => r.department === 'executive' && r.definition.tools.includes(tool))?.name || null; },
  };
  return self;
}

const seen = (ctx, rows) => {
  const list = ctx.group ? rows.filter((r) => r.visibility === 'shared') : rows;
  if (list.some((r) => r.visibility !== 'shared')) ctx.visibility = 'restricted';
  return list;
};
const line = (ctx, t) => ({ id: t.id, title: t.title, who: ctx.users.find((u) => u.id === t.assignee_id)?.name || null, due: t.due_at, last_update: String(t.last_update_at || t.created_at).slice(0, 10) });

/** What stands still: late tasks, tasks nobody touched for a week, approvals waiting for this person, open projects without movement. */
export async function workReview(ctx, nowMs = Date.now()) {
  const ago = (days) => new Date(nowMs - days * DAY).toISOString(), now = new Date(nowMs).toISOString();
  const tasks = seen(ctx, await listTasks(ctx.db, ctx.user));
  const late = tasks.filter((t) => t.due_at && t.due_at < now);
  const silent = tasks.filter((t) => !late.includes(t) && (t.last_update_at || t.created_at) < ago(SILENT_DAYS) && !(t.due_at && t.due_at > now));
  const approvals = ctx.group ? 0 : (await ctx.db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending' AND created_at < ? AND (approver_id = ? OR (approver_id IS NULL AND ? = 'owner'))").bind(ago(APPROVAL_DAYS), ctx.user.id, ctx.user.role).first()).n;
  const { projects, hidden } = await projectList(ctx.db, ctx.user, { sharedOnly: ctx.group });
  if (hidden) ctx.visibility = 'restricted';
  const idle = projects.filter((p) => p.state === 'open' && p.last_activity < ago(IDLE_PROJECT_DAYS).slice(0, 10));
  return { late: late.map((t) => line(ctx, t)), silent: silent.map((t) => line(ctx, t)), approvals_waiting_for_you: approvals, idle_projects: idle.map((p) => ({ id: p.id, name: p.name, last_activity: p.last_activity })) };
}

/** What collides: work built on something that changed, tasks that look the same, tasks with no one, work left on closed projects, figures that contradict each other. */
export async function coordinationCheck(ctx) {
  const tasks = seen(ctx, await listTasks(ctx.db, ctx.user));
  const said = tasks.map((t) => new Set(contentWords(t.title)));
  const same = [];
  for (let i = 0; i < tasks.length; i++) for (let j = i + 1; j < tasks.length; j++) {
    if ([i, j].every((k) => tasks[k].source_ref?.startsWith('website:'))) continue;     // each is another visitor
    if ((tasks[i].project_id || null) !== (tasks[j].project_id || null)) continue;
    const common = [...said[i]].filter((w) => said[j].has(w)).length;
    if (common >= 2 && common / Math.max(said[i].size, said[j].size) >= 0.75) same.push([line(ctx, tasks[i]), line(ctx, tasks[j])]);
  }
  const { projects, hidden } = await projectList(ctx.db, ctx.user, { sharedOnly: ctx.group });
  if (hidden) ctx.visibility = 'restricted';
  const closed = projects.filter((p) => ['done', 'cancelled', 'on_hold'].includes(p.state) && p.open_tasks > 0);
  const gaps = ctx.group ? [] : (await openGaps(ctx.db, ctx.user)).filter((g) => g.why === 'contradiction');
  const waiting = seen(ctx, await waitingReview(ctx.db, ctx.user, { sharedOnly: ctx.group })), older = seen(ctx, await builtOnOlder(ctx.db, ctx.user, { sharedOnly: ctx.group }));
  return { needs_review: waiting.map(({ visibility, assignee, ...f }) => ({ ...f, who: ctx.users.find((u) => u.id === assignee)?.name || null })), built_on_older: older.map(({ visibility, ...l }) => l), look_the_same: same.slice(0, 20), nobody_assigned: tasks.filter((t) => !t.assignee_id).map((t) => line(ctx, t)), open_tasks_on_closed_projects: closed.map((p) => ({ id: p.id, name: p.name, state: p.state, open_tasks: p.open_tasks })), contradictions: gaps.map((g) => g.question) };
}

const block = (title, rows) => (rows.length ? `${title} (${rows.length}):\n${rows.slice(0, 7).map((r) => '- ' + r).join('\n')}${rows.length > 7 ? '\n- وغيرها' : ''}` : '');
const task = (t) => `${t.title}${t.who ? ` (${t.who})` : ''}`;
const taskItems = (rows) => rows.map((t) => ({ kind: 'task', id: t.id, title: t.title }));
const linkedItems = (rows) => rows.map((r) => ({ kind: r.kind, id: r.id, title: r.title }));
const projectItems = (rows) => rows.map((p) => ({ kind: 'project', id: p.id, title: p.name, visibility: 'shared' }));

export const reviewItems = (r) => [...taskItems([...r.late, ...r.silent]), ...projectItems(r.idle_projects)];
export const reviewText = (r) => [
  block('متأخر عن موعده', r.late.map((t) => `${task(t)}، الموعد ${t.due.slice(0, 10)}`)),
  block('ما تحدث من أسبوع أو أكثر', r.silent.map((t) => `${task(t)}، آخر تحديث ${t.last_update}`)),
  r.approvals_waiting_for_you ? `ينتظر موافقتك من يومين أو أكثر: ${r.approvals_waiting_for_you}` : '',
  block('مشاريع شغالة بدون حركة من شهر', r.idle_projects.map((p) => `${p.name}، آخر حركة ${p.last_activity}`)),
].filter(Boolean).join('\n\n') || 'ماكو شغل متأخر أو واقف بالسجلات.';

export const coordinationItems = (r) => [...linkedItems([...r.needs_review, ...r.built_on_older]), ...taskItems([...r.look_the_same.flat(), ...r.nobody_assigned]), ...projectItems(r.open_tasks_on_closed_projects)];
export const coordinationText = (r, stateNames) => [
  block('يحتاج مراجعة لأن شي يعتمد عليه تغير', r.needs_review.map((f) => `${f.title}${f.who ? ` (${f.who}${f.received ? '' : '، بعده ما شاف التنبيه'})` : ''}، بسبب ${f.because}: ${f.what}`)),
  block('مبني على نسخة أقدم', r.built_on_older.map((l) => `${l.title}، يعتمد على ${l.built_on}`)),
  block('مهام تشبه بعضها، ممكن مكررة', r.look_the_same.map(([a, b]) => `${task(a)} / ${task(b)}`)),
  block('مهام بدون شخص مسؤول', r.nobody_assigned.map((t) => t.title)),
  block('مشاريع مو شغالة وبعدها بيها مهام مفتوحة', r.open_tasks_on_closed_projects.map((p) => `${p.name} (${stateNames[p.state]})، مهام: ${p.open_tasks}`)),
  block('معلومات تتعارض', r.contradictions),
].filter(Boolean).join('\n\n') || 'ما لكيت تعارض أو شغل مكرر بالسجلات.';

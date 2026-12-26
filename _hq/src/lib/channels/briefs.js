// T-017, rule-based part: a personal morning brief and evening summary from tasks and approvals.
// No model call. Reads use the task permissions, so each person sees only what they may see.
import { nowIso } from '../util.js';
import { requirePermission, visibilityWhere } from '../permissions.js';
import { getSetting } from '../settings.js';
import { listTasks } from '../tasks.js';
import { addNotice } from './notices.js';

const BAGHDAD_MS = 3 * 3600e3;          // UTC+3 all year
const DAY = 24 * 3600e3;
const SLOTS = [{ name: 'morning', from: 7, to: 11 }, { name: 'evening', from: 18, to: 22 }];

const section = (title, tasks) => (tasks.length ? `${title} (${tasks.length}):\n` + tasks.slice(0, 7).map((t) => '• ' + t.title).join('\n') + (tasks.length > 7 ? '\n• وغيرها' : '') : '');

async function closedBetween(db, user, from, to) {
  const v = visibilityWhere(await requirePermission(db, user, 'task.read'), user);
  const res = await db.prepare(`SELECT title FROM tasks WHERE status = 'done' AND closed_at >= ? AND closed_at < ? AND (assignee_id = ? OR requester_id = ?)
      AND ${v.sql.replace('owner_id', 'requester_id')} ORDER BY closed_at LIMIT 50`).bind(from, to, user.id, user.id, ...v.args).all();
  return res.results || [];
}

async function briefText(db, user, slot, dayStart, dayEnd) {
  const mine = (t) => t.assignee_id === user.id || (!t.assignee_id && t.requester_id === user.id);
  const open = await listTasks(db, user);
  const late = open.filter((t) => mine(t) && t.due_at && t.due_at < dayStart);
  const today = open.filter((t) => mine(t) && t.due_at && t.due_at >= dayStart && t.due_at < dayEnd);
  const silent = open.filter((t) => t.requester_id === user.id && !mine(t) && (t.escalated_at || (t.due_at && t.due_at < dayStart)));
  const approvals = (await db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending' AND approver_id = ?").bind(user.id).first()).n;
  const parts = [];
  if (slot === 'evening') parts.push(section('✅ خلص اليوم', await closedBetween(db, user, dayStart, dayEnd)));
  parts.push(section('⚠️ متأخر عندك', late), section(slot === 'morning' ? '📌 لليوم' : '📌 باقي من شغل اليوم', today), section('⏳ طلبته وينتظر تحديث', silent), approvals ? `🖊️ ينتظر موافقتك: ${approvals}` : '');
  const body = parts.filter(Boolean).join('\n\n');
  return body && (slot === 'morning' ? 'صباح الخير، هذا موجزك:' : 'ملخص اليوم:') + '\n\n' + body;
}

/** Once per person per slot; nothing is sent when there is nothing to say. */
export async function runBriefs(env, nowMs = Date.now()) {
  const db = env.HQ_DB;
  const local = new Date(nowMs + BAGHDAD_MS);
  const slot = SLOTS.find((s) => local.getUTCHours() >= s.from && local.getUTCHours() < s.to);
  if (!slot || !await getSetting(db, 'feature.automations', {}, true) || await getSetting(db, 'work.background_paused', {}, false)) return;
  const push = await getSetting(db, 'feature.notifications', {}, true);
  const date = local.toISOString().slice(0, 10);
  const startMs = Date.parse(date + 'T00:00:00Z') - BAGHDAD_MS;
  const users = await db.prepare('SELECT * FROM users WHERE active = 1').all();
  for (const user of users.results || []) {
    const sourceKey = `brief:${slot.name}:${user.id}:${date}`;
    if (await db.prepare('SELECT 1 FROM notices WHERE source_key = ?').bind(sourceKey).first()) continue;
    const text = await briefText(db, user, slot.name, nowIso(startMs), nowIso(startMs + DAY));
    if (text) await addNotice(env, { sourceKey, user, kind: 'brief_' + slot.name, text, atMs: nowMs, push });
  }
}

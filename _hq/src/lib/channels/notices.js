// Notices: what a person should be told. Listed in the workspace; a copy goes to their private Telegram chat.
import { newId, nowIso } from '../util.js';
import { requirePermission } from '../permissions.js';
import { getSetting } from '../settings.js';
import { outboxStatements } from './outbox.js';

const PUSH_MAX_AGE_MS = 24 * 3600e3;    // an old backlog is listed, never pushed all at once

const TEXT = {
  reminder: (n) => `⏰ تذكير: ${n.text}`,
  task_reminder: (n) => `📌 مهمتك تنتظر تحديث: ${n.title}`,
  task_no_update: (n) => `⚠️ ماكو تحديث على المهمة: ${n.title}`,
};

/** Stores a notice once per source key and queues its Telegram copy when that is allowed. */
export async function addNotice(env, { sourceKey, user, kind, text, taskId = null, atMs, push }) {
  const db = env.HQ_DB;
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO notices (id, source_key, user_id, kind, text, task_id, created_at) VALUES (?,?,?,?,?,?,?)').bind(newId('ntc'), sourceKey, user.id, kind, text, taskId, nowIso(atMs)),
    ...(push && user.telegram_id && env.TELEGRAM_BOT_TOKEN ? outboxStatements(db, { key: 'notice:' + sourceKey, chatId: user.telegram_id, userId: user.id, text, nowMs: atMs }) : []),
  ]);
}

/** Turns the core's notice.pending events into notices, each exactly once. */
export async function collectNotices(env, nowMs = Date.now()) {
  const db = env.HQ_DB;
  const push = await getSetting(db, 'feature.notifications', {}, true);
  const res = await db.prepare(`SELECT e.id AS event_id, e.at, e.data, u.id, u.telegram_id FROM events e JOIN users u ON u.id = e.subject_id AND u.active = 1
      WHERE e.type = 'notice.pending' AND NOT EXISTS (SELECT 1 FROM notices n WHERE n.source_key = e.id) ORDER BY e.at LIMIT 100`).all();
  for (const e of res.results || []) {
    const data = JSON.parse(e.data);
    const text = (TEXT[data.kind] || ((n) => n.text || n.title || ''))(data).trim() || 'إشعار جديد';
    await addNotice(env, { sourceKey: e.event_id, user: e, kind: data.kind || 'notice', text, taskId: data.taskId || null, atMs: Date.parse(e.at), push: push && nowMs - Date.parse(e.at) < PUSH_MAX_AGE_MS });
  }
}

export async function listNotices(db, user, { unread = false } = {}) {
  await requirePermission(db, user, 'notice.read');
  const res = await db.prepare(`SELECT n.id, n.kind, n.text, n.task_id, n.created_at, n.read_at,
      (SELECT o.status FROM channel_outbox o WHERE o.dedupe_key = 'notice:' || n.source_key || ':t0') AS telegram
      FROM notices n WHERE n.user_id = ? ${unread ? 'AND n.read_at IS NULL' : ''} ORDER BY n.created_at DESC LIMIT 100`).bind(user.id).all();
  return res.results || [];
}
export async function markNoticeRead(db, user, id) {
  await requirePermission(db, user, 'notice.read');
  const res = await db.prepare('UPDATE notices SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?').bind(nowIso(), id, user.id).run();
  return res.meta.changes === 1;
}

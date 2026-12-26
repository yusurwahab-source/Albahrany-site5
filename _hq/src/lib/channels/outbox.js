// Everything that leaves goes through the outbox: written first, then sent, with its delivery status.
// Delivery is at least once: if Telegram takes a message but its answer is lost, the message is sent again.
import { nowIso } from './../util.js';
import { logEvent } from '../events.js';
import { telegram, TEXT_LIMIT, UPLOAD_LIMIT } from './telegram-api.js';

const MAX_ATTEMPTS = 6;
const LEASE_MS = 3 * 60e3;
const MAX_PER_RUN = 40;

/** Splits at line breaks, then spaces, then anywhere (never inside a surrogate pair). */
export function splitText(text, limit = TEXT_LIMIT) {
  const parts = [];
  let rest = String(text).trim();
  while (rest.length > limit) {
    const head = rest.slice(0, limit);
    let cut = head.lastIndexOf('\n');
    if (cut < limit / 2) cut = head.lastIndexOf(' ');
    if (cut < limit / 2) cut = /[\uD800-\uDBFF]$/.test(head) ? limit - 1 : limit;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Statements that queue a text (and files) for a chat. The same key is queued once, ever. */
export function outboxStatements(db, { key, chatId, userId = null, text = '', files = [], replyTo = null, nowMs = Date.now() }) {
  const sql = `INSERT OR IGNORE INTO channel_outbox (dedupe_key, chat_id, user_id, kind, text, file, reply_to, created_at) VALUES (?,?,?,?,?,?,?,?)`;
  const at = nowIso(nowMs);
  return [
    ...splitText(text).map((t, i) => db.prepare(sql).bind(`${key}:t${i}`, String(chatId), userId, 'text', t, null, i ? null : replyTo, at)),
    ...files.map((f, i) => db.prepare(sql).bind(`${key}:f${i}`, String(chatId), userId, 'file', null, JSON.stringify({ versionId: f.versionId, name: f.name }), null, at)),
  ];
}

const fileProblem = (name) => `ما كدرت أرسل الملف «${name}» هنا. تلگاه بمساحة العمل.`;

async function sendRow(env, deps, tg, row) {
  if (row.kind === 'text') {
    return tg.call('sendMessage', { chat_id: row.chat_id, text: row.text, ...(row.reply_to ? { reply_parameters: { message_id: row.reply_to, allow_sending_without_reply: true } } : {}) });
  }
  const { versionId, name } = JSON.parse(row.file);
  let file = null;
  try {
    const user = await env.HQ_DB.prepare('SELECT * FROM users WHERE id = ? AND active = 1').bind(row.user_id).first();
    file = deps.getFile && user ? await deps.getFile(env, user, versionId) : null;
  } catch (e) { if (!(e.status >= 400 && e.status < 500)) throw e; }
  if (!file || file.bytes.byteLength > UPLOAD_LIMIT) return tg.call('sendMessage', { chat_id: row.chat_id, text: fileProblem(name) });
  const form = new FormData();
  form.set('chat_id', row.chat_id);
  form.set('document', new File([file.bytes], file.name || name, { type: file.mime || 'application/octet-stream' }));
  return tg.call('sendDocument', form);
}

/** A group turned into a supergroup gets a new id: move its connection and anything waiting. */
export async function migrateGroup(db, oldId, newId, nowMs = Date.now()) {
  await db.batch([
    db.prepare(`INSERT OR REPLACE INTO telegram_groups (chat_id, title, status, decided_by, updated_at)
      SELECT ?, title, status, decided_by, ? FROM telegram_groups WHERE chat_id = ?`).bind(String(newId), nowIso(nowMs), String(oldId)),
    db.prepare("UPDATE telegram_groups SET status = 'disconnected', updated_at = ? WHERE chat_id = ?").bind(nowIso(nowMs), String(oldId)),
    db.prepare("UPDATE channel_outbox SET chat_id = ?, reply_to = NULL WHERE chat_id = ? AND status IN ('pending','sending')").bind(String(newId), String(oldId)),
  ]);
}

/** Sends what is due, oldest first in each chat; a waiting message holds back the later ones of its chat only. */
export async function flushOutbox(env, deps = {}, nowMs = Date.now()) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const db = env.HQ_DB;
  const tg = telegram(env, deps.fetch);
  const started = Date.now();
  const due = `((o.status = 'pending' AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?1)) OR (o.status = 'sending' AND o.lease_until <= ?1))
    AND NOT EXISTS (SELECT 1 FROM channel_outbox p WHERE p.chat_id = o.chat_id AND p.id < o.id AND p.status IN ('pending','sending'))`;
  for (let i = 0; i < MAX_PER_RUN; i++) {
    const nowAt = nowMs + Date.now() - started;
    const now = nowIso(nowAt);
    const row = await db.prepare(`SELECT o.* FROM channel_outbox o WHERE ${due} ORDER BY o.id LIMIT 1`).bind(now).first();
    if (!row) return;
    const claim = await db.prepare(`UPDATE channel_outbox AS o SET status = 'sending', attempts = attempts + 1, lease_until = ?2 WHERE o.id = ?3 AND ${due}`)
      .bind(now, nowIso(nowAt + LEASE_MS), row.id).run();
    if (claim.meta.changes !== 1) continue;                    // another run took it
    try {
      const res = await sendRow(env, deps, tg, row);
      await db.prepare("UPDATE channel_outbox SET status = 'sent', external_message_id = ?, sent_at = ?, error = NULL WHERE id = ?").bind(res.message_id, now, row.id).run();
    } catch (e) {
      const attempts = row.attempts + 1;
      if (e.migrateTo) await migrateGroup(db, row.chat_id, e.migrateTo, nowAt);
      const stop = e.permanent || attempts >= MAX_ATTEMPTS;
      const waitMs = e.migrateTo ? 0 : e.retryAfter ? e.retryAfter * 1000 : 30e3 * 2 ** (attempts - 1);
      await db.prepare('UPDATE channel_outbox SET status = ?, next_attempt_at = ?, error = ? WHERE id = ?')
        .bind(stop ? 'failed' : 'pending', stop ? null : nowIso(nowAt + waitMs), String(e.message).slice(0, 300), row.id).run();
      if (stop) await logEvent(db, { type: 'channel.delivery_failed', subjectKind: 'user', subjectId: row.user_id, data: { channel: 'telegram', outboxId: row.id, code: e.code || 0 } });
    }
  }
}

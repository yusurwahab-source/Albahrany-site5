// Conversations, messages, projects and the question waiting for an answer.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission } from '../permissions.js';
import { clean, norm } from './text.js';

const CHANNELS = ['workspace', 'telegram_private', 'telegram_group', 'email'];
export const isGroup = (conv) => conv.channel === 'telegram_group';

export async function openConversation(db, user, { conversationId, channel = 'workspace', externalId = null, externalMessageId = null }) {
  if (!CHANNELS.includes(channel)) throw new HttpError(400, 'bad_request', 'unknown channel');
  const ext = externalId === null || externalId === undefined ? null : String(externalId);
  let c = null;
  if (conversationId) {
    c = await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(String(conversationId)).first();
    if (!c) throw new HttpError(404, 'not_found', 'not_found');
  } else if (ext !== null) {
    c = await db.prepare('SELECT * FROM conversations WHERE channel = ? AND external_id = ?').bind(channel, ext).first();
  } else if (externalMessageId) {
    // the first message of a new conversation, sent again after a lost connection
    c = await db.prepare('SELECT c.* FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.external_message_id = ? AND m.sender_id = ? AND c.channel = ?').bind(String(externalMessageId), user.id, channel).first();
  }
  if (!c) {
    const id = newId('cnv');
    await db.prepare('INSERT INTO conversations (id, channel, external_id, user_id, created_at) VALUES (?,?,?,?,?) ON CONFLICT (channel, external_id) DO NOTHING')
      .bind(id, channel, ext, channel === 'telegram_group' ? null : user.id, nowIso()).run();
    c = ext === null ? await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first()
      : await db.prepare('SELECT * FROM conversations WHERE channel = ? AND external_id = ?').bind(channel, ext).first();
  }
  // a private conversation belongs to one person; a group one is reached only through the group channel
  if (isGroup(c) ? channel !== 'telegram_group' : c.user_id !== user.id) throw new HttpError(404, 'not_found', 'not_found');
  return c;
}

/** Stores the inbound message. Returns null when this channel message was already stored. */
export async function storeInbound(db, conv, user, { text, attachments, externalMessageId = null, replyTo = null, trust = 'internal', role = null }) {
  const id = newId('msg');
  const r = await db.prepare(`INSERT INTO messages (id, conversation_id, direction, sender_id, trust, external_message_id, reply_to, text, attachments, meta, created_at)
      VALUES (?,?,'in',?,?,?,?,?,?,?,?) ON CONFLICT (conversation_id, external_message_id) DO NOTHING`)
    .bind(id, conv.id, user.id, trust, externalMessageId === null ? null : String(externalMessageId), replyTo === null ? null : String(replyTo), text, JSON.stringify(attachments), JSON.stringify(role ? { role } : {}), nowIso()).run();
  return r.meta.changes ? id : null;
}
export async function storeReply(db, conv, inboundId, out, meta) {
  await db.prepare("INSERT INTO messages (id, conversation_id, direction, trust, reply_to, text, meta, created_at) VALUES (?,?,'out','internal',?,?,?,?)")
    .bind(newId('msg'), conv.id, inboundId, out.reply, JSON.stringify({ ...meta, sources: out.sources, files: out.files, stored: out.stored, pending: out.pending, role: out.role, usd: out.cost.usd }), nowIso()).run();
}
export async function replyToDuplicate(db, conv, externalMessageId) {
  const m = await db.prepare(`SELECT i.id AS inbound, i.meta AS asked, o.id AS outbound, o.text, o.meta FROM messages i LEFT JOIN messages o ON o.reply_to = i.id AND o.direction = 'out'
      WHERE i.conversation_id = ? AND i.external_message_id = ?`).bind(conv.id, String(externalMessageId)).first();
  const meta = JSON.parse(m.meta || '{}');
  return { done: !!m.outbound, askedRole: JSON.parse(m.asked || '{}').role || null, result: { conversationId: conv.id, messageId: m.inbound, reply: m.text || '', sources: meta.sources || [], files: meta.files || [], stored: meta.stored || [], pending: meta.pending || [], role: meta.role || null, cost: { usd: meta.usd ?? null }, duplicate: true } };
}
/** Claims a message whose run was cut off. False while the first run may still be working, or when another caller claimed it. */
export async function takeOver(db, messageId, afterMs, nowMs = Date.now()) {
  const m = await db.prepare('SELECT created_at, meta FROM messages WHERE id = ?').bind(messageId).first();
  const since = JSON.parse(m.meta).claimed_at || m.created_at;
  if (nowMs - Date.parse(since) < afterMs) return false;
  return (await db.prepare('UPDATE messages SET meta = ? WHERE id = ? AND meta = ?').bind(JSON.stringify({ ...JSON.parse(m.meta), claimed_at: nowIso(nowMs) }), messageId, m.meta).run()).meta.changes === 1;
}
/** The words this person sent just before, when they were not understood or are still being worked on. */
export async function unfinished(db, conv, beforeId, user, withinMs = 120e3, nowMs = Date.now()) {
  const m = await db.prepare(`SELECT i.text, i.attachments, i.trust, i.created_at, o.meta FROM messages i LEFT JOIN messages o ON o.reply_to = i.id AND o.direction = 'out'
      WHERE i.conversation_id = ? AND i.sender_id = ? AND i.direction = 'in' AND i.rowid < (SELECT rowid FROM messages WHERE id = ?) ORDER BY i.rowid DESC LIMIT 1`).bind(conv.id, user.id, beforeId).first();
  if (!m || !m.text || m.text.length > 300 || m.trust === 'external' || m.attachments !== '[]' || nowMs - Date.parse(m.created_at) > withinMs) return null;
  return !m.meta || JSON.parse(m.meta).basis === 'unknown' ? m.text : null;
}
/** This person's last request in the conversation that failed, unless a later one was answered. Small talk and commands do not count as answers. */
export async function lastFailed(db, conv, beforeId, user, nowMs = Date.now()) {
  const r = await db.prepare(`SELECT o.meta, o.created_at FROM messages o JOIN messages i ON i.id = o.reply_to AND i.sender_id = ?
      WHERE o.conversation_id = ? AND o.direction = 'out' AND o.rowid < (SELECT rowid FROM messages WHERE id = ?) ORDER BY o.rowid DESC LIMIT 20`).bind(user.id, conv.id, beforeId).all();
  for (const o of r.results || []) {
    const meta = JSON.parse(o.meta || '{}');
    if (meta.retry) return nowMs - Date.parse(o.created_at) > 48 * 3600e3 ? null : meta.retry;
    if (meta.level && meta.basis !== 'chat') return null;
  }
  return null;
}
/** The messages before this one, oldest first. */
export async function recentMessages(db, conv, beforeId, limit = 10) {
  const r = await db.prepare(`SELECT m.*, u.name AS sender_name FROM messages m LEFT JOIN users u ON u.id = m.sender_id
      WHERE m.conversation_id = ? AND m.rowid < (SELECT rowid FROM messages WHERE id = ?) ORDER BY m.rowid DESC LIMIT ?`).bind(conv.id, beforeId, limit).all();
  return (r.results || []).reverse();
}
/** Whether these words are really a reply of the brain here that carried nothing from outside. A quote alone proves neither. */
export async function ownWords(db, conv, quote) {
  const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim(), q = flat(quote).slice(0, 150);
  const r = await db.prepare("SELECT text, meta FROM messages WHERE conversation_id = ? AND direction = 'out' ORDER BY rowid DESC LIMIT 300").bind(conv.id).all();
  const found = q ? (r.results || []).filter((m) => flat(m.text).includes(q)) : [];
  return found.length > 0 && !found.some((m) => JSON.parse(m.meta || '{}').outside);
}
export async function listConversations(db, user) {
  const r = await db.prepare(`SELECT c.id, c.channel, c.created_at, (SELECT text FROM messages WHERE conversation_id = c.id ORDER BY rowid LIMIT 1) AS title,
      (SELECT MAX(created_at) FROM messages WHERE conversation_id = c.id) AS last_at
      FROM conversations c WHERE c.user_id = ? ORDER BY last_at DESC LIMIT 50`).bind(user.id).all();
  return (r.results || []).map((c) => ({ ...c, title: String(c.title || '').slice(0, 80) }));
}
export async function listMessages(db, user, conversationId) {
  const c = await db.prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?').bind(conversationId, user.id).first();
  if (!c) throw new HttpError(404, 'not_found', 'not_found');
  const r = await db.prepare('SELECT * FROM (SELECT rowid AS n, * FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 200) ORDER BY n').bind(c.id).all();
  return (r.results || []).map((m) => {
    const meta = JSON.parse(m.meta || '{}');
    return { id: m.id, direction: m.direction, text: m.text, attachments: JSON.parse(m.attachments).map((a) => ({ name: a.name, mime: a.mime })), sources: meta.sources || [], files: meta.files || [], stored: meta.stored || [], pending: meta.pending || [], role: (m.direction === 'out' && meta.role) || null, created_at: m.created_at };
  });
}

// --- projects -------------------------------------------------------------------------------
export async function listProjects(db, user) {
  await requirePermission(db, user, 'memory.read');
  return (await db.prepare("SELECT id, name, status FROM entities WHERE kind = 'project' ORDER BY length(name) DESC LIMIT 1000").all()).results || [];
}
export async function registerProject(db, user, name) {
  await requirePermission(db, user, 'memory.write');
  const n = clean(name);
  const known = (await listProjects(db, user)).find((p) => norm(p.name) === norm(n));
  if (known) return { ...known, existed: true };
  const id = newId('ent');
  await db.prepare("INSERT INTO entities (id, kind, name, status, created_at) VALUES (?, 'project', ?, 'registered', ?)").bind(id, n, nowIso()).run();
  await logEvent(db, { actor: userActor(user), type: 'project.registered', subjectKind: 'entity', subjectId: id });
  return { id, name: n, existed: false };
}
/** Records where a project stands, as a person said it. The event keeps the state before. */
export async function setProjectState(db, user, id, state) {
  await requirePermission(db, user, 'memory.write');
  const p = await db.prepare("SELECT id, name, status FROM entities WHERE id = ? AND kind = 'project'").bind(id).first();
  if (!p) throw new HttpError(404, 'not_found', 'unknown project');
  if (p.status !== state) {
    await db.prepare('UPDATE entities SET status = ? WHERE id = ?').bind(state, id).run();
    await logEvent(db, { actor: userActor(user), type: 'project.state', subjectKind: 'entity', subjectId: id, data: { from: p.status, to: state } });
  }
  return { id, name: p.name, was: p.status };
}
export async function focusProject(db, conv, projectId) {
  if (conv.project_id === projectId) return;
  await db.prepare('UPDATE conversations SET project_id = ? WHERE id = ?').bind(projectId, conv.id).run();
  conv.project_id = projectId;
}

// --- the one open question of a person in a conversation ---------------------------------------
export async function ask(db, conv, user, { kind, title, options = [], payload }) {
  await db.prepare("UPDATE brain_pending SET status = 'dropped' WHERE conversation_id = ? AND user_id = ? AND status = 'open'").bind(conv.id, user.id).run();
  const id = newId('pnd');
  await db.prepare('INSERT INTO brain_pending (id, conversation_id, user_id, kind, title, options, payload, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, conv.id, user.id, kind, title, JSON.stringify(options), JSON.stringify(payload), nowIso()).run();
  return { kind, id, title, options };
}
export async function openQuestion(db, conv, user, nowMs = Date.now()) {
  const p = await db.prepare("SELECT * FROM brain_pending WHERE conversation_id = ? AND user_id = ? AND status = 'open' ORDER BY rowid DESC LIMIT 1").bind(conv.id, user.id).first();
  if (!p) return null;
  if (nowMs - Date.parse(p.created_at) > 48 * 3600e3) { await closeQuestion(db, p.id, 'dropped'); return null; }
  return { ...p, options: JSON.parse(p.options), payload: JSON.parse(p.payload) };
}
/** True only for the caller that closed it, so a repeated "yes" acts once. */
export async function closeQuestion(db, id, status) {
  return (await db.prepare("UPDATE brain_pending SET status = ? WHERE id = ? AND status = 'open'").bind(status, id).run()).meta.changes === 1;
}

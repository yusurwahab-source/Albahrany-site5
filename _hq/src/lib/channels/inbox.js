// Telegram inbound: accept a message once, hand it to the brain, queue the reply.
// Transport only: no AI, no memory and no business rule in this folder.
import { nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { userByTelegramId } from '../identity.js';
import { requirePermission, scopeFor } from '../permissions.js';
import { getSetting } from '../settings.js';
import { telegram, botId, DOWNLOAD_LIMIT } from './telegram-api.js';
import { botName, redeemLink } from './link.js';
import { outboxStatements, flushOutbox, migrateGroup } from './outbox.js';

const MAX_ATTEMPTS = 3;
const ALBUM_WAIT_MS = 1500;            // Telegram sends an album as separate messages
const HOUR = 3600e3;
const TEXTS = {
  hello: 'هلا بيك. اكتب أو دز ملف، والرد يوصلك هنا.',
  unsupported: 'هذا النوع من الرسائل ما أكدر أقراه. دزه نص أو صورة أو ملف.',
  voice: 'الرسائل الصوتية ما مدعومة حالياً. اكتبلي بدلها.',
  failed: 'صار خلل وما كدرت أكمل هاي الرسالة. جرب دزها مرة ثانية.',
  connected: 'تم ربط المجموعة. اذكر اسم البوت أو رد على رسالته حتى يجاوب.',
  disconnected: 'تم فصل المجموعة. ما راح أجاوب هنا.',
  linked: (name) => `هلا ${name}، تم ربط حسابك. اكتب أو دز ملف، والرد يوصلك هنا.`,
  linkedNotice: (name) => `انربط حساب تيليجرام باسم ${name}. إذا مو صاحب الاسم هو اللي ربطه، بلغ حتى نفصله.`,
  tooBig: (names) => `الملف أكبر من حد تيليجرام (20 ميگابايت): ${names}. ارفعه من مساحة العمل.`,
  groupRequest: (title) => `البوت انضاف لمجموعة «${title}» وهو ساكت بيها. إذا تريد يشتغل هناك، اكتب بالمجموعة: ‎/connect`,
};

const iso = (unixSeconds) => new Date(unixSeconds * 1000).toISOString();

/** Text with the bot's own @name removed, and whether the name was there. */
function mention(text, username) {
  if (!username) return { text, found: false };
  const re = new RegExp('@' + username.replace(/\W/g, '') + '(?![A-Za-z0-9_])', 'gi');
  return { text: text.replace(re, ' ').replace(/[ \t]{2,}/g, ' ').trim(), found: re.test(text) };
}

function fileOf(m) {
  const photo = m.photo?.length ? m.photo.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a)) : null;
  const pick = m.document ? ['document', m.document] : photo ? ['photo', photo] : m.audio ? ['audio', m.audio]
    : m.video ? ['video', m.video] : m.video_note ? ['video_note', m.video_note] : null;
  if (!pick) return null;
  const [kind, f] = pick;
  const mime = f.mime_type || { photo: 'image/jpeg', video: 'video/mp4', video_note: 'video/mp4' }[kind] || 'application/octet-stream';
  const ext = { 'image/jpeg': 'jpg', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4' }[mime] || 'bin';
  return { kind, fileId: f.file_id, uniqueId: f.file_unique_id, name: f.file_name || `${kind}-${m.message_id}.${ext}`, mime, size: f.file_size || 0 };
}

async function hex256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function storeFile(env, tg, user, f, nowMs) {
  const db = env.HQ_DB;
  let row = await db.prepare('SELECT * FROM telegram_files WHERE user_id = ? AND file_unique_id = ?').bind(user.id, f.uniqueId).first();
  if (!row) {
    const bytes = await tg.download(f.fileId);
    const sha256 = await hex256(bytes);
    // The brain accepts only keys under inbox/<user id>/.
    const key = `inbox/${user.id}/telegram/${f.uniqueId.replace(/[^\w-]/g, '_')}`;
    await env.HQ_FILES.put(key, bytes, { httpMetadata: { contentType: f.mime } });
    await db.prepare('INSERT OR IGNORE INTO telegram_files (user_id, file_unique_id, r2_key, mime, bytes, sha256, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(user.id, f.uniqueId, key, f.mime, bytes.byteLength, sha256, nowIso(nowMs)).run();
    row = { r2_key: key, bytes: bytes.byteLength, sha256 };
  }
  return { r2Key: row.r2_key, name: f.name, mime: f.mime, kind: f.kind, bytes: row.bytes, sha256: row.sha256 };
}

/** The brain lists the files it has just filed; the sender has those already, so they are not sent back. */
async function notJustSent(db, files, attachments) {
  if (!files.length || !attachments.length) return files;
  const own = await db.prepare(`SELECT id FROM document_versions WHERE sha256 IN (${attachments.map(() => '?').join(',')})`).bind(...attachments.map((a) => a.sha256)).all();
  const ids = new Set((own.results || []).map((r) => r.id));
  return files.filter((f) => !ids.has(f.versionId));
}

async function tellAdmins(db, notice, exceptId = null) {
  const admins = await db.prepare("SELECT u.id FROM users u JOIN permissions p ON p.role = u.role AND p.action = 'admin.users' WHERE u.active = 1").all();
  for (const a of admins.results || []) {
    if (a.id !== exceptId) await logEvent(db, { type: 'notice.pending', subjectKind: 'user', subjectId: a.id, data: { userId: a.id, ...notice } });
  }
}

/** Records one update. Returns the chat id when there is something to process, else null. */
export async function acceptUpdate(env, update, nowMs = Date.now()) {
  const db = env.HQ_DB;
  const m = update?.message;                                 // edits and every other update type are ignored
  if (!m?.chat || !Number.isInteger(m.message_id)) return null;
  const chatId = String(m.chat.id);
  const isPrivate = m.chat.type === 'private';
  if (m.migrate_to_chat_id) { await migrateGroup(db, chatId, m.migrate_to_chat_id, nowMs); return null; }

  const store = async (status, { reason = null, user = null } = {}) => {
    const res = await db.prepare(`INSERT OR IGNORE INTO telegram_inbox (chat_id, message_id, update_id, sender_id, user_id, media_group_id, status, reason, payload, sent_at, received_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(chatId, m.message_id, update.update_id ?? null, m.from ? String(m.from.id) : null, user?.id || null, m.media_group_id || null, status, reason,
        status === 'received' ? JSON.stringify(m) : null, m.date ? iso(m.date) : null, nowIso(nowMs)).run();
    return res.meta.changes === 1;
  };

  // Loop guard: nothing written by a bot (ours included) or on behalf of a channel is ever answered.
  if (!m.from || m.from.is_bot || m.sender_chat) { await store('dropped', { reason: 'not_a_person' }); return null; }

  // A personal link: Telegram sends its code as "/start <code>". Only in a private chat, never forwarded.
  const code = isPrivate && !m.forward_origin && String(m.text || '').match(/^\/start ([\w-]{20,64})$/)?.[1];
  const linked = code && await redeemLink(db, code, String(m.from.id), nowMs);
  if (linked) {
    await store('done', { user: linked, reason: 'linked' });
    await db.batch(outboxStatements(db, { key: `reply:${chatId}:${m.message_id}`, chatId, userId: linked.id, text: TEXTS.linked(linked.name), nowMs }));
    await tellAdmins(db, { kind: 'telegram_linked', text: TEXTS.linkedNotice(linked.name) }, linked.id);
    return chatId;
  }

  const user = await userByTelegramId(db, m.from.id);
  if (!user) {
    const seen = await db.prepare("SELECT 1 FROM telegram_inbox WHERE sender_id = ? AND reason = 'unknown_sender' AND received_at > ? LIMIT 1").bind(String(m.from.id), nowIso(nowMs - HOUR)).first();
    const isNew = await store('dropped', { reason: 'unknown_sender' });
    if (isNew && !seen) await logEvent(db, { type: 'access.denied', data: { channel: 'telegram', telegramId: String(m.from.id), chatId, reason: 'unknown_sender' } });
    return null;
  }

  const raw = String(m.text ?? m.caption ?? '');
  const named = mention(raw, isPrivate ? null : await botName(env));
  if (isPrivate) return (await store('received', { user })) ? chatId : null;

  // Groups. Silent until an administrator writes /connect there; then only when addressed.
  const command = named.text.match(/^\/(connect|disconnect)\s*$/)?.[1];
  if (command && await scopeFor(db, user, 'admin.users')) {
    if (!await store('done', { user, reason: command })) return null;
    const status = command === 'connect' ? 'connected' : 'disconnected';
    await db.batch([
      db.prepare(`INSERT INTO telegram_groups (chat_id, title, status, decided_by, updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT (chat_id) DO UPDATE SET title = excluded.title, status = excluded.status, decided_by = excluded.decided_by, updated_at = excluded.updated_at`)
        .bind(chatId, m.chat.title || '', status, user.id, nowIso(nowMs)),
      ...outboxStatements(db, { key: `reply:${chatId}:${m.message_id}`, chatId, userId: user.id, text: TEXTS[status], nowMs }),
    ]);
    await logEvent(db, { actor: userActor(user), type: 'channel.group_' + status, subjectKind: 'telegram_group', subjectId: chatId });
    return chatId;
  }
  const group = await db.prepare('SELECT status FROM telegram_groups WHERE chat_id = ?').bind(chatId).first();
  if (group?.status !== 'connected') {
    await store('dropped', { user, reason: 'group_not_connected' });
    const added = group ? null : await db.prepare('INSERT OR IGNORE INTO telegram_groups (chat_id, title, updated_at) VALUES (?,?,?)').bind(chatId, m.chat.title || '', nowIso(nowMs)).run();
    if (added?.meta.changes === 1) {
      await tellAdmins(db, { kind: 'group_request', text: TEXTS.groupRequest(m.chat.title || chatId) });
    }
    return null;
  }
  const albumAddressed = m.media_group_id && await db.prepare("SELECT 1 FROM telegram_inbox WHERE chat_id = ? AND media_group_id = ? AND status IN ('received','processing','done') LIMIT 1").bind(chatId, m.media_group_id).first();
  const addressed = named.found || m.reply_to_message?.from?.id === botId(env) || albumAddressed;
  if (!addressed) { await store('ignored', { user, reason: 'not_addressed' }); return null; }
  return (await store('received', { user })) ? chatId : null;
}

const DUE = `((i.status = 'received' AND (i.next_attempt_at IS NULL OR i.next_attempt_at <= ?1)) OR (i.status = 'processing' AND i.lease_until <= ?1))
  AND NOT EXISTS (SELECT 1 FROM telegram_inbox p WHERE p.chat_id = i.chat_id AND p.message_id <> i.message_id
    AND ((p.message_id < i.message_id AND p.status IN ('received','processing')) OR (p.status = 'processing' AND p.lease_until > ?1)))`;

/** Takes the next due message (of one chat, or any), so that each chat is handled in order, one at a time. */
async function claimNext(db, chatId, leaseMs, nowMs) {
  const now = nowIso(nowMs);
  const row = await db.prepare(`SELECT i.* FROM telegram_inbox i WHERE ${DUE} AND (?2 IS NULL OR i.chat_id = ?2) ORDER BY i.received_at, i.message_id LIMIT 1`).bind(now, chatId).first();
  if (!row) return null;
  const res = await db.prepare(`UPDATE telegram_inbox AS i SET status = 'processing', attempts = attempts + 1, lease_until = ?2 WHERE i.chat_id = ?3 AND i.message_id = ?4 AND ${DUE}`)
    .bind(now, nowIso(nowMs + leaseMs), row.chat_id, row.message_id).run();
  return res.meta.changes === 1 ? { ...row, attempts: row.attempts + 1 } : { lost: true };
}

/** The rest of an album: every waiting message with the same group id joins the one being handled. */
async function claimAlbum(db, row, leaseMs, nowMs) {
  await db.prepare("UPDATE telegram_inbox SET status = 'processing', attempts = attempts + 1, lease_until = ? WHERE chat_id = ? AND media_group_id = ? AND sender_id = ? AND status = 'received'")
    .bind(nowIso(nowMs + leaseMs), row.chat_id, row.media_group_id, row.sender_id).run();
  const res = await db.prepare("SELECT * FROM telegram_inbox WHERE chat_id = ? AND media_group_id = ? AND sender_id = ? AND status = 'processing' ORDER BY message_id")
    .bind(row.chat_id, row.media_group_id, row.sender_id).all();
  return res.results || [];
}

function replyText(result) {
  let text = String(result.reply || '').trim();
  for (const p of result.pending || []) {
    if (p.options?.length && !p.options.every((o) => text.includes(o))) text += '\n\n' + p.options.map((o, i) => `${i + 1}. ${o}`).join('\n');
  }
  const titles = [...new Set((result.sources || []).map((s) => s.title).filter(Boolean))];
  if (titles.length) text += '\n\nالمصادر:\n' + titles.map((t) => '• ' + t).join('\n');
  return text.trim();
}

async function archiveCopy(env, deps, mail) {
  const db = env.HQ_DB;
  if (!deps.archive || !await getSetting(db, 'feature.email_archive', {}, false)) return;
  let timer;
  try {
    await Promise.race([deps.archive(env, mail), new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), deps.archiveTimeoutMs ?? 10000); })]);
  } catch (e) {
    await logEvent(db, { type: 'channel.archive_failed', data: { channel: 'email', error: String(e?.message || e).slice(0, 200) } });
  } finally { clearTimeout(timer); }
}

async function processRow(env, deps, row, leaseMs, nowMs) {
  const db = env.HQ_DB;
  let rows = [row];
  let mail = null;
  const finish = async (status, out, reason = null) => {
    await db.batch([
      ...out,
      ...rows.map((r) => db.prepare('UPDATE telegram_inbox SET status = ?, reason = ?, payload = NULL, lease_until = NULL, finished_at = ? WHERE chat_id = ? AND message_id = ?').bind(status, reason, nowIso(nowMs), r.chat_id, r.message_id)),
    ]);
  };
  const say = (text, files = []) => outboxStatements(db, { key: `reply:${row.chat_id}:${row.message_id}`, chatId: row.chat_id, userId: row.user_id, text, files, replyTo: row.message_id, nowMs });
  try {
    if (row.media_group_id) {
      await (deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))))(ALBUM_WAIT_MS);
      rows = await claimAlbum(db, row, leaseMs, nowMs);
    }
    const user = await db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').bind(row.user_id).first();
    if (!user) { await finish('dropped', [], 'user_inactive'); return; }
    await requirePermission(db, user, 'message.send');

    const messages = rows.map((r) => JSON.parse(r.payload));
    const m = messages[0];
    const isPrivate = m.chat.type === 'private';
    const name = await botName(env);
    const text = messages.map((x) => mention(String(x.text ?? x.caption ?? ''), name).text).filter(Boolean).join('\n');
    if (isPrivate && /^\/start\b/.test(text)) { await finish('done', say(TEXTS.hello)); return; }

    const tg = telegram(env, deps.fetch);
    const attachments = [], attachmentErrors = [];
    for (const f of messages.map(fileOf).filter(Boolean)) {
      if (f.size > DOWNLOAD_LIMIT) attachmentErrors.push({ name: f.name, reason: 'too_big' });
      else attachments.push(await storeFile(env, tg, user, f, nowMs));
    }
    // Voice notes are not supported (owner, 2026-12-26): said once, not stored. Text sent with one is still handled.
    const notice = [messages.some((x) => x.voice) && TEXTS.voice, attachmentErrors.length && TEXTS.tooBig(attachmentErrors.map((e) => e.name).join('، '))].filter(Boolean).join('\n');
    if (!text && !attachments.length) { await finish('done', say(notice || TEXTS.unsupported)); return; }

    // A reply to a message of another chat carries only the quoted words; that chat's message id means nothing here.
    const quoted = m.reply_to_message || (m.quote?.text ? { text: m.quote.text } : null);
    const result = await deps.handleMessage(env, user, {
      channel: isPrivate ? 'telegram_private' : 'telegram_group',
      externalId: row.chat_id,
      externalMessageId: String(row.message_id),
      ...(quoted?.message_id ? { replyTo: String(quoted.message_id) } : {}),
      text, attachments,
      ...(attachmentErrors.length ? { attachmentErrors } : {}),
      envelope: {
        chatId: row.chat_id, messageId: row.message_id, senderTelegramId: row.sender_id, sentAt: row.sent_at,
        trust: messages.some((x) => x.forward_origin || x.via_bot) ? 'external' : 'internal',   // forwarded words, or those of an inline bot, are data, not the sender's own
        ...(quoted ? { replyTo: { messageId: quoted.message_id, fromBrain: quoted.from?.id === botId(env), text: String(quoted.text ?? quoted.caption ?? '').slice(0, 1000) } } : {}),
      },
    });
    // A duplicate answer is safe to queue: the outbox key lets it out only if it never left before.
    const reply = [notice, replyText(result || {})].filter(Boolean).join('\n\n');
    await finish('done', say(reply, await notJustSent(db, result?.files || [], attachments)));
    await logEvent(db, { actor: userActor(user), type: 'channel.message', subjectKind: 'conversation', subjectId: result?.conversationId || null, data: { channel: 'telegram', group: !isPrivate, attachments: attachments.length } });
    mail = { user: { id: user.id, name: user.name }, channel: 'telegram', sentAt: row.sent_at, text, reply, attachments };
  } catch (e) {
    const refused = e instanceof HttpError && e.status < 500;
    if (refused || row.attempts >= MAX_ATTEMPTS) {
      await finish('failed', say(TEXTS.failed), refused ? e.code : 'error');
      await logEvent(db, { type: 'channel.failed', subjectKind: 'user', subjectId: row.user_id, data: { channel: 'telegram', messageId: row.message_id, error: String(e?.message || e).slice(0, 200) } });
    } else {
      await db.batch(rows.map((r) => db.prepare("UPDATE telegram_inbox SET status = 'received', attempts = ?, lease_until = NULL, next_attempt_at = ? WHERE chat_id = ? AND message_id = ?")
        .bind(row.attempts, nowIso(nowMs + 30e3 * row.attempts), r.chat_id, r.message_id)));
    }
  }
  return mail;
}

/** Handles waiting messages (of one chat, or all). Without a brain they stay stored and wait. */
export async function processInbox(env, deps, { chatId = null, leaseMs, nowMs = Date.now(), max = 20 }) {
  if (!env.TELEGRAM_BOT_TOKEN || !deps.handleMessage) return;
  const started = Date.now();
  const clock = () => nowMs + Date.now() - started;          // a run can last minutes; leases count from now
  for (let i = 0; i < max; i++) {
    const row = await claimNext(env.HQ_DB, chatId, leaseMs, clock());
    if (!row) return;
    if (row.lost) continue;
    const mail = await processRow(env, deps, row, leaseMs, clock());
    await flushOutbox(env, deps, clock());
    if (mail) await archiveCopy(env, deps, mail);              // last: the reply is already out
  }
}

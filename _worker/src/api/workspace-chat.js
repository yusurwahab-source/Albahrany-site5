// Project chat for the staff workspace: one group chat per project, text and short voice messages.
// Clients poll for changes with a cursor (?after=<rev>): every insert and every (un)mark gets a new
// rev from a counter, so a poll returns only what is new or changed (usually nothing).
// Ordinary messages expire CHAT_RETENTION_DAYS after sending; important ones (expires_at NULL) stay
// until unmarked, which gives them a fresh retention period. Expired rows are never returned, and are
// deleted during the next send, so no scheduled job is needed.
//
// Voice messages are ordinary rows with empty text and a recording in the private WS bucket (see
// migration 0005): the browser records WebM/Opus at 24 kbit/s mono (about 160 KB a minute), or MP4/AAC
// on iPhones older than iOS 18.4; it is stored as sent, never converted. Ordinary recordings live under
// chat-voice/ and are deleted with their message at the next send AND by an R2 lifecycle rule on that
// prefix (8 days), so they also go when nobody uses the chat. Marking a message important moves its
// recording to chat-kept/ (no lifecycle rule); unmarking moves it back, which restarts the 8 days.
import { json, nowIso, cleanText } from '../lib/util.js';
import { inspectAudio } from '../lib/audio.js';

export const CHAT_RETENTION_DAYS = 7;
export const VOICE = {
  maxMs: 60000,               // the recorder stops itself at 60 s
  graceMs: 1500,              // the browser stops a moment after the timer
  bitrate: 24000,             // what the page asks the recorder for (Opus, mono)
  maxBytes: { 'audio/webm': 512 * 1024, 'audio/mp4': 1536 * 1024 }, // Opus ~160 KB/min; AAC is bigger
};
const VOICE_TEMP = 'chat-voice/', VOICE_KEPT = 'chat-kept/';
const PAGE = 100;
const DAY = 24 * 3600 * 1000;
const COLS = 'id, rev, author, text, created_at, expires_at, important_by, important_at, cid, audio_type, audio_size, audio_ms';
const bad = (error, status = 400) => json({ ok: false, error }, status);

/** "Now" as ISO text. Only the local test environment may shift it (to test expiry). */
function now(request, env) {
  const t = env.ENVIRONMENT === 'test' && request.headers.get('X-Test-Now');
  return t && !isNaN(Date.parse(t)) ? new Date(t).toISOString() : nowIso();
}
const later = (iso, days) => new Date(Date.parse(iso) + days * DAY).toISOString();
const NEXT_REV = [
  "INSERT INTO counters (name, value) VALUES ('ws_chat_rev', 1) ON CONFLICT(name) DO UPDATE SET value = value + 1",
  "(SELECT value FROM counters WHERE name = 'ws_chat_rev')",
];

async function isProject(env, id) {
  const f = await env.DB.prepare('SELECT parent_id FROM ws_folders WHERE id = ?1').bind(id).first();
  return !!f && f.parent_id === null;
}

export async function handleChat(request, env, user, path) {
  const m = request.method;
  let r;
  if ((r = path.match(/^projects\/(\d+)\/chat$/))) {
    if (m === 'GET') return listChat(request, env, +r[1]);
    if (m === 'POST') {
      let b = null;
      try { b = await request.json(); } catch (e) { /* bad body */ }
      return sendMessage(request, env, +r[1], b, user);
    }
  }
  if ((r = path.match(/^projects\/(\d+)\/chat\/voice$/)) && m === 'POST') return sendVoice(request, env, +r[1], user);
  if ((r = path.match(/^projects\/(\d+)\/chat\/read$/)) && m === 'POST') {
    let b = null;
    try { b = await request.json(); } catch (e) { /* bad body */ }
    return markRead(env, +r[1], b, user);
  }
  if ((r = path.match(/^chat\/(\d+)\/audio$/)) && (m === 'GET' || m === 'HEAD')) return playVoice(request, env, +r[1]);
  if ((r = path.match(/^chat\/(\d+)$/)) && m === 'PATCH') {
    let b = null;
    try { b = await request.json(); } catch (e) { /* bad body */ }
    return markMessage(request, env, +r[1], b, user);
  }
  return null;
}

/** ?after=<rev>  new or changed since the cursor (the normal poll)
 *  (none)        the latest PAGE messages, and the cursor to poll from
 *  ?before=<id>  older messages, PAGE at a time
 *  ?important=1  every important message of the project */
async function listChat(request, env, projectId) {
  const q = new URL(request.url).searchParams;
  const t = now(request, env);
  const alive = '(expires_at IS NULL OR expires_at > ?2)';
  if (q.has('after')) {
    const after = Math.max(0, parseInt(q.get('after'), 10) || 0);
    const rows = await env.DB.prepare(`SELECT ${COLS} FROM ws_chat WHERE project_id = ?1 AND rev > ?3 AND ${alive} ORDER BY rev LIMIT 500`)
      .bind(projectId, t, after).all();
    const items = rows.results;
    return json({ ok: true, items, cursor: items.length ? items[items.length - 1].rev : after });
  }
  if (q.get('important') === '1') {
    const rows = await env.DB.prepare(`SELECT ${COLS} FROM ws_chat WHERE project_id = ?1 AND expires_at IS NULL ORDER BY id DESC LIMIT 1000`).bind(projectId).all();
    return json({ ok: true, items: rows.results });
  }
  if (!(await isProject(env, projectId))) return bad('not_found', 404);
  const before = parseInt(q.get('before'), 10);
  const [rows, top] = await Promise.all([
    env.DB.prepare(`SELECT ${COLS} FROM ws_chat WHERE project_id = ?1 AND ${alive} ${before > 0 ? 'AND id < ?3' : ''} ORDER BY id DESC LIMIT ${PAGE + 1}`)
      .bind(projectId, t, ...(before > 0 ? [before] : [])).all(),
    before > 0 ? null : env.DB.prepare('SELECT MAX(rev) rev FROM ws_chat WHERE project_id = ?1').bind(projectId).first(),
  ]);
  const items = rows.results.slice(0, PAGE).reverse();
  const out = { ok: true, items, more: rows.results.length > PAGE, retention_days: CHAT_RETENTION_DAYS };
  if (top) out.cursor = top.rev || 0;
  return json(out);
}

/** Remembers how far this person has read the project's chat (migration 0007): never moves back, and
 *  never past the project's newest message, so a message sent later is always unread. Not audited:
 *  it changes no content. */
async function markRead(env, projectId, b, user) {
  const want = b && Number.isSafeInteger(b.last_id) && b.last_id > 0 ? b.last_id : 0;
  if (!want) return bad('last_id');
  if (!(await isProject(env, projectId))) return bad('not_found', 404);
  const top = await env.DB.prepare('SELECT MAX(id) id FROM ws_chat WHERE project_id = ?1').bind(projectId).first();
  const id = Math.min(want, (top && top.id) || 0);
  if (!id) return json({ ok: true });
  await env.DB.prepare(`INSERT INTO ws_chat_reads (project_id, email, last_read_id, updated_at) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (project_id, email) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id), updated_at = excluded.updated_at`)
    .bind(projectId, user.email, id, nowIso()).run();
  return json({ ok: true });
}

const cidOf = (v) => (typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : '');

async function sendMessage(request, env, projectId, b, user) {
  const text = cleanText(b && b.text, 2000);
  if (!text) return bad('text');
  const cid = cidOf(b && b.cid) || crypto.randomUUID();
  if (!(await isProject(env, projectId))) return bad('not_found', 404);
  const item = await insertMessage(env, now(request, env), projectId, cid, user, text, null);
  if (!item) return bad('conflict', 409); // a cid reused for another project
  return json({ ok: true, item }, 201);
}

/** Stores one message (a retried send with the same cid is not stored twice), removes ordinary
 *  messages whose time is over (all projects) and returns the stored row, or null on a cid conflict. */
async function insertMessage(env, t, projectId, cid, user, text, audio) {
  await deleteExpiredRecordings(env, t);
  const a = audio || {};
  const res = await env.DB.batch([
    env.DB.prepare(NEXT_REV[0]),
    env.DB.prepare(`INSERT OR IGNORE INTO ws_chat (project_id, rev, cid, author, text, created_at, expires_at, audio_key, audio_type, audio_size, audio_ms)
      VALUES (?1, ${NEXT_REV[1]}, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`)
      .bind(projectId, cid, user.email, text, t, later(t, CHAT_RETENTION_DAYS), a.key || null, a.type || null, a.size || null, a.ms || null),
    // remove ordinary messages whose time is over (all projects; important ones have no expiry)
    env.DB.prepare('DELETE FROM ws_chat WHERE expires_at IS NOT NULL AND expires_at <= ?1').bind(t),
    env.DB.prepare(`SELECT ${COLS}, project_id FROM ws_chat WHERE cid = ?1`).bind(cid),
  ]);
  const item = res[3].results[0];
  if (!item || item.project_id !== projectId) return null;
  delete item.project_id;
  return item;
}

/** Deletes the recordings of expired ordinary messages before their rows go (here on every send, and
 *  in the daily scheduled tidy-up in workspace-ai.js). Anything missed (an R2 error, more than 1000 at
 *  once) is removed by the bucket's lifecycle rule on chat-voice/. Never throws. */
export async function deleteExpiredRecordings(env, t) {
  try {
  const rows = await env.DB.prepare('SELECT audio_key FROM ws_chat WHERE expires_at IS NOT NULL AND expires_at <= ?1 AND audio_key IS NOT NULL LIMIT 1000').bind(t).all();
  if (rows.results.length) await env.WS.delete(rows.results.map((r) => r.audio_key));
  } catch (e) { console.error('voice cleanup', e && e.message); }
}

/** Deletes every ordinary recording of a project (when the project itself is deleted). */
export async function deleteProjectRecordings(env, projectId) {
  let cursor;
  for (let i = 0; i < 50; i++) {
    const page = await env.WS.list({ prefix: VOICE_TEMP + projectId + '/', cursor, limit: 1000 });
    if (page.objects.length) await env.WS.delete(page.objects.map((o) => o.key));
    if (!page.truncated) break;
    cursor = page.cursor;
  }
}

/** A voice message: the raw recording as the request body, ?cid= (the sender's id for this message,
 *  so a retry is not stored twice) and ?ms= (the length the page measured, used only when the file
 *  does not state its own). Format, size and length are checked here, not trusted from the page. */
async function sendVoice(request, env, projectId, user) {
  const q = new URL(request.url).searchParams;
  const cid = cidOf(q.get('cid'));
  if (!cid) return bad('cid');
  if (!(await isProject(env, projectId))) return bad('not_found', 404);
  // already stored (the answer to an earlier try was lost): return it without storing anything again
  const had = await env.DB.prepare(`SELECT ${COLS}, project_id FROM ws_chat WHERE cid = ?1`).bind(cid).first();
  if (had) {
    if (had.project_id !== projectId || !had.audio_type) return bad('conflict', 409);
    delete had.project_id;
    return json({ ok: true, item: had });
  }
  const size = +request.headers.get('Content-Length');
  if (!(size > 0)) return bad('empty');
  if (size > Math.max(...Object.values(VOICE.maxBytes))) return bad('voice_size', 413);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length !== size) return bad('incomplete');
  const info = inspectAudio(bytes);
  if (!info) return bad('voice_format', 415);
  if (bytes.length > VOICE.maxBytes[info.type]) return bad('voice_size', 413);
  const claimed = Math.round(+q.get('ms'));
  const ms = info.ms != null ? info.ms : claimed > 0 ? claimed : 0;
  if (!(ms > 0)) return bad('voice_length');
  if (ms > VOICE.maxMs + VOICE.graceMs) return bad('voice_long', 413);
  const key = VOICE_TEMP + projectId + '/' + cid + '.' + info.ext;
  await env.WS.put(key, bytes, { httpMetadata: { contentType: info.type }, customMetadata: { by: user.email } });
  let item;
  try {
    item = await insertMessage(env, now(request, env), projectId, cid, user, '', { key, type: info.type, size: bytes.length, ms: Math.min(ms, VOICE.maxMs) });
  } catch (e) {
    await env.WS.delete(key).catch(() => {});
    throw e;
  }
  if (!item) { await env.WS.delete(key).catch(() => {}); return bad('conflict', 409); }
  return json({ ok: true, item }, 201);
}

/** Plays a voice message: private, only while the message exists, loaded only when someone presses
 *  play (the page never preloads). Range requests are answered, as iPhone Safari needs them. */
async function playVoice(request, env, id) {
  const row = await env.DB.prepare('SELECT audio_key, audio_type FROM ws_chat WHERE id = ?1 AND audio_key IS NOT NULL AND (expires_at IS NULL OR expires_at > ?2)')
    .bind(id, now(request, env)).first();
  if (!row) return bad('not_found', 404);
  const ranged = request.method === 'GET' && request.headers.has('Range');
  const obj = request.method === 'HEAD' ? await env.WS.head(row.audio_key) : await env.WS.get(row.audio_key, ranged ? { range: request.headers } : undefined);
  if (!obj) return bad('missing', 404);
  const total = obj.size;
  const headers = {
    'Content-Type': row.audio_type,
    'Content-Disposition': `inline; filename="voice-${id}.${row.audio_type === 'audio/mp4' ? 'm4a' : 'webm'}"`,
    'Accept-Ranges': 'bytes',
    ETag: obj.httpEtag,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    // replaying within the hour costs nothing (as file previews); a recording never changes
    'Cache-Control': 'private, max-age=3600',
  };
  let status = 200;
  if (ranged && obj.range && 'offset' in obj.range) {
    const start = obj.range.offset || 0;
    const len = obj.range.length != null ? obj.range.length : total - start;
    headers['Content-Range'] = `bytes ${start}-${start + len - 1}/${total}`;
    headers['Content-Length'] = String(len);
    status = 206;
  } else headers['Content-Length'] = String(total);
  return new Response(request.method === 'HEAD' ? null : obj.body, { status, headers });
}

/** Moves a recording between chat-voice/ (temporary) and chat-kept/ (important). Copy first, so a
 *  failure never loses it; the caller deletes the old copy once the database points to the new one. */
async function moveRecording(env, key, important) {
  const to = (important ? VOICE_KEPT : VOICE_TEMP) + key.slice(key.indexOf('/') + 1);
  if (to === key) return key;
  const obj = await env.WS.get(key);
  if (!obj) return null;
  await env.WS.put(to, await obj.arrayBuffer(), { httpMetadata: obj.httpMetadata, customMetadata: obj.customMetadata });
  return to;
}

/** Mark (keep) or unmark a message. Unmarking makes it ordinary again, with a fresh retention period. */
async function markMessage(request, env, id, b, user) {
  if (!b || typeof b.important !== 'boolean') return bad('important');
  const t = now(request, env);
  // a voice message's recording moves with it: chat-kept/ while important, chat-voice/ otherwise
  const cur = await env.DB.prepare('SELECT audio_key FROM ws_chat WHERE id = ?1 AND (expires_at IS NULL OR expires_at > ?2)').bind(id, t).first();
  if (!cur) return bad('not_found', 404);
  const from = cur.audio_key;
  const to = from ? await moveRecording(env, from, b.important) : null;
  if (from && !to) return bad('missing', 404);
  const res = await env.DB.batch([
    env.DB.prepare(NEXT_REV[0]),
    env.DB.prepare(`UPDATE ws_chat SET rev = ${NEXT_REV[1]}, expires_at = ?2, important_by = ?3, important_at = ?4, audio_key = ?6
      WHERE id = ?1 AND (expires_at IS NULL OR expires_at > ?4) AND (?5 = 1 OR expires_at IS NULL) AND audio_key IS ?7`)
      .bind(id, b.important ? null : later(t, CHAT_RETENTION_DAYS), b.important ? user.email : null, t, b.important ? 1 : 0, to, from),
    env.DB.prepare(`SELECT ${COLS}, project_id, audio_key FROM ws_chat WHERE id = ?1 AND (expires_at IS NULL OR expires_at > ?2)`).bind(id, t),
  ]);
  const item = res[2].results[0];
  if (from && to !== from) {
    // keep the copy the row points to; remove the other one
    const keep = item && item.audio_key;
    const stale = [from, to].filter((k) => k !== keep);
    if (stale.length) await env.WS.delete(stale).catch(() => {});
  }
  if (!item) return bad('not_found', 404);
  if (!b.important && res[1].meta.changes === 1) {
    // a saved message becomes ordinary again: stored assistant reports may quote it, and must not
    // keep its text beyond its new 7 days. The project report and the daily reports are made again
    // on request (summaries an employee chose to keep stay: that was an explicit decision).
    // its voice transcript, if any, goes too: an ordinary voice message is never transcribed
    await env.DB.batch([
      env.DB.prepare("DELETE FROM ws_ai_reports WHERE (kind = 'project' AND project_id = ?1) OR kind = 'daily'").bind(item.project_id),
      env.DB.prepare('DELETE FROM ws_voice_transcripts WHERE message_id = ?1').bind(id),
      // every suggestion Maha made from it goes too (they restate it; what a person already saved stays,
      // with its source shown as no longer kept), and a later star makes it a new candidate
      env.DB.prepare('DELETE FROM ws_ai_suggestions WHERE message_id = ?1').bind(id),
      env.DB.prepare('DELETE FROM ws_ai_processed WHERE message_id = ?1').bind(id),
    ]);
  }
  delete item.audio_key;
  await env.DB.prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(t, user.email, b.important ? 'ws:chat-mark' : 'ws:chat-unmark', 'project:' + item.project_id, item.text.slice(0, 200)).run();
  delete item.project_id;
  return json({ ok: true, item });
}

// Project chat for the staff workspace: one group chat per project, text only.
// Clients poll for changes with a cursor (?after=<rev>): every insert and every (un)mark gets a new
// rev from a counter, so a poll returns only what is new or changed (usually nothing).
// Ordinary messages expire CHAT_RETENTION_DAYS after sending; important ones (expires_at NULL) stay
// until unmarked, which gives them a fresh retention period. Expired rows are never returned, and are
// deleted during the next send, so no scheduled job is needed.
import { json, nowIso, cleanText } from '../lib/util.js';

export const CHAT_RETENTION_DAYS = 7;
const PAGE = 100;
const DAY = 24 * 3600 * 1000;
const COLS = 'id, rev, author, text, created_at, expires_at, important_by, important_at, cid';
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

async function sendMessage(request, env, projectId, b, user) {
  const text = cleanText(b && b.text, 2000);
  if (!text) return bad('text');
  const cid = typeof (b && b.cid) === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(b.cid) ? b.cid : crypto.randomUUID();
  if (!(await isProject(env, projectId))) return bad('not_found', 404);
  const t = now(request, env);
  const res = await env.DB.batch([
    env.DB.prepare(NEXT_REV[0]),
    env.DB.prepare(`INSERT OR IGNORE INTO ws_chat (project_id, rev, cid, author, text, created_at, expires_at) VALUES (?1, ${NEXT_REV[1]}, ?2, ?3, ?4, ?5, ?6)`)
      .bind(projectId, cid, user.email, text, t, later(t, CHAT_RETENTION_DAYS)),
    // remove ordinary messages whose time is over (all projects; important ones have no expiry)
    env.DB.prepare('DELETE FROM ws_chat WHERE expires_at IS NOT NULL AND expires_at <= ?1').bind(t),
    env.DB.prepare(`SELECT ${COLS}, project_id FROM ws_chat WHERE cid = ?1`).bind(cid),
  ]);
  const item = res[3].results[0];
  if (!item || item.project_id !== projectId) return bad('conflict', 409); // a cid reused for another project
  delete item.project_id;
  return json({ ok: true, item }, 201);
}

/** Mark (keep) or unmark a message. Unmarking makes it ordinary again, with a fresh retention period. */
async function markMessage(request, env, id, b, user) {
  if (!b || typeof b.important !== 'boolean') return bad('important');
  const t = now(request, env);
  const res = await env.DB.batch([
    env.DB.prepare(NEXT_REV[0]),
    env.DB.prepare(`UPDATE ws_chat SET rev = ${NEXT_REV[1]}, expires_at = ?2, important_by = ?3, important_at = ?4
      WHERE id = ?1 AND (expires_at IS NULL OR expires_at > ?4) AND (?5 = 1 OR expires_at IS NULL)`)
      .bind(id, b.important ? null : later(t, CHAT_RETENTION_DAYS), b.important ? user.email : null, t, b.important ? 1 : 0),
    env.DB.prepare(`SELECT ${COLS}, project_id FROM ws_chat WHERE id = ?1 AND (expires_at IS NULL OR expires_at > ?2)`).bind(id, t),
  ]);
  const item = res[2].results[0];
  if (!item) return bad('not_found', 404);
  if (!b.important && res[1].meta.changes === 1) {
    // a saved message becomes ordinary again: stored assistant reports may quote it, and must not
    // keep its text beyond its new 7 days. The project report and the daily reports are made again
    // on request (summaries an employee chose to keep stay: that was an explicit decision).
    await env.DB.prepare("DELETE FROM ws_ai_reports WHERE (kind = 'project' AND project_id = ?1) OR kind = 'daily'").bind(item.project_id).run();
  }
  await env.DB.prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(t, user.email, b.important ? 'ws:chat-mark' : 'ws:chat-unmark', 'project:' + item.project_id, item.text.slice(0, 200)).run();
  delete item.project_id;
  return json({ ok: true, item });
}

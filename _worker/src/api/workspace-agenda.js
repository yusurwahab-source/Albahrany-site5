// /api/workspace/agenda… and /api/workspace/push… — the shared company agenda (Workspace V2 Phase 3,
// docs/workspace-v2/concepts_brief.md D3) and optional phone notifications (owner decision 2).
//
// Every member reads and edits every event; each change is audited; staff cancel, never delete
// (cancelling is reversible). Reminders show inside the workspace; people who turn phone
// notifications on also get an empty Web Push, and their service worker (workspace/sw.js) fetches
// the reminder text from agenda/reminders over their own signed-in session.
import { acceptSuggestion, reopenSuggestion } from './workspace-suggest.js';
import { json, nowIso } from '../lib/util.js';
import { EVENT_CATEGORIES, checkEvent, cleanInstant, cleanEndpoint, vapidKeys, sendPushes, baghdadMidnight, addDays, BAGHDAD_OFFSET_MS, LONGEST_EVENT_MS, REMINDER_OPEN_MS } from '../lib/agenda.js';
import { audit, auditStmt, body, bad } from './workspace.js';

const RANGE_MAX_DAYS = 62;
const UPCOMING_DAYS = 60;
const SUBS_PER_PERSON = 4; // with ~10 staff, within PUSH_MAX; a fifth device replaces the oldest
const PUSH_MAX = 40; // pushes per run: each is one subrequest (Workers Free: 50 per invocation)
const EVENT_COLS = `e.id, e.title, e.category, e.project_id, f.name project, e.location, e.description, e.all_day,
  e.start_at, e.end_at, e.start_date, e.end_date, e.span_start, e.span_end, e.remind_minutes, e.remind_at, e.push_at, e.reminded_at, e.status,
  e.created_at, e.created_by, e.updated_at, e.updated_by, e.cancelled_at, e.cancelled_by`;
const FROM = 'FROM ws_events e LEFT JOIN ws_folders f ON f.id = e.project_id';

function now(request, env) {
  const t = env.ENVIRONMENT === 'test' && request.headers.get('X-Test-Now');
  return t && !isNaN(Date.parse(t)) ? new Date(t).toISOString() : nowIso();
}
const baghdadToday = (t) => new Date(Date.parse(t) + BAGHDAD_OFFSET_MS).toISOString().slice(0, 10);
const minus = (t, ms) => new Date(Date.parse(t) - ms).toISOString();

export async function handleAgenda(request, env, user, path) {
  if (!path.startsWith('agenda') && !path.startsWith('push/')) return null;
  const m = request.method;
  const t = now(request, env);
  const q = new URL(request.url).searchParams;
  let r;
  if (path === 'agenda' && m === 'GET') return listRange(env, q);
  if (path === 'agenda' && m === 'POST') return createEvent(env, user, await body(request), t);
  if (path === 'agenda/upcoming' && m === 'GET') return upcoming(env, t);
  if (path === 'agenda/reminders' && m === 'GET') return reminders(env, user, t, null);
  // the service worker, after a push: says which device it is, so a test is shown on that device only
  if (path === 'agenda/reminders' && m === 'POST') { const b = await body(request); return reminders(env, user, t, typeof (b && b.endpoint) === 'string' ? b.endpoint : ''); }
  if ((r = path.match(/^agenda\/(\d+)$/))) {
    if (m === 'GET') return getEvent(env, +r[1]);
    if (m === 'PATCH') return editEvent(env, user, +r[1], await body(request), t);
  }
  if ((r = path.match(/^agenda\/(\d+)\/(cancel|restore)$/)) && m === 'POST') return setStatus(env, user, +r[1], r[2], t);
  if (path === 'push/key' && m === 'GET') {
    const keys = await vapidKeys(env);
    return json({ ok: true, key: keys ? keys.publicKey : null });
  }
  if (path === 'push/subscribe' && m === 'POST') return subscribe(env, user, await body(request), t);
  if (path === 'push/unsubscribe' && m === 'POST') return unsubscribe(env, user, await body(request));
  if (path === 'push/test' && m === 'POST') return pushTest(env, user, t);
  // tests only: run the five-minute schedule at X-Test-Now (the local scheduler ignores a given time)
  if (path === 'agenda/run-reminders' && m === 'POST' && env.ENVIRONMENT === 'test') return json({ ok: true, ...(await runReminders(env, t)) });
  return null;
}

export function agendaMeta() { return EVENT_CATEGORIES; }

async function projectIds(env) {
  const rows = await env.DB.prepare('SELECT id FROM ws_folders WHERE parent_id IS NULL').all();
  return new Set(rows.results.map((x) => x.id));
}
const getRow = (env, id) => env.DB.prepare(`SELECT ${EVENT_COLS} ${FROM} WHERE e.id = ?1`).bind(id).first();

// ------------------------------------------------------------------ reading
async function listRange(env, q) {
  const from = cleanInstant(q.get('from') || ''), to = cleanInstant(q.get('to') || '');
  if (!from || !to || to <= from || Date.parse(to) - Date.parse(from) > RANGE_MAX_DAYS * 86400000) return bad('range');
  const rows = await env.DB.prepare(`SELECT ${EVENT_COLS} ${FROM} WHERE e.span_start < ?2 AND e.span_start > ?3 AND e.span_end > ?1
    ORDER BY e.span_start, e.id LIMIT 500`).bind(from, to, minus(from, LONGEST_EVENT_MS)).all();
  return json({ ok: true, events: rows.results });
}

async function upcoming(env, t) {
  const until = new Date(Date.parse(t) + UPCOMING_DAYS * 86400000).toISOString();
  const rows = await env.DB.prepare(`SELECT ${EVENT_COLS} ${FROM} WHERE e.status = 'active' AND e.span_end > ?1 AND e.span_start < ?2 AND e.span_start > ?3
    ORDER BY e.span_start, e.id LIMIT 100`).bind(t, until, minus(t, LONGEST_EVENT_MS)).all();
  return json({ ok: true, events: rows.results });
}

async function getEvent(env, id) {
  const e = await getRow(env, id);
  return e ? json({ ok: true, event: e }) : bad('not_found', 404);
}

/** Reminders open now: from remind_at until the event ends, at most a day after it starts. Also used
 *  by Home (overview). remind_at is at most a day before the start, hence the lower bound. */
export function dueStmt(env, t, limit = 20) {
  return env.DB.prepare(`SELECT ${EVENT_COLS} ${FROM} WHERE e.status = 'active' AND e.remind_at IS NOT NULL
    AND e.remind_at <= ?1 AND e.remind_at > ?2 AND e.span_end > ?1 AND e.span_start > ?3
    ORDER BY e.span_start, e.id LIMIT ${limit}`).bind(t, minus(t, 2 * 86400000 + REMINDER_OPEN_MS), minus(t, REMINDER_OPEN_MS));
}
/** Today's (Baghdad) active events, for Home. */
export function todayStmt(env, t, limit = 10) {
  const day = baghdadToday(t);
  const from = baghdadMidnight(day);
  return env.DB.prepare(`SELECT ${EVENT_COLS} ${FROM} WHERE e.status = 'active' AND e.span_start < ?2 AND e.span_start > ?3 AND e.span_end > ?1
    ORDER BY e.all_day DESC, e.span_start, e.id LIMIT ${limit}`).bind(from, baghdadMidnight(addDays(day, 1)), minus(from, LONGEST_EVENT_MS));
}

/** Home (brief D1): events that start in the next seven Baghdad days after today. */
export function weekStmt(env, t, limit = 10) {
  const day = baghdadToday(t);
  return env.DB.prepare(`SELECT ${EVENT_COLS} ${FROM} WHERE e.status = 'active' AND e.span_start >= ?1 AND e.span_start < ?2
    ORDER BY e.span_start, e.id LIMIT ${limit}`).bind(baghdadMidnight(addDays(day, 1)), baghdadMidnight(addDays(day, 8)));
}

async function reminders(env, user, t, endpoint) {
  const due = await dueStmt(env, t).all();
  if (endpoint === null) return json({ ok: true, reminders: due.results });
  // a test notification asked for in the last five minutes, for this device (shown once)
  const r = await env.DB.prepare('UPDATE ws_push_subs SET test_at = NULL WHERE email = ?1 AND endpoint = ?2 AND test_at > ?3').bind(user.email, endpoint, minus(t, 5 * 60000)).run();
  // the reminders this push was sent for (by the server's clock); older ones were shown before
  const freshSince = minus(t, 15 * 60000);
  const fresh = due.results.filter((e) => e.reminded_at && e.reminded_at > freshSince).map((e) => e.id);
  return json({ ok: true, reminders: due.results, fresh, test: r.meta.changes > 0 });
}

// ------------------------------------------------------------------ changing
async function createEvent(env, user, b, t) {
  if (!b || typeof b !== 'object') return bad('bad_body');
  const c = checkEvent(b, await projectIds(env));
  if (c.error) return bad(c.error);
  const row = c.row;
  // saved from one of Maha's suggestions: the event records that, and the suggestion is marked accepted
  const sid = Number.isInteger(b.suggestion_id) && b.suggestion_id > 0 ? b.suggestion_id : null;
  // the suggestion must still be pending (not saved twice, not dismissed); reopened if saving fails
  if (sid && !(await acceptSuggestion(env, sid, 'event', user.email, t))) return bad('suggestion_used', 409);
  let res;
  try {
    res = await env.DB.prepare(`INSERT INTO ws_events (title, category, project_id, location, description, all_day, start_at, end_at,
        start_date, end_date, span_start, span_end, remind_minutes, remind_at, push_at, status, source, created_at, created_by, updated_at, updated_by)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?17, 'active', ?18, ?15, ?16, ?15, ?16) RETURNING id`)
      .bind(row.title, row.category, row.project_id, row.location, row.description, row.all_day, row.start_at, row.end_at,
        row.start_date, row.end_date, row.span_start, row.span_end, row.remind_minutes, row.remind_at, t, user.email, row.push_at,
        sid ? 'ai:' + sid : 'manual').first();
  } catch (e) { if (sid) await reopenSuggestion(env, sid); throw e; }
  await audit(env, user.email, 'event-add', 'event:' + res.id, row.title);
  return json({ ok: true, event: await getRow(env, res.id) }, 201);
}

const EDITABLE = ['title', 'category', 'project_id', 'location', 'description', 'all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'remind_minutes'];
async function editEvent(env, user, id, b, t) {
  if (!b || typeof b !== 'object') return bad('bad_body');
  const e = await env.DB.prepare('SELECT * FROM ws_events WHERE id = ?1').bind(id).first();
  if (!e) return bad('not_found', 404);
  // someone else saved this event after the editor opened it: do not overwrite their change
  if (b.if_updated && b.if_updated !== e.updated_at) return bad('changed', 409);
  const merged = {};
  for (const k of EDITABLE) merged[k] = Object.prototype.hasOwnProperty.call(b, k) ? b[k] : e[k];
  merged.all_day = merged.all_day === true || merged.all_day === 1;
  if (Object.prototype.hasOwnProperty.call(b, 'all_day') && merged.all_day !== !!e.all_day) {
    // switching kinds: the other kind's fields must come with the request
    if (merged.all_day) { merged.start_at = null; merged.end_at = null; } else { merged.start_date = null; merged.end_date = null; }
  }
  const c = checkEvent(merged, await projectIds(env));
  if (c.error) return bad(c.error);
  const row = c.row;
  const rearm = row.push_at !== e.push_at; // a new reminder time sends a new phone notification
  const res = await env.DB.batch([
    env.DB.prepare(`UPDATE ws_events SET title = ?1, category = ?2, project_id = ?3, location = ?4, description = ?5, all_day = ?6,
        start_at = ?7, end_at = ?8, start_date = ?9, end_date = ?10, span_start = ?11, span_end = ?12, remind_minutes = ?13, remind_at = ?14,
        push_at = ?20, reminded_at = CASE WHEN ?15 THEN NULL ELSE reminded_at END, updated_at = ?16, updated_by = ?17
      WHERE id = ?18 AND updated_at = ?19`)
      .bind(row.title, row.category, row.project_id, row.location, row.description, row.all_day, row.start_at, row.end_at,
        row.start_date, row.end_date, row.span_start, row.span_end, row.remind_minutes, row.remind_at, rearm ? 1 : 0, t, user.email, id, e.updated_at, row.push_at),
    auditStmt(env, user.email, 'event-edit', 'event:' + id, row.title),
  ]);
  if (res[0].meta.changes !== 1) return bad('changed', 409);
  return json({ ok: true, event: await getRow(env, id) });
}

async function setStatus(env, user, id, action, t) {
  const e = await env.DB.prepare('SELECT id, title, status FROM ws_events WHERE id = ?1').bind(id).first();
  if (!e) return bad('not_found', 404);
  const to = action === 'cancel' ? 'cancelled' : 'active';
  if (e.status !== to) {
    await env.DB.batch([
      action === 'cancel'
        ? env.DB.prepare("UPDATE ws_events SET status = 'cancelled', cancelled_at = ?1, cancelled_by = ?2, updated_at = ?1, updated_by = ?2 WHERE id = ?3").bind(t, user.email, id)
        : env.DB.prepare("UPDATE ws_events SET status = 'active', cancelled_at = NULL, cancelled_by = NULL, updated_at = ?1, updated_by = ?2 WHERE id = ?3").bind(t, user.email, id),
      auditStmt(env, user.email, 'event-' + action, 'event:' + id, e.title),
    ]);
  }
  return json({ ok: true, event: await getRow(env, id) });
}

// ------------------------------------------------------------------ phone notifications
async function subscribe(env, user, b, t) {
  if (!(await vapidKeys(env))) return bad('push_off', 503);
  const endpoint = cleanEndpoint(b && b.endpoint, env);
  if (!endpoint) return bad('endpoint');
  // a fifth device replaces this person's oldest one; a device someone else used before now belongs to this person
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ws_push_subs WHERE id IN (SELECT id FROM ws_push_subs WHERE email = ?1 AND endpoint != ?2
      ORDER BY COALESCE(last_ok_at, created_at) DESC LIMIT -1 OFFSET ?3)`).bind(user.email, endpoint, SUBS_PER_PERSON - 1),
    env.DB.prepare(`INSERT INTO ws_push_subs (email, endpoint, created_at) VALUES (?1, ?2, ?3)
      ON CONFLICT (endpoint) DO UPDATE SET email = excluded.email, fails = 0`).bind(user.email, endpoint, t),
    auditStmt(env, user.email, 'push-on', 'push', new URL(endpoint).hostname),
  ]);
  return json({ ok: true });
}

async function unsubscribe(env, user, b) {
  const endpoint = typeof (b && b.endpoint) === 'string' ? b.endpoint : '';
  const r = await env.DB.prepare('DELETE FROM ws_push_subs WHERE email = ?1 AND endpoint = ?2').bind(user.email, endpoint).run();
  if (r.meta.changes) await audit(env, user.email, 'push-off', 'push');
  return json({ ok: true, removed: r.meta.changes });
}

async function pushTest(env, user, t) {
  const since = new Date(Date.parse(t) - 60000).toISOString();
  const subs = await env.DB.prepare('SELECT id, endpoint, test_at FROM ws_push_subs WHERE email = ?1 LIMIT ' + SUBS_PER_PERSON).bind(user.email).all();
  if (!subs.results.length) return bad('no_device', 404);
  if (subs.results.some((s) => s.test_at && s.test_at > since)) return bad('test_wait', 429);
  await env.DB.prepare('UPDATE ws_push_subs SET test_at = ?1 WHERE email = ?2').bind(t, user.email).run();
  const sent = await deliver(env, subs.results, t);
  return json({ ok: true, sent: sent.ok, failed: sent.failed });
}

/** Sends the pushes and records the outcome in three statements at most. */
async function deliver(env, subs, t) {
  const res = await sendPushes(env, subs);
  const ok = res.filter((r) => r.ok).map((r) => r.id);
  const gone = res.filter((r) => r.gone).map((r) => r.id);
  const failed = res.filter((r) => !r.ok && !r.gone).map((r) => r.id);
  const list = (ids) => ids.map((_, i) => '?' + (i + 2)).join(',');
  const stmts = [];
  if (ok.length) stmts.push(env.DB.prepare(`UPDATE ws_push_subs SET last_ok_at = ?1, fails = 0 WHERE id IN (${list(ok)})`).bind(t, ...ok));
  if (gone.length) stmts.push(env.DB.prepare(`DELETE FROM ws_push_subs WHERE id IN (${gone.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...gone));
  if (failed.length) stmts.push(env.DB.prepare(`UPDATE ws_push_subs SET fails = fails + 1 WHERE id IN (${failed.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...failed));
  if (stmts.length) await env.DB.batch(stmts);
  if (failed.length) console.error('push failed', res.filter((r) => !r.ok && !r.gone).map((r) => r.status || r.error).join(','));
  return { ok: ok.length, gone: gone.length, failed: failed.length };
}

/**
 * Every five minutes (wrangler.jsonc "triggers"): reminders whose push time came since the last run
 * get one empty push to every device that turned notifications on. They are claimed and marked in one
 * statement, so two overlapping runs never push the same reminder twice, and an edit that re-arms a
 * reminder in between is not lost. A reminder more than two hours late (the schedule was down) is
 * not pushed; it still shows inside the workspace.
 */
export async function runReminders(env, t = nowIso()) {
  const due = await env.DB.prepare(`UPDATE ws_events SET reminded_at = ?1 WHERE id IN (SELECT id FROM ws_events
      WHERE push_at IS NOT NULL AND reminded_at IS NULL AND push_at <= ?1 AND push_at > ?2 AND status = 'active' AND span_end > ?1 LIMIT 50)
    RETURNING id`).bind(t, minus(t, 2 * 3600000)).all();
  if (!due.results.length) return { reminders: 0, pushed: 0 };
  const ids = due.results.map((r) => r.id);
  await env.DB.prepare('DELETE FROM ws_push_subs WHERE fails >= 5').run();
  const subs = await env.DB.prepare(`SELECT id, endpoint FROM ws_push_subs ORDER BY last_ok_at DESC LIMIT ${PUSH_MAX}`).all();
  if (!subs.results.length || !(await vapidKeys(env))) return { reminders: ids.length, pushed: 0 };
  const sent = await deliver(env, subs.results, t);
  return { reminders: ids.length, pushed: sent.ok };
}

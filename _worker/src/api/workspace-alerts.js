// GET /api/workspace/alerts[?project=<id>] — what needs a look: plain database rules, no AI.
//   quiet            no activity in the project for a week
//   open_long        checklist items not updated for two weeks (items have no dates, so never "overdue")
//   waiting          open items or saved messages that say something is missing or awaited
//   deadline_passed  an agenda deadline whose date passed: staff confirm whether it was met
import { json, nowIso } from '../lib/util.js';
import { DEADLINE_CATS } from '../lib/agenda.js';

const DAY = 864e5;
const QUIET_DAYS = 7;
const OPEN_LONG_DAYS = 14;
const PASSED_DAYS = 14; // older deadlines are no longer an alert
// words that mark an item or a saved message as waiting for something or missing information
const WAITING = /(بانتظار|ننتظر|ينتظر|تنتظر|انتظار|ناقص|نواقص|غير متوفر|لم يصل|لم تصل|لم يتم استلام|لم نستلم|غير واضح|غير محدد|[؟?]|\bTBD\b|\bpending\b|\bmissing\b|\bwaiting\b)/i;

const later = (iso, days) => new Date(Date.parse(iso) + days * DAY).toISOString();
function now(request, env) {
  const t = env.ENVIRONMENT === 'test' && request.headers.get('X-Test-Now');
  return t && !isNaN(Date.parse(t)) ? new Date(t).toISOString() : nowIso();
}

/** The rules over projects: [{ id, name, last, open: [{ text, updated_at }], saved: [text], events }]. */
export function alertsFor(projects, t) {
  const out = [];
  const daysSince = (iso) => Math.floor((Date.parse(t) - Date.parse(iso)) / DAY);
  for (const p of projects) {
    const base = { project_id: p.id, project: p.name };
    const passed = p.events.filter((e) => DEADLINE_CATS.has(e.category) && e.span_end <= t);
    if (passed.length) out.push({ ...base, type: 'deadline_passed', count: passed.length, items: passed.slice(0, 5).map((e) => e.title) });
    const waiting = p.open.map((i) => i.text).concat(p.saved).filter((x) => WAITING.test(x)).map((x) => x.replace(/\s+/g, ' ').slice(0, 200));
    if (waiting.length) out.push({ ...base, type: 'waiting', count: waiting.length, items: waiting.slice(0, 5) });
    const old = p.open.filter((i) => daysSince(i.updated_at) >= OPEN_LONG_DAYS);
    if (old.length) out.push({ ...base, type: 'open_long', count: old.length, days: OPEN_LONG_DAYS, items: old.slice(0, 5).map((i) => i.text) });
    const quiet = daysSince(p.last);
    if (quiet >= QUIET_DAYS) out.push({ ...base, type: 'quiet', days: quiet });
  }
  return out;
}

async function loadProjects(env, t, pid) {
  const [folders, items, files, saved, chat, events] = (await env.DB.batch([
    env.DB.prepare('SELECT id, parent_id, name, created_at FROM ws_folders'),
    env.DB.prepare('SELECT project_id, text, done, updated_at FROM ws_checklist WHERE ?1 IS NULL OR project_id = ?1 ORDER BY updated_at DESC').bind(pid),
    env.DB.prepare('SELECT folder_id, MAX(created_at) last FROM ws_files WHERE deleted_at IS NULL GROUP BY folder_id'),
    env.DB.prepare('SELECT project_id, text, important_at FROM ws_chat WHERE expires_at IS NULL AND (?1 IS NULL OR project_id = ?1) ORDER BY id DESC LIMIT 400').bind(pid),
    env.DB.prepare('SELECT project_id, MAX(created_at) last FROM ws_chat WHERE expires_at IS NULL OR expires_at > ?1 GROUP BY project_id').bind(t),
    env.DB.prepare(`SELECT project_id, title, category, span_end FROM ws_events
      WHERE status = 'active' AND project_id IS NOT NULL AND span_end > ?1 AND span_end <= ?2 ORDER BY span_start LIMIT 300`).bind(later(t, -PASSED_DAYS), t),
  ])).map((r) => r.results);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const rootOf = (id) => { let f = byId.get(id); for (let n = 0; f && f.parent_id !== null && n < 50; n++) f = byId.get(f.parent_id); return f ? f.id : null; };
  const projects = new Map();
  for (const f of folders) if (f.parent_id === null && (pid === null || f.id === pid)) projects.set(f.id, { id: f.id, name: f.name, last: f.created_at, open: [], saved: [], events: [] });
  const each = (rows, key, fn) => { for (const r of rows) { const p = projects.get(key(r)); if (p) fn(p, r); } };
  const touch = (p, iso) => { if (iso && iso > p.last) p.last = iso; };
  each(folders, (f) => rootOf(f.id), (p, f) => touch(p, f.created_at));
  each(items, (i) => i.project_id, (p, i) => { touch(p, i.updated_at); if (!i.done) p.open.push(i); });
  each(files, (f) => rootOf(f.folder_id), (p, f) => touch(p, f.last));
  each(saved, (m) => m.project_id, (p, m) => { touch(p, m.important_at); p.saved.push(m.text); });
  each(chat, (c) => c.project_id, (p, c) => touch(p, c.last));
  each(events, (e) => e.project_id, (p, e) => p.events.push(e));
  return [...projects.values()].sort((a, b) => (b.last < a.last ? -1 : 1));
}

export async function handleAlerts(request, env, user, path) {
  if (path !== 'alerts' || request.method !== 'GET') return null;
  const q = new URL(request.url).searchParams.get('project');
  if (q !== null && !/^\d+$/.test(q)) return json({ ok: false, error: 'not_found' }, 404);
  const t = now(request, env);
  return json({ ok: true, alerts: alertsFor(await loadProjects(env, t, q === null ? null : +q), t) });
}

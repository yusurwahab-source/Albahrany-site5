// Early alerts (T-030): what was forgotten or needs a decision, found in the records by rule. Everything is read with
// the person's own rights, so nobody is told about something they may not see. No model is called, nothing is changed
// and nothing is sent outside: the person gets one short notice a day, and only about what is new.
import { nowIso } from '../util.js';
import { logEvent } from '../events.js';
import { scopeFor, visibilityWhere } from '../permissions.js';
import { getSetting } from '../settings.js';
import { listTasks } from '../tasks.js';
import { startRole, finishRole } from '../roles.js';
import { findDate } from '../documents/text.js';
import { fold, clean } from './text.js';
import { openGaps } from './gaps.js';
import { projectList } from './projects.js';
import { waitingReview } from './depend.js';

const DAY = 864e5, BAGHDAD_MS = 3 * 3600e3, HOURS = { from: 9, to: 13 };
const AFTER = { forgottenTask: 14, lateForOwner: 7, promise: 7, quote: 7, quoteForOwner: 14, project: 30, review: 3, reviewForOwner: 7, contradiction: 3 };   // days
const COST = { times: 3, usd: 1 };                                       // a day that cost this many times the usual one
const PER_NOTICE = 7, REPEAT_DAYS = 14, MOST_TIMES = 2;                   // told again once after two weeks, then left alone
const MANAGER = 'operations_manager';

const PROMISE = /(?<!\p{L})(?:و)?(?:وعد(?:نا|ونا|وا|ت|تنا|ني)?|تعهد(?:وا|ت|نا)?|التزم(?:وا|ت|نا)?|promised|committed to)(?!\p{L})/u;
const DATE_LIKE = /\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}/;
const WEEKDAYS = ['احد', 'اثنين', 'ثلاثاء', 'اربعاء', 'خميس', 'جمعه', 'سبت'];
/** The day a recorded promise falls due: a written date, the next such weekday, or a week. null: a date nobody can be sure of. */
export function promiseDue(body, saidAt) {
  const text = fold(clean(body)), at = text.search(PROMISE);
  if (at < 0) return null;
  const rest = text.slice(at), written = findDate(rest);
  if (written) return written;
  if (DATE_LIKE.test(rest)) return null;
  const said = new Date(Date.parse(saidAt) + BAGHDAD_MS), day = WEEKDAYS.findIndex((d) => new RegExp(`(?<!\\p{L})(?:ال)?${d}(?!\\p{L})`, 'u').test(rest.replace(/ا?لثلاثا(?!\p{L})/u, 'ثلاثاء')));
  const ahead = day < 0 ? AFTER.promise : (day - said.getUTCDay() + 7) % 7 || 7;
  return new Date(said.getTime() + ahead * DAY).toISOString().slice(0, 10);
}
const daysSince = (at, nowMs) => Math.floor((nowMs - Date.parse(at)) / DAY);

/** Our quotations marked as sent, the last one sent of each, with no signed contract filed in that project since. */
export async function sentOffers(db, user, { projectId = null, sharedOnly = false } = {}) {
  const scope = await scopeFor(db, user, 'document.read');
  if (!scope) return [];
  const v = visibilityWhere(scope, user, 'd');
  return (await db.prepare(`SELECT v.id, v.file_name, d.project_id, d.visibility, s.added_by, COALESCE(s.at, s.created_at) AS sent FROM document_states s JOIN document_versions v ON v.id = s.version_id JOIN documents d ON d.id = v.document_id
      WHERE s.state = 'sent' AND s.withdrawn_at IS NULL AND d.kind = 'our_quotation' AND ${v.sql}${projectId ? ' AND d.project_id = ?' : ''}${sharedOnly ? " AND d.visibility = 'shared'" : ''}
        AND NOT EXISTS (SELECT 1 FROM document_states s2 JOIN document_versions v2 ON v2.id = s2.version_id WHERE v2.document_id = d.id AND s2.state = 'sent' AND s2.withdrawn_at IS NULL AND COALESCE(s2.at, s2.created_at) > COALESCE(s.at, s.created_at))
        AND NOT EXISTS (SELECT 1 FROM documents c JOIN document_versions cv ON cv.id = c.current_version_id WHERE c.project_id = d.project_id AND c.kind = 'signed_contract' AND COALESCE(cv.doc_date, cv.created_at) >= substr(COALESCE(s.at, s.created_at), 1, 10))`).bind(...v.args, ...(projectId ? [projectId] : [])).all()).results || [];
}

/** Everything worth this person's attention now: { key, decide, rank, text }, the owner's decisions first. */
export async function findAlerts(db, user, users, nowMs = Date.now()) {
  const out = [], owner = user.role === 'owner', name = (id) => users.find((u) => u.id === id)?.name || 'بدون شخص مسؤول', old = (at, days) => !!at && nowMs - Date.parse(at) >= days * DAY;
  const add = (kind, id, rank, decide, text) => out.push({ key: `${kind}:${id}`, kind, rank, decide, text });
  // "stop following this project" holds here too
  const followed = new Map(), follows = async (projectId) => { const k = projectId || null; if (!followed.has(k)) followed.set(k, await getSetting(db, 'feature.auto_followups', { projectId: k }, true)); return followed.get(k); };
  const { projects } = await scopeFor(db, user, 'document.read') ? await projectList(db, user) : { projects: [] }, project = (id) => projects.find((p) => p.id === id);
  const running = async (id) => !['done', 'cancelled'].includes(project(id)?.state) && await follows(id);

  if (await scopeFor(db, user, 'task.read')) for (const t of await listTasks(db, user)) {
    if (!(await follows(t.project_id)) || String(t.source_ref || '').startsWith('review:')) continue;   // reviews are looked at below
    const mine = (t.assignee_id || t.requester_id) === user.id, touched = t.last_update_at || t.created_at;
    if (mine && !t.due_at && !t.follow_up_at && old(touched, AFTER.forgottenTask)) add('task', t.id, 5, false, `مهمة بدون موعد وما تحدثت من ${daysSince(touched, nowMs)} يوم: ${t.title}`);
    if (owner && !mine && t.due_at && old(t.due_at, AFTER.lateForOwner)) add('late', t.id, 2, true, `متأخرة ${daysSince(t.due_at, nowMs)} يوم عند ${name(t.assignee_id)}: ${t.title}`);
  }

  const memory = await scopeFor(db, user, 'memory.read');
  if (memory) {
    const v = visibilityWhere(memory, user, 'm');
    const rows = (await db.prepare(`SELECT m.id, m.body, m.entity_id, m.created_at FROM memory_records m WHERE m.author_id = ? AND m.source_kind = 'user_message' AND m.status IN ('approved','draft') AND ${v.sql} AND (m.body LIKE '%وعد%' OR m.body LIKE '%تعهد%' OR m.body LIKE '%لتزم%' OR m.body LIKE '%promised%' OR m.body LIKE '%committed to%')`).bind(user.id, ...v.args).all()).results || [];
    const today = nowIso(nowMs + BAGHDAD_MS).slice(0, 10);
    for (const m of rows) { const due = promiseDue(m.body, m.created_at); if (due && due < today && await running(m.entity_id)) add('promise', m.id, 3, false, `وعد فات موعده (${due}) وما مسجل إنه صار: ${m.body.slice(0, 120)}`); }
  }

  for (const q of await sentOffers(db, user)) {
    const mine = q.added_by === user.id, late = old(q.sent, AFTER.quoteForOwner);
    if (!(await running(q.project_id)) || !(mine ? old(q.sent, AFTER.quote) : owner && late)) continue;
    add('quote', q.id, 4, owner && late, `عرض انرسل من ${daysSince(q.sent, nowMs)} يوم وما مسجل عقد بعده، يحتاج متابعة: ${q.file_name}${project(q.project_id) ? ` (${project(q.project_id).name})` : ''}`);
  }

  for (const f of await waitingReview(db, user)) {
    const age = daysSince(f.since, nowMs);
    if (f.assignee === user.id ? age >= AFTER.review : owner && age >= AFTER.reviewForOwner) add('review', `${f.kind}:${f.id}:${f.since}`, 1, owner && f.assignee !== user.id, `${f.title} بعده ما تراجع من ${age} يوم، بعد ما تغير ${f.because}${f.assignee && f.assignee !== user.id ? ` (عند ${name(f.assignee)})` : ''}`);
  }

  if (owner) {
    for (const p of projects) if (p.state === 'open' && old(p.last_activity, AFTER.project) && await follows(p.id)) add('project', `${p.id}:${p.last_activity}`, 5, true, `مشروع ${p.name} شغال بالسجل وما بيه حركة من ${daysSince(p.last_activity, nowMs)} يوم. بعده شغال؟`);
    for (const g of await openGaps(db, user)) if (g.why === 'contradiction' && old(g.created_at, AFTER.contradiction)) add('conflict', g.id, 2, true, g.question);
    if (await scopeFor(db, user, 'costs.read')) {
      // yesterday against the 14 days before it
      const day = (n) => nowIso(nowMs - n * DAY).slice(0, 10), usd = async (from, to) => (await db.prepare('SELECT COALESCE(SUM(usd), 0) AS s FROM costs WHERE at >= ? AND at < ?').bind(from, to).first()).s;
      const spent = await usd(day(1), day(0)), usual = (await usd(day(15), day(1))) / 14;
      if (spent >= COST.usd && spent >= usual * COST.times) add('cost', day(1), 1, true, `كلفة الذكاء الاصطناعي البارحة ${spent.toFixed(2)} دولار، والمعتاد باليوم ${usual.toFixed(2)}`);
    }
  }
  return out.sort((a, b) => b.decide - a.decide || a.rank - b.rank);
}

export function alertsText(list, shown = list.length) {
  const some = list.slice(0, shown), block = (title, rows) => (rows.length ? `${title}:\n${rows.map((a) => '- ' + a.text).join('\n')}` : '');
  return [block('يحتاج قرارك', some.filter((a) => a.decide)), block('للمتابعة', some.filter((a) => !a.decide)), list.length > shown ? `وبعد ${list.length - shown} غيرها. اكتب «شنو يحتاج انتباهي» وأعرضها كلها.` : ''].filter(Boolean).join('\n\n');
}

/** Called by the scheduled pass, which holds the lease and respects a pause. Once a morning for each person. */
export async function runAlerts(db, nowMs = Date.now()) {
  const local = new Date(nowMs + BAGHDAD_MS), hour = local.getUTCHours(), today = local.toISOString().slice(0, 10);
  if (hour < HOURS.from || hour >= HOURS.to) return;
  if (!(await getSetting(db, 'feature.early_alerts', {}, false)) || !(await getSetting(db, 'feature.automations', {}, true))) return;
  if ((await db.prepare('SELECT status FROM roles_registry WHERE name = ?').bind(MANAGER).first())?.status === 'disabled') return;
  const users = (await db.prepare('SELECT * FROM users WHERE active = 1').all()).results || [];
  for (const user of users) {
    const claimed = (await db.prepare(`INSERT INTO coordination_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value != excluded.value`).bind('alerts:' + user.id, today).run()).meta.changes;
    if (!claimed) continue;
    const all = await findAlerts(db, user, users, nowMs), told = new Map(((await db.prepare('SELECT * FROM alerts_told WHERE user_id = ?').bind(user.id).all()).results || []).map((t) => [t.key, t]));
    // what is settled is forgotten, so that it counts as new if it comes back
    const gone = [...told.keys()].filter((k) => !all.some((a) => a.key === k));
    if (gone.length) await db.prepare('DELETE FROM alerts_told WHERE user_id = ? AND key IN (SELECT value FROM json_each(?))').bind(user.id, JSON.stringify(gone)).run();
    const fresh = all.filter((a) => { const t = told.get(a.key); return !t || (t.times < MOST_TIMES && nowMs - Date.parse(t.told_at) >= REPEAT_DAYS * DAY); });
    if (!fresh.length) continue;
    await startRole(db, MANAGER, { taskRef: 'schedule' });
    await logEvent(db, { actor: { kind: 'role', id: MANAGER }, type: 'notice.pending', subjectKind: 'user', subjectId: user.id, data: { userId: user.id, kind: 'early_alert', text: `🔎 تنبيه مبكر\n\n${alertsText(fresh, PER_NOTICE)}` } });
    await db.batch(fresh.slice(0, PER_NOTICE).map((a) => db.prepare('INSERT INTO alerts_told (user_id, key, told_at) VALUES (?,?,?) ON CONFLICT (user_id, key) DO UPDATE SET times = times + 1, told_at = excluded.told_at').bind(user.id, a.key, nowIso(nowMs))));
    await finishRole(db, MANAGER, { taskRef: 'schedule' });
  }
}

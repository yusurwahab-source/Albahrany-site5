// The coordination pass, run by the scheduler. An approved source changed: everything built on it is flagged and the
// people who own it get one task each. Once a week, when switched on, an internal review. Records and rules only:
// no model is called here, nothing it writes can start it again, and every step can be repeated safely.
import { newId, nowIso, jobTitle } from '../util.js';
import { logEvent } from '../events.js';
import { scopeFor, canUseVisibility } from '../permissions.js';
import { getSetting } from '../settings.js';
import { createTask } from '../tasks.js';
import { startRole, finishRole } from '../roles.js';
import { spend } from '../resources.js';
import { reached, loadNodes, keyOf, approvedVersion } from './depend.js';
import { workReview, reviewText, coordinationCheck, coordinationText } from './office.js';
import { runAlerts } from './alerts.js';
import { PROJECT_STATES, REASONS } from './control.js';

const OFFICER = 'coordination_officer', LEASE_MS = 5 * 60e3, EVENTS_PER_RUN = 50, DAY = 864e5, FOLLOW_UP_DAYS = 2;
const BAGHDAD_MS = 3 * 3600e3, REVIEW = { weekday: 0, from: 8, to: 12 };   // Sunday morning, the start of the working week
const REPEATED = 3;                                                       // the same failure this often in a week is worth a line

export async function runCoordination(env, nowMs = Date.now()) {
  const db = env.HQ_DB;
  if (await getSetting(db, 'work.background_paused', {}, false)) return;
  if ((await db.prepare('SELECT status FROM roles_registry WHERE name = ?').bind(OFFICER).first())?.status === 'disabled') return;
  const mine = nowIso(Date.now() + LEASE_MS) + '#' + newId('run');
  if (!(await db.prepare("UPDATE coordination_state SET value = ? WHERE key = 'lease' AND value < ?").bind(mine, nowIso()).run()).meta.changes) return;
  let working = false;
  // the role starts when there is really something to do, not every minute
  const work = async () => { if (!working) { await startRole(db, OFFICER, { taskRef: 'schedule' }); working = true; } };
  let outcome = 'stopped';
  try {
    await settle(db);
    await noticeChanges(db, work);
    await openReviews(db, nowMs, work);
    await internalReview(db, nowMs, work);
    await runAlerts(db, nowMs);
    await offerReviews(db, nowMs);
    outcome = 'done';
  } finally {
    if (working) await finishRole(db, OFFICER, { taskRef: 'schedule', outcome });
    await db.prepare("UPDATE coordination_state SET value = '' WHERE key = 'lease' AND value = ?").bind(mine).run();
  }
}

/** A finished study is worth a second look. It costs money, so it is only offered, once, to the person who started it. */
async function offerReviews(db, nowMs) {
  const jobs = (await db.prepare(`SELECT id, owner_id, goal, project_id, task_ref FROM exec_jobs j WHERE status = 'done' AND review_of IS NULL AND finished_at >= ? AND skills LIKE '%"name":"study"%'
      AND NOT EXISTS (SELECT 1 FROM exec_jobs r WHERE r.review_of = j.id) AND NOT EXISTS (SELECT 1 FROM coordination_state s WHERE s.key = 'review_offer:' || j.id) LIMIT 10`).bind(nowIso(nowMs - 3 * DAY)).all()).results || [];
  for (const j of jobs) {
    const scope = { projectId: j.project_id, taskId: j.task_ref };
    if (!(await getSetting(db, 'feature.heavy_tasks', scope, true)) || (await db.prepare("SELECT status FROM roles_registry WHERE name = 'quality_assurance'").first())?.status === 'disabled') continue;
    if (!(await db.prepare("INSERT OR IGNORE INTO coordination_state (key, value) VALUES (?, 'offered')").bind('review_offer:' + j.id).run()).meta.changes) continue;
    await logEvent(db, { actor: { kind: 'role', id: OFFICER }, type: 'notice.pending', subjectKind: 'user', subjectId: j.owner_id, data: { userId: j.owner_id, kind: 'review_offer', jobId: j.id,
      text: `خلصت الدراسة: ${jobTitle(j.goal)}\nتريد مراجعة مستقلة قبل ما تعتمد عليها؟ هي مدفوعة، وأعرض حد كلفتها قبل ما تبدي. اكتب «راجع الدراسة».` } });
  }
}

/** A closed review task closes its flags; from then on the item counts as checked against what is approved now. */
async function settle(db) {
  const rows = (await db.prepare("SELECT f.* FROM review_flags f JOIN tasks t ON t.id = f.task_id WHERE f.resolved_at IS NULL AND t.status IN ('done','cancelled') LIMIT 500").all()).results || [];
  for (const f of rows) {
    const approved = !f.via_id && f.cause_kind === 'document' ? await approvedVersion(db, f.cause_id) : null;
    await db.batch([
      ...(approved ? [db.prepare("UPDATE dependencies SET on_version = ? WHERE item_kind = ? AND item_id = ? AND on_kind = 'document' AND on_id = ?").bind(approved, f.item_kind, f.item_id, f.cause_id)] : []),
      db.prepare('UPDATE review_flags SET resolved_at = ? WHERE id = ?').bind(nowIso(), f.id),
    ]);
  }
}

async function noticeChanges(db, work) {
  const events = (await db.prepare(`SELECT * FROM events e WHERE type IN ('document.state_recorded','document.state_withdrawn','memory.approved','memory.superseded')
      AND NOT EXISTS (SELECT 1 FROM coordination_events c WHERE c.event_id = e.id) ORDER BY at, rowid LIMIT ?`).bind(EVENTS_PER_RUN).all()).results || [];
  // one event that fails is tried again next time and never holds up the others
  for (const e of events) try {
    const change = e.subject_kind === 'document' ? await documentChange(db, e) : await memoryChange(db, e);
    const items = change?.links.length ? await reached(db, change.source, change.links, e.at) : [];
    if (items.length) {
      await work();
      const by = e.actor_kind === 'user' ? e.actor_id : null, at = nowIso();
      const rows = items.map((i) => db.prepare(`INSERT OR IGNORE INTO review_flags (id, item_kind, item_id, cause_kind, cause_id, cause_key, what, via_kind, via_id, visibility, owner_id, changed_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(newId('flg'), i.node.kind, i.node.id, change.source.kind, change.source.id, change.key, change.what, i.via?.kind ?? null, i.via?.id ?? null, i.visibility, i.owner, by, at));
      for (let n = 0; n < rows.length; n += 50) await db.batch(rows.slice(n, n + 50));
      await logEvent(db, { actor: { kind: 'role', id: OFFICER }, type: 'dependency.flagged', subjectKind: change.source.kind, subjectId: change.source.id, data: { items: items.length, cause: e.id } });
    }
    await db.batch([...(change?.after || []), db.prepare('INSERT OR IGNORE INTO coordination_events (event_id) VALUES (?)').bind(e.id)]);
  } catch (err) { console.error('coordination', e.id, String(err?.message || err)); }
}
const linksOn = async (db, kind, ids, at) => (await db.prepare('SELECT * FROM dependencies WHERE on_kind = ? AND on_id IN (SELECT value FROM json_each(?)) AND created_at <= ?').bind(kind, JSON.stringify(ids), at).all()).results || [];

/** Another version was approved, or the approval was taken back. What was already built on that version is not touched. */
async function documentChange(db, e) {
  const { versionId, state } = JSON.parse(e.data);
  if (state !== 'approved') return null;
  const now = await approvedVersion(db, e.subject_id), withdrawn = e.type === 'document.state_withdrawn';
  if (withdrawn ? now === versionId : now !== versionId) return null;      // undone or overtaken since: the later event speaks
  const name = (await db.prepare('SELECT file_name FROM document_versions WHERE id = ?').bind(versionId).first())?.file_name || '';
  const links = (await linksOn(db, 'document', [e.subject_id], e.at)).filter((l) => (withdrawn ? l.on_version === versionId : l.on_version !== versionId));
  return { source: { kind: 'document', id: e.subject_id }, key: e.id, what: withdrawn ? `انسحب اعتماد ${name}` : `انعتمدت نسخة ثانية: ${name}`, links };
}
/** An approved record was replaced by an approved one, at once or after its draft was approved. The links move to the new record. */
async function memoryChange(db, e) {
  const id = e.type === 'memory.superseded' ? JSON.parse(e.data).by : e.subject_id;
  const fresh = await db.prepare('SELECT * FROM memory_records WHERE id = ?').bind(id).first();
  if (!fresh?.supersedes || !fresh.approved_at) return null;
  const older = [];
  for (let next = fresh.supersedes; next && older.length < 50;) { const r = await db.prepare('SELECT id, supersedes, approved_at FROM memory_records WHERE id = ?').bind(next).first(); if (!r) break; older.push(r); next = r.supersedes; }
  const ids = JSON.stringify(older.map((r) => r.id));
  return { source: { kind: 'memory_record', id }, key: 'memory:' + id, what: 'تغيرت المعلومة المعتمدة', links: older.some((r) => r.approved_at) ? await linksOn(db, 'memory_record', older.map((r) => r.id), e.at) : [],
    after: ['on', 'item'].flatMap((side) => [
      db.prepare(`UPDATE OR IGNORE dependencies SET ${side}_id = ? WHERE ${side}_kind = 'memory_record' AND ${side}_id IN (SELECT value FROM json_each(?))`).bind(id, ids),
      db.prepare(`DELETE FROM dependencies WHERE ${side}_kind = 'memory_record' AND ${side}_id IN (SELECT value FROM json_each(?))`).bind(ids)]) };
}

/** One task per change, person and project, for the flags that have none yet. */
async function openReviews(db, nowMs, work) {
  const flags = (await db.prepare('SELECT * FROM review_flags WHERE resolved_at IS NULL AND task_id IS NULL ORDER BY created_at, rowid LIMIT 2000').all()).results || [];
  if (!flags.length) return;
  const nodes = await loadNodes(db, flags.flatMap((f) => [{ kind: f.item_kind, id: f.item_id }, { kind: f.cause_kind, id: f.cause_id }, ...(f.via_id ? [{ kind: f.via_kind, id: f.via_id }] : [])]));
  const users = (await db.prepare('SELECT * FROM users WHERE active = 1 ORDER BY created_at, rowid').all()).results || [], person = (id) => users.find((u) => u.id === id);
  const chief = users.find((u) => u.role === 'owner'), groups = new Map(), sees = new Map(), held = new Map();
  if (!chief) return;
  for (const u of users) sees.set(u.id, await scopeFor(db, u, 'task.read'));
  for (const f of flags) {
    const item = nodes.get(keyOf(f.item_kind, f.item_id));
    if (!item?.open) { await db.prepare('UPDATE review_flags SET resolved_at = ? WHERE id = ?').bind(nowIso(), f.id).run(); continue; }   // finished or gone meanwhile
    if (f.owner_id && !person(f.owner_id)) continue;
    // a project that was told to rest, or automations switched off: the flag is there for whoever asks, no task is opened
    if (!held.has(item.project_id)) held.set(item.project_id, !(await getSetting(db, 'feature.automations', { projectId: item.project_id }, true)));
    if (held.get(item.project_id)) continue;
    const able = (u) => (u && sees.get(u.id) && canUseVisibility(sees.get(u.id), f.visibility) ? u : null);
    const who = f.owner_id ? person(f.owner_id) : able(person(item.responsible)) || chief;
    const key = `review:${f.cause_key}:${who.id}:${f.visibility}:${item.project_id || ''}`;
    if (!groups.has(key)) groups.set(key, { who, by: f.owner_id ? who : able(person(f.changed_by)) || chief, project: item.project_id, first: f, flags: [] });
    groups.get(key).flags.push([f, item]);
  }
  for (const [key, g] of groups) {
    await work();
    const cause = nodes.get(keyOf(g.first.cause_kind, g.first.cause_id))?.title || '';
    const list = g.flags.map(([f, item]) => `- ${item.title}${f.via_id ? ` (عن طريق ${nodes.get(keyOf(f.via_kind, f.via_id))?.title || ''})` : ''}`);
    // a pass that was cut off after the task was written finds it here
    let task = await db.prepare('SELECT id, title FROM tasks WHERE source_ref = ? LIMIT 1').bind(key).first();
    if (!task) {
      const project = g.project && await db.prepare("SELECT id FROM entities WHERE id = ? AND kind = 'project'").bind(g.project).first();
      const row = await createTask(db, g.by, { title: `مراجعة بعد تغيير: ${cause}`, details: `${g.first.what}\nيعتمد عليها:\n${list.join('\n')}\nإذا راجعتها وعدلت اللازم، سجل المهمة منتهية.`,
        assigneeId: g.who.id, projectId: project?.id || null, priority: 'high', followUpAt: nowIso(nowMs + FOLLOW_UP_DAYS * DAY), visibility: g.first.visibility, sourceRef: key });
      task = { id: row?.id || (await db.prepare('SELECT id FROM tasks WHERE source_ref = ?').bind(key).first()).id };
      await logEvent(db, { type: 'notice.pending', subjectKind: 'user', subjectId: g.who.id, data: { userId: g.who.id, kind: 'review_needed', taskId: task.id,
        text: `🔁 ${cause}: ${g.first.what}\nيحتاج مراجعتك لأنه يعتمد عليها:\n${list.slice(0, 7).join('\n')}${list.length > 7 ? `\n- وبعد ${list.length - 7} غيرها بالمهمة` : ''}` } });
    }
    for (let n = 0; n < g.flags.length; n += 50) await db.batch(g.flags.slice(n, n + 50).map(([f]) => db.prepare('UPDATE review_flags SET task_id = ? WHERE id = ?').bind(task.id, f.id)));
  }
}

/** Once a week for each owner, when switched on: what stands still, what collides, what keeps failing, what it cost. It only reports. */
async function internalReview(db, nowMs, work) {
  const local = new Date(nowMs + BAGHDAD_MS), hour = local.getUTCHours();
  if (local.getUTCDay() !== REVIEW.weekday || hour < REVIEW.from || hour >= REVIEW.to) return;
  if (!(await getSetting(db, 'feature.internal_review', {}, false)) || !(await getSetting(db, 'feature.automations', {}, true))) return;
  const users = (await db.prepare('SELECT * FROM users WHERE active = 1').all()).results || [], since = nowIso(nowMs - 7 * DAY), now = nowIso(nowMs);
  for (const user of users.filter((u) => u.role === 'owner')) {
    const claim = `internal_review:${user.id}:${local.toISOString().slice(0, 10)}`;
    if (!(await db.prepare('INSERT OR IGNORE INTO coordination_state (key, value) VALUES (?, ?)').bind(claim, now).run()).meta.changes) continue;
    await work();
    try { await writeReview(db, { nowMs, since, now, user, users }); }
    catch (e) { await db.prepare('DELETE FROM coordination_state WHERE key = ?').bind(claim).run(); throw e; }
  }
}
async function writeReview(db, { nowMs, since, now, user, users }) {
  const ctx = { db, user, users, group: false, visibility: 'shared' };
  const failed = (await db.prepare(`SELECT json_extract(data, '$.failed') AS why, COUNT(*) AS n FROM events WHERE type = 'brain.handled' AND at >= ? AND at < ? AND json_extract(data, '$.failed') IS NOT NULL GROUP BY why HAVING n >= ? ORDER BY n DESC`).bind(since, now, REPEATED).all()).results || [];
  const opened = (await db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE source_ref LIKE 'review:%' AND created_at >= ? AND created_at < ?").bind(since, now).first()).n;
  const week = (await db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM costs WHERE at >= ? AND at < ?').bind(since, now).first()).usd;
  const { spent } = await spend(db, { nowMs }), limit = await getSetting(db, 'budget.monthly_usd', {}, 0), usd = (n) => String(Math.round(n * 100) / 100);
  const text = ['المراجعة الداخلية لهذا الأسبوع:', reviewText(await workReview(ctx, nowMs)), coordinationText(await coordinationCheck(ctx), PROJECT_STATES),
    failed.length ? `أخطاء تكررت:\n${failed.map((f) => `- ${REASONS[f.why] || f.why} (${f.n} مرات)`).join('\n')}` : '',
    `كلفة الذكاء الاصطناعي: ${usd(week)} دولار هذا الأسبوع، و${usd(spent)} من ${usd(limit)} هذا الشهر. مهام المراجعة اللي انفتحت: ${opened}.`].filter(Boolean).join('\n\n');
  await logEvent(db, { type: 'notice.pending', subjectKind: 'user', subjectId: user.id, data: { userId: user.id, kind: 'internal_review', text } });
}

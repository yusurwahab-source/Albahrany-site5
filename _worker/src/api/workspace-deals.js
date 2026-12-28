// /api/workspace/projects/<id>/deals and /api/workspace/deals/* — the transactions of a project
// («المعاملات»): a title, the offer's reference number, an optional folder of the project, the next
// follow-up date, and the steps people recorded. Every change is written to the audit log.
// Nothing is derived from the files: a step exists only because a person recorded it.
import { json, nowIso } from '../lib/util.js';
import { bad, body, audit, auditStmt, folderById, allFolders } from './workspace.js';
import { STEPS, isStep, stageOf, readDeal, readStep, cleanDate } from '../lib/deals.js';

export const dealsMeta = () => STEPS;

export async function handleDeals(request, env, user, path) {
  const m = request.method;
  let r;
  if ((r = path.match(/^projects\/(\d+)\/deals$/))) {
    if (m === 'GET') return listDeals(env, +r[1]);
    if (m === 'POST') return createDeal(env, +r[1], await body(request), user);
  }
  if ((r = path.match(/^deals\/(\d+)$/))) {
    if (m === 'PATCH') return patchDeal(env, +r[1], await body(request), user);
    if (m === 'DELETE') return user.admin ? deleteDeal(env, +r[1], user) : bad('admin_only', 403);
  }
  if ((r = path.match(/^deals\/(\d+)\/steps\/([a-z_]{1,30})$/))) {
    if (!isStep(r[2])) return bad('step');
    if (m === 'PUT') return recordStep(env, +r[1], r[2], await body(request), user);
    if (m === 'DELETE') return clearStep(env, +r[1], r[2], user);
  }
  return null;
}

async function projectOf(env, id) {
  const f = await folderById(env, id);
  return f && f.parent_id === null ? f : null;
}
const dealById = (env, id) => env.DB.prepare('SELECT * FROM ws_deals WHERE id = ?1').bind(id).first();

/** null (no folder), the folder's id when it lies inside the project, or undefined when it does not. */
async function folderInProject(env, projectId, v) {
  if (v == null || v === '') return null;
  const id = Number(v);
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const path = (await allFolders(env)).pathOf(id);
  return path.length && path[0].id === projectId ? id : undefined;
}

async function listDeals(env, projectId) {
  if (!(await projectOf(env, projectId))) return bad('not_found', 404);
  const [all, deals, steps] = await Promise.all([
    allFolders(env),
    env.DB.prepare(`SELECT d.id, d.folder_id, d.title, d.ref, d.follow_up, d.closed_at, d.closed_by, d.updated_at, d.updated_by, f.name AS folder_name,
        (SELECT COUNT(*) FROM ws_files x WHERE x.folder_id = d.folder_id AND x.deleted_at IS NULL) AS files
      FROM ws_deals d LEFT JOIN ws_folders f ON f.id = d.folder_id WHERE d.project_id = ?1 ORDER BY d.closed_at IS NOT NULL, d.id`).bind(projectId).all(),
    env.DB.prepare('SELECT s.deal_id, s.step, s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by FROM ws_deal_steps s JOIN ws_deals d ON d.id = s.deal_id WHERE d.project_id = ?1').bind(projectId).all(),
  ]);
  const byDeal = new Map();
  for (const s of steps.results) { if (!byDeal.has(s.deal_id)) byDeal.set(s.deal_id, []); byDeal.get(s.deal_id).push(s); }
  return json({ ok: true, deals: deals.results.map((d) => {
    const mine = (byDeal.get(d.id) || []).map(({ deal_id, ...s }) => s);
    // a folder moved to another project since it was chosen no longer belongs to this transaction
    const path = d.folder_id ? all.pathOf(d.folder_id) : [];
    const here = path.length && path[0].id === projectId;
    return { ...d, folder_id: here ? d.folder_id : null, folder_name: here ? d.folder_name : null, files: here ? d.files : 0, steps: mine, stage: stageOf(mine) };
  }) });
}

async function createDeal(env, projectId, b, user) {
  if (!(await projectOf(env, projectId))) return bad('not_found', 404);
  const v = readDeal(b, false);
  if (v.error) return bad(v.error);
  const folderId = await folderInProject(env, projectId, b.folder_id);
  if (folderId === undefined) return bad('folder');
  const now = nowIso();
  const [res] = await env.DB.batch([
    env.DB.prepare('INSERT INTO ws_deals (project_id, folder_id, title, ref, created_at, created_by, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?5, ?6)')
      .bind(projectId, folderId, v.title, v.ref || '', now, user.email),
    auditStmt(env, user.email, 'deal', 'project:' + projectId, v.title),
  ]);
  return json({ ok: true, id: res.meta.last_row_id }, 201);
}

async function patchDeal(env, id, b, user) {
  const d = await dealById(env, id);
  if (!d) return bad('not_found', 404);
  const v = readDeal(b, true);
  if (v.error) return bad(v.error);
  let folderId = d.folder_id, followUp = d.follow_up, closedAt = d.closed_at, closedBy = d.closed_by;
  if (b.folder_id !== undefined) {
    folderId = await folderInProject(env, d.project_id, b.folder_id);
    if (folderId === undefined) return bad('folder');
  }
  if (b.follow_up !== undefined) {
    followUp = b.follow_up == null || b.follow_up === '' ? null : cleanDate(b.follow_up);
    if (b.follow_up && !followUp) return bad('date');
  }
  const now = nowIso();
  if (b.closed !== undefined && !!b.closed !== !!d.closed_at) {
    closedAt = b.closed ? now : null;
    closedBy = b.closed ? user.email : null;
    if (b.closed) followUp = null; // a closed transaction has nothing left to follow up
  }
  const title = v.title ?? d.title, ref = v.ref ?? d.ref;
  const changed = ['title', 'ref', 'folder', 'follow_up', 'closed'].filter((k, i) => [title !== d.title, ref !== d.ref, folderId !== d.folder_id, followUp !== d.follow_up, closedAt !== d.closed_at][i]);
  if (!changed.length) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare('UPDATE ws_deals SET title = ?1, ref = ?2, folder_id = ?3, follow_up = ?4, closed_at = ?5, closed_by = ?6, updated_at = ?7, updated_by = ?8 WHERE id = ?9')
      .bind(title, ref, folderId, followUp, closedAt, closedBy, now, user.email, id),
    auditStmt(env, user.email, 'deal-edit', 'deal:' + id, changed.join(',')),
  ]);
  return json({ ok: true });
}

/** Administrator only: staff close a transaction, they do not delete it. */
async function deleteDeal(env, id, user) {
  const d = await dealById(env, id);
  if (!d) return bad('not_found', 404);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ws_deal_steps WHERE deal_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_deals WHERE id = ?1').bind(id),
    auditStmt(env, user.email, 'deal-delete', 'project:' + d.project_id, d.title),
  ]);
  return json({ ok: true });
}

async function recordStep(env, id, step, b, user) {
  const d = await dealById(env, id);
  if (!d) return bad('not_found', 404);
  if (d.closed_at) return bad('closed', 409);
  const v = readStep(b);
  if (v.error) return bad(v.error);
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO ws_deal_steps (deal_id, step, on_date, by_name, note, recorded_at, recorded_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
      ON CONFLICT (deal_id, step) DO UPDATE SET on_date = excluded.on_date, by_name = excluded.by_name, note = excluded.note, recorded_at = excluded.recorded_at, recorded_by = excluded.recorded_by`)
      .bind(id, step, v.on_date, v.by_name, v.note, now, user.email),
    env.DB.prepare('UPDATE ws_deals SET updated_at = ?1, updated_by = ?2 WHERE id = ?3').bind(now, user.email, id),
    auditStmt(env, user.email, 'deal-step', 'deal:' + id, [step, v.on_date || 'no-date', v.by_name].join(' | ')),
  ]);
  return json({ ok: true });
}

async function clearStep(env, id, step, user) {
  const d = await dealById(env, id);
  if (!d) return bad('not_found', 404);
  if (d.closed_at) return bad('closed', 409);
  const res = await env.DB.prepare('DELETE FROM ws_deal_steps WHERE deal_id = ?1 AND step = ?2').bind(id, step).run();
  if (!res.meta.changes) return bad('not_found', 404);
  await audit(env, user.email, 'deal-step-clear', 'deal:' + id, step);
  return json({ ok: true });
}

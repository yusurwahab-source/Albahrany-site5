// /api/workspace/projects/<id>/deals and /api/workspace/deals/* — the transactions of a project
// («المعاملات»): a title, the offer's reference number, an optional folder of the project, the next
// follow-up date, who is responsible, and its own list of steps. A new transaction starts from the
// suggested list (src/lib/deals.js); people rename, add, remove and reorder the steps, name who is
// responsible for a step and tag it. Every change is written to the audit log. Nothing is derived
// from the files: a step is recorded only because a person recorded it.
import { json, nowIso } from '../lib/util.js';
import { bad, body, auditStmt, folderById, allFolders } from './workspace.js';
import { STEPS, LIMITS, stageOf, shortLabel, readDeal, readStep, readItem, cleanDate } from '../lib/deals.js';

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
  if ((r = path.match(/^deals\/(\d+)\/steps$/)) && m === 'POST') return addItem(env, +r[1], await body(request), user);
  if ((r = path.match(/^deals\/(\d+)\/steps\/(\d+)$/))) {
    if (m === 'PATCH') return patchItem(env, +r[1], +r[2], await body(request), user);
    if (m === 'DELETE') return removeItem(env, +r[1], +r[2], user);
  }
  if ((r = path.match(/^deals\/(\d+)\/steps\/(\d+)\/record$/))) {
    if (m === 'PUT') return recordStep(env, +r[1], +r[2], await body(request), user);
    if (m === 'DELETE') return clearStep(env, +r[1], +r[2], user);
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
    env.DB.prepare(`SELECT d.id, d.folder_id, d.title, d.ref, d.owner, d.follow_up, d.closed_at, d.closed_by, d.updated_at, d.updated_by, f.name AS folder_name,
        (SELECT COUNT(*) FROM ws_files x WHERE x.folder_id = d.folder_id AND x.deleted_at IS NULL) AS files
      FROM ws_deals d LEFT JOIN ws_folders f ON f.id = d.folder_id WHERE d.project_id = ?1 ORDER BY d.closed_at IS NOT NULL, d.id`).bind(projectId).all(),
    env.DB.prepare('SELECT s.id, s.deal_id, s.pos, s.label, s.std, s.owner, s.tags, s.on_date, s.by_name, s.note, s.recorded_at, s.recorded_by FROM ws_deal_items s JOIN ws_deals d ON d.id = s.deal_id WHERE d.project_id = ?1 ORDER BY s.deal_id, s.pos, s.id').bind(projectId).all(),
  ]);
  const byDeal = new Map();
  for (const s of steps.results) { if (!byDeal.has(s.deal_id)) byDeal.set(s.deal_id, []); byDeal.get(s.deal_id).push(s); }
  return json({ ok: true, deals: deals.results.map((d) => {
    const mine = (byDeal.get(d.id) || []).map(({ deal_id, ...s }) => s);
    // a folder moved to another project since it was chosen no longer belongs to this transaction
    const path = d.folder_id ? all.pathOf(d.folder_id) : [];
    const here = path.length && path[0].id === projectId;
    const stage = stageOf(mine);
    return { ...d, folder_id: here ? d.folder_id : null, folder_name: here ? d.folder_name : null, files: here ? d.files : 0, steps: mine, stage: stage ? shortLabel(stage) : null };
  }) });
}

async function createDeal(env, projectId, b, user) {
  if (!(await projectOf(env, projectId))) return bad('not_found', 404);
  const v = readDeal(b, false);
  if (v.error) return bad(v.error);
  const folderId = await folderInProject(env, projectId, b.folder_id);
  if (folderId === undefined) return bad('folder');
  const now = nowIso();
  const res = await env.DB.prepare('INSERT INTO ws_deals (project_id, folder_id, title, ref, owner, created_at, created_by, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?6, ?7)')
    .bind(projectId, folderId, v.title, v.ref || '', v.owner || '', now, user.email).run();
  const id = res.meta.last_row_id;
  // the suggested list, as this transaction's own steps from now on
  await env.DB.batch([
    ...STEPS.map((st, i) => env.DB.prepare('INSERT INTO ws_deal_items (deal_id, pos, label, std, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(id, i, st.label, st.key, now, user.email)),
    auditStmt(env, user.email, 'deal', 'project:' + projectId, v.title),
  ]);
  return json({ ok: true, id }, 201);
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
  const title = v.title ?? d.title, ref = v.ref ?? d.ref, owner = v.owner ?? d.owner;
  const changed = ['title', 'ref', 'owner', 'folder', 'follow_up', 'closed'].filter((k, i) => [title !== d.title, ref !== d.ref, owner !== d.owner, folderId !== d.folder_id, followUp !== d.follow_up, closedAt !== d.closed_at][i]);
  if (!changed.length) return json({ ok: true });
  await env.DB.batch([
    env.DB.prepare('UPDATE ws_deals SET title = ?1, ref = ?2, folder_id = ?3, follow_up = ?4, closed_at = ?5, closed_by = ?6, updated_at = ?7, updated_by = ?8, owner = ?10 WHERE id = ?9')
      .bind(title, ref, folderId, followUp, closedAt, closedBy, now, user.email, id, owner),
    auditStmt(env, user.email, 'deal-edit', 'deal:' + id, changed.join(',')),
  ]);
  return json({ ok: true });
}

/** Administrator only: staff close a transaction, they do not delete it. */
async function deleteDeal(env, id, user) {
  const d = await dealById(env, id);
  if (!d) return bad('not_found', 404);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ws_deal_items WHERE deal_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_deal_steps WHERE deal_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_deals WHERE id = ?1').bind(id),
    auditStmt(env, user.email, 'deal-delete', 'project:' + d.project_id, d.title),
  ]);
  return json({ ok: true });
}

const itemOf = (env, dealId, itemId) => env.DB.prepare('SELECT * FROM ws_deal_items WHERE id = ?1 AND deal_id = ?2').bind(itemId, dealId).first();
const touch = (env, id, now, user) => env.DB.prepare('UPDATE ws_deals SET updated_at = ?1, updated_by = ?2 WHERE id = ?3').bind(now, user.email, id);
/** The open transaction, or a Response saying why not. */
async function openDeal(env, id) {
  const d = await dealById(env, id);
  if (!d) return bad('not_found', 404);
  return d.closed_at ? bad('closed', 409) : d;
}

/** A new step at the end of the transaction's list. */
async function addItem(env, id, b, user) {
  const d = await openDeal(env, id);
  if (d instanceof Response) return d;
  const v = readItem(b, false);
  if (v.error) return bad(v.error);
  const c = await env.DB.prepare('SELECT COUNT(*) n, COALESCE(MAX(pos), -1) last FROM ws_deal_items WHERE deal_id = ?1').bind(id).first();
  if (c.n >= LIMITS.items) return bad('too_many', 409);
  const now = nowIso();
  const [res] = await env.DB.batch([
    env.DB.prepare('INSERT INTO ws_deal_items (deal_id, pos, label, owner, tags, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(id, c.last + 1, v.label, v.owner || '', v.tags || '', now, user.email),
    touch(env, id, now, user),
    auditStmt(env, user.email, 'deal-item-add', 'deal:' + id, v.label),
  ]);
  return json({ ok: true, id: res.meta.last_row_id }, 201);
}

/** Rename a step, name who is responsible, tag it, or move it one place ({ move: 'up' | 'down' }). */
async function patchItem(env, id, itemId, b, user) {
  const d = await openDeal(env, id);
  if (d instanceof Response) return d;
  const it = await itemOf(env, id, itemId);
  if (!it) return bad('not_found', 404);
  const v = readItem(b, true);
  if (v.error) return bad(v.error);
  const now = nowIso(), stmts = [];
  const label = v.label ?? it.label, owner = v.owner ?? it.owner, tags = v.tags ?? it.tags;
  const changed = ['label', 'owner', 'tags'].filter((k, i) => [label !== it.label, owner !== it.owner, tags !== it.tags][i]);
  if (changed.length) stmts.push(env.DB.prepare('UPDATE ws_deal_items SET label = ?1, owner = ?2, tags = ?3 WHERE id = ?4').bind(label, owner, tags, itemId));
  if (b.move !== undefined) {
    if (b.move !== 'up' && b.move !== 'down') return bad('move');
    const all = (await env.DB.prepare('SELECT id FROM ws_deal_items WHERE deal_id = ?1 ORDER BY pos, id').bind(id).all()).results.map((x) => x.id);
    const i = all.indexOf(itemId), j = b.move === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < all.length) {
      [all[i], all[j]] = [all[j], all[i]];
      all.forEach((x, n) => stmts.push(env.DB.prepare('UPDATE ws_deal_items SET pos = ?1 WHERE id = ?2').bind(n, x)));
      changed.push('move-' + b.move);
    }
  }
  if (!changed.length) return json({ ok: true });
  await env.DB.batch([...stmts, touch(env, id, now, user), auditStmt(env, user.email, 'deal-item-edit', 'deal:' + id, [it.label, changed.join(',')].join(' | '))]);
  return json({ ok: true });
}

/** Remove a step from the list. A recorded step is kept: its record is cleared first, on purpose. */
async function removeItem(env, id, itemId, user) {
  const d = await openDeal(env, id);
  if (d instanceof Response) return d;
  const it = await itemOf(env, id, itemId);
  if (!it) return bad('not_found', 404);
  if (it.recorded_at) return bad('recorded', 409);
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ws_deal_items WHERE id = ?1').bind(itemId),
    touch(env, id, now, user),
    auditStmt(env, user.email, 'deal-item-remove', 'deal:' + id, it.label),
  ]);
  return json({ ok: true });
}

async function recordStep(env, id, itemId, b, user) {
  const d = await openDeal(env, id);
  if (d instanceof Response) return d;
  const it = await itemOf(env, id, itemId);
  if (!it) return bad('not_found', 404);
  const v = readStep(b);
  if (v.error) return bad(v.error);
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('UPDATE ws_deal_items SET on_date = ?1, by_name = ?2, note = ?3, recorded_at = ?4, recorded_by = ?5 WHERE id = ?6').bind(v.on_date, v.by_name, v.note, now, user.email, itemId),
    touch(env, id, now, user),
    auditStmt(env, user.email, 'deal-step', 'deal:' + id, [it.label, v.on_date || 'no-date', v.by_name].join(' | ')),
  ]);
  return json({ ok: true });
}

async function clearStep(env, id, itemId, user) {
  const d = await openDeal(env, id);
  if (d instanceof Response) return d;
  const it = await itemOf(env, id, itemId);
  if (!it || !it.recorded_at) return bad('not_found', 404);
  await env.DB.batch([
    env.DB.prepare('UPDATE ws_deal_items SET on_date = NULL, by_name = NULL, note = NULL, recorded_at = NULL, recorded_by = NULL WHERE id = ?1').bind(itemId),
    auditStmt(env, user.email, 'deal-step-clear', 'deal:' + id, it.label),
  ]);
  return json({ ok: true });
}

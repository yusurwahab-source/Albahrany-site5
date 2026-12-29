// /api/workspace/suppliers* — the company's supplier register («الموردون»): a profile for each
// supplier and a log of what was exchanged with it. Everyone in the workspace reads and writes;
// only the administrator deletes a supplier or a log entry. Every change goes to the audit log.
import { json, nowIso } from '../lib/util.js';
import { bad, body, auditStmt, folderById } from './workspace.js';
import { MARKS, KINDS, STATES, readSupplier, readEntry, stateOf } from '../lib/suppliers.js';

export const suppliersMeta = () => ({ marks: MARKS, kinds: KINDS, states: STATES });

export async function handleSuppliers(request, env, user, path) {
  const m = request.method;
  let r;
  if (path === 'suppliers') {
    if (m === 'GET') return list(env);
    if (m === 'POST') return create(env, await body(request), user);
  }
  if ((r = path.match(/^suppliers\/(\d+)$/))) {
    if (m === 'GET') return one(env, +r[1]);
    if (m === 'PATCH') return patch(env, +r[1], await body(request), user);
    if (m === 'DELETE') return user.admin ? remove(env, +r[1], user) : bad('admin_only', 403);
  }
  if ((r = path.match(/^suppliers\/(\d+)\/log$/)) && m === 'POST') return addEntry(env, +r[1], await body(request), user);
  if ((r = path.match(/^suppliers\/(\d+)\/log\/(\d+)$/)) && m === 'DELETE') return user.admin ? removeEntry(env, +r[1], +r[2], user) : bad('admin_only', 403);
  return null;
}

const LOG = `SELECT l.id, l.supplier_id, l.project_id, l.kind, l.subject, l.on_date, l.note, l.created_at, l.created_by, f.name AS project_name
  FROM ws_supplier_log l LEFT JOIN ws_folders f ON f.id = l.project_id`;
const byId = (env, id) => env.DB.prepare('SELECT * FROM ws_suppliers WHERE id = ?1').bind(id).first();

async function list(env) {
  const [s, l] = await Promise.all([
    env.DB.prepare('SELECT * FROM ws_suppliers ORDER BY name COLLATE NOCASE, id').all(),
    env.DB.prepare('SELECT id, supplier_id, project_id, kind, subject, on_date FROM ws_supplier_log').all(),
  ]);
  const log = new Map();
  for (const e of l.results) (log.get(e.supplier_id) || log.set(e.supplier_id, []).get(e.supplier_id)).push(e);
  return json({ ok: true, suppliers: s.results.map((x) => {
    const mine = log.get(x.id) || [];
    return { ...x, ...stateOf(mine), projects: [...new Set(mine.map((e) => e.project_id).filter(Boolean))] };
  }) });
}

async function one(env, id) {
  const s = await byId(env, id);
  if (!s) return bad('not_found', 404);
  const { results } = await env.DB.prepare(LOG + ' WHERE l.supplier_id = ?1 ORDER BY l.on_date DESC, l.id DESC').bind(id).all();
  return json({ ok: true, supplier: { ...s, ...stateOf(results) }, log: results });
}

async function create(env, b, user) {
  const v = readSupplier(b, false);
  if (v.error) return bad(v.error);
  if (await env.DB.prepare('SELECT 1 FROM ws_suppliers WHERE name = ?1 COLLATE NOCASE').bind(v.name).first()) return bad('exists', 409);
  const now = nowIso(), keys = Object.keys(v);
  const res = await env.DB.prepare(`INSERT INTO ws_suppliers (${keys.join(', ')}, created_at, created_by, updated_at, updated_by)
    VALUES (${keys.map(() => '?').join(', ')}, ?, ?, ?, ?)`).bind(...keys.map((k) => v[k]), now, user.email, now, user.email).run();
  const id = res.meta.last_row_id;
  await auditStmt(env, user.email, 'supplier_create', 'supplier:' + id).run();
  return json({ ok: true, id }, 201);
}

async function patch(env, id, b, user) {
  if (!(await byId(env, id))) return bad('not_found', 404);
  const v = readSupplier(b, true);
  if (v.error) return bad(v.error);
  const keys = Object.keys(v);
  if (!keys.length) return bad('invalid');
  if (v.name && await env.DB.prepare('SELECT 1 FROM ws_suppliers WHERE name = ?1 COLLATE NOCASE AND id <> ?2').bind(v.name, id).first()) return bad('exists', 409);
  await env.DB.batch([
    env.DB.prepare(`UPDATE ws_suppliers SET ${keys.map((k) => k + ' = ?').join(', ')}, updated_at = ?, updated_by = ? WHERE id = ?`).bind(...keys.map((k) => v[k]), nowIso(), user.email, id),
    auditStmt(env, user.email, 'supplier_update', 'supplier:' + id, keys.join(',')),
  ]);
  return json({ ok: true });
}

async function remove(env, id, user) {
  if (!(await byId(env, id))) return bad('not_found', 404);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ws_supplier_log WHERE supplier_id = ?1').bind(id),
    env.DB.prepare('DELETE FROM ws_suppliers WHERE id = ?1').bind(id),
    auditStmt(env, user.email, 'supplier_delete', 'supplier:' + id),
  ]);
  return json({ ok: true });
}

async function addEntry(env, id, b, user) {
  if (!(await byId(env, id))) return bad('not_found', 404);
  const v = readEntry(b);
  if (v.error) return bad(v.error);
  if (v.project_id) {
    const f = await folderById(env, v.project_id);
    if (!f || f.parent_id !== null) return bad('project');
  }
  const res = await env.DB.prepare(`INSERT INTO ws_supplier_log (supplier_id, project_id, kind, subject, on_date, note, created_at, created_by)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`).bind(id, v.project_id, v.kind, v.subject, v.on_date, v.note, nowIso(), user.email).run();
  await auditStmt(env, user.email, 'supplier_log', 'supplier:' + id, v.kind).run();
  return json({ ok: true, id: res.meta.last_row_id }, 201);
}

async function removeEntry(env, id, entryId, user) {
  const res = await env.DB.prepare('DELETE FROM ws_supplier_log WHERE id = ?1 AND supplier_id = ?2').bind(entryId, id).run();
  if (!res.meta.changes) return bad('not_found', 404);
  await auditStmt(env, user.email, 'supplier_log_delete', 'supplier:' + id, String(entryId)).run();
  return json({ ok: true });
}

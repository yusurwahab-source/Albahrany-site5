// Digital employees. The orchestrator may only use a role that is not disabled, and each use is an
// event, so the workspace and the 3D office show what really happened, not a staged animation.
import { nowIso, HttpError } from './util.js';
import { logEvent, userActor } from './events.js';
import { requirePermission } from './permissions.js';

const parse = (r) => r && { ...r, definition: JSON.parse(r.definition) };

export async function listRoles(db, user) {
  await requirePermission(db, user, 'roles.read');
  const res = await db.prepare('SELECT * FROM roles_registry ORDER BY department, name').all();
  return (res.results || []).map(parse);
}

/** Owner switches a role on or off ("do not run marketing for now"). */
export async function setRoleEnabled(db, user, name, enabled) {
  await requirePermission(db, user, 'roles.write');
  const role = await db.prepare('SELECT * FROM roles_registry WHERE name = ?').bind(name).first();
  if (!role) throw new HttpError(404, 'not_found', 'unknown role');
  // a disabled role returns to the state it had before: active if it had ever worked, else planned
  const worked = await db.prepare("SELECT 1 x FROM events WHERE type = 'role.started' AND subject_id = ? LIMIT 1").bind(name).first();
  await db.prepare('UPDATE roles_registry SET status = ?, disabled_by = ?, updated_at = ? WHERE name = ?')
    .bind(enabled ? (worked ? 'active' : 'planned') : 'disabled', enabled ? null : user.id, nowIso(), name).run();
  await logEvent(db, { actor: userActor(user), type: enabled ? 'role.enabled' : 'role.disabled', subjectKind: 'role', subjectId: name });
}

/** Called by the orchestrator before a role works. Throws when the role is disabled or unknown. */
export async function startRole(db, name, { taskRef = null, summary = '' } = {}) {
  const role = await db.prepare('SELECT * FROM roles_registry WHERE name = ?').bind(name).first();
  if (!role) throw new HttpError(404, 'not_found', 'unknown role');
  if (role.status === 'disabled') {
    await logEvent(db, { actor: { kind: 'role', id: name }, type: 'role.refused', subjectKind: 'role', subjectId: name, data: { reason: 'disabled', taskRef } });
    throw new HttpError(409, 'role_disabled', 'this role is switched off');
  }
  if (role.status !== 'active') await db.prepare("UPDATE roles_registry SET status = 'active', updated_at = ? WHERE name = ?").bind(nowIso(), name).run();
  await logEvent(db, { actor: { kind: 'role', id: name }, type: 'role.started', subjectKind: 'role', subjectId: name, data: { taskRef, summary } });
  return parse(role);
}
export async function finishRole(db, name, { taskRef = null, outcome = 'done', summary = '' } = {}) {
  await logEvent(db, { actor: { kind: 'role', id: name }, type: 'role.finished', subjectKind: 'role', subjectId: name, data: { taskRef, outcome, summary } });
}

/** Live state for the workspace and the 3D office: each role with its last real activity. */
export async function rolesActivity(db, user) {
  const roles = await listRoles(db, user);
  const res = await db.prepare(`SELECT subject_id, type, at, data FROM events e WHERE subject_kind = 'role' AND type IN ('role.started','role.finished','role.refused')
      AND at = (SELECT MAX(at) FROM events WHERE subject_kind = 'role' AND subject_id = e.subject_id AND type IN ('role.started','role.finished','role.refused'))`).all();
  const last = Object.fromEntries((res.results || []).map((e) => [e.subject_id, e]));
  return roles.map((r) => ({ name: r.name, department: r.department, title_ar: r.definition.title_ar, status: r.status,
    working: last[r.name]?.type === 'role.started', lastEvent: last[r.name] ? { type: last[r.name].type, at: last[r.name].at, ...JSON.parse(last[r.name].data) } : null }));
}

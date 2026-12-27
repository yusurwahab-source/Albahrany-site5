// One permission check used by every read and write. Roles and their scopes live in the
// permissions table, so the matrix changes with data, not code.
import { HttpError } from './util.js';
import { logEvent, userActor } from './events.js';

/** Returns the scope ('shared' | 'restricted' | 'all') the user holds for an action, or null. */
export async function scopeFor(db, user, action) {
  if (!user || !user.active) return null;
  const row = await db.prepare('SELECT scope FROM permissions WHERE role = ? AND action = ?').bind(user.role, action).first();
  return row ? row.scope : null;
}

/** Throws 403 (and records the refusal) when the user may not do the action. Returns the scope. */
export async function requirePermission(db, user, action) {
  const scope = await scopeFor(db, user, action);
  if (!scope) {
    await logEvent(db, { actor: user ? userActor(user) : null, type: 'access.denied', data: { action } });
    throw new HttpError(403, 'forbidden', 'not allowed: ' + action);
  }
  return scope;
}

/** SQL condition + bindings limiting rows to what the scope may see. Private rows belong to one person only. */
export function visibilityWhere(scope, user, alias = '') {
  const p = alias ? alias + '.' : '';
  const levels = scope === 'all' ? ['shared', 'restricted'] : scope === 'restricted' ? ['shared', 'restricted'] : ['shared'];
  return {
    sql: `(${p}visibility IN (${levels.map(() => '?').join(',')}) OR (${p}visibility = 'private' AND ${p}owner_id = ?))`,
    args: [...levels, user.id],
  };
}

/** May this user store or read an item at this visibility level? */
export function canUseVisibility(scope, visibility) {
  if (visibility === 'private' || visibility === 'shared') return true;
  return scope === 'all' || scope === 'restricted';
}

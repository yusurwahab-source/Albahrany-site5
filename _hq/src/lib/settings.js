// Settings with three scopes (task, project, system); the most specific wins.
// Security, permissions and mandatory reviews are not settings and cannot be switched off here.
import { nowIso, HttpError } from './util.js';
import { logEvent, userActor } from './events.js';
import { requirePermission } from './permissions.js';

const KEY = /^(quality|model|budget|limit|feature|work)\.[a-z_]+$/;

export async function getSetting(db, key, { projectId = null, taskId = null } = {}, fallback = null) {
  const scopes = [];
  if (taskId) scopes.push(['task', taskId]);
  if (projectId) scopes.push(['project', projectId]);
  scopes.push(['system', '']);
  for (const [kind, id] of scopes) {
    const row = await db.prepare('SELECT value FROM settings WHERE key = ? AND scope_kind = ? AND scope_id = ?').bind(key, kind, id).first();
    if (row) return JSON.parse(row.value);
  }
  return fallback;
}

export async function setSetting(db, user, key, value, { projectId = null, taskId = null } = {}) {
  await requirePermission(db, user, 'settings.write');
  if (!KEY.test(key)) throw new HttpError(400, 'bad_request', 'this is not a changeable setting: ' + key);
  if (key.startsWith('budget.') && !(typeof value === 'number' && value >= 0 && value < 100000)) throw new HttpError(400, 'bad_request', 'budget must be a number of US dollars');
  const [kind, id] = taskId ? ['task', taskId] : projectId ? ['project', projectId] : ['system', ''];
  await db.prepare(`INSERT INTO settings (key, scope_kind, scope_id, value, updated_by, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (key, scope_kind, scope_id) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .bind(key, kind, id, JSON.stringify(value), user.id, nowIso()).run();
  await logEvent(db, { actor: userActor(user), type: 'setting.changed', subjectKind: 'setting', subjectId: key, data: { value, scope: kind, scopeId: id } });
}

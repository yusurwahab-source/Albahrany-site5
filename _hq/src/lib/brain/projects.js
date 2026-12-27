// Projects as the model sees them: what is stored for each, within what the person may see (proposal in docs/streams/brain.md).
import { scopeFor, requirePermission, visibilityWhere } from '../permissions.js';

const day = (iso) => String(iso || '').slice(0, 10);

/** Every project, last active first. files and open_tasks are missing when the person has no right to them. hidden: something counted is not shared. */
export async function projectList(db, user, { projectId = null, sharedOnly = false } = {}) {
  await requirePermission(db, user, 'memory.read');
  const rows = (await db.prepare(`SELECT id, name, status, created_at, (SELECT MAX(at) FROM events WHERE type = 'project.state' AND subject_kind = 'entity' AND subject_id = entities.id) AS since FROM entities WHERE kind = 'project'${projectId ? ' AND id = ?' : ''}`).bind(...(projectId ? [projectId] : [])).all()).results || [];
  const byId = new Map(rows.map((p) => [p.id, { id: p.id, name: p.name, ...(p.status && p.status !== 'registered' ? { state: p.status, state_since: day(p.since) } : {}), registered: day(p.created_at), last: p.created_at }]));
  let hidden = false;
  const grouped = async (action, alias, owner, sql, start, add) => {
    const scope = await scopeFor(db, user, action);
    if (!scope) return;
    for (const p of byId.values()) start(p);
    const v = visibilityWhere(scope, user, alias);
    const where = v.sql.replace('owner_id', owner) + (sharedOnly ? ` AND ${alias}.visibility = 'shared'` : '');
    for (const r of (await db.prepare(sql(where)).bind(...v.args).all()).results || []) {
      const p = byId.get(r.project_id);
      if (!p) continue;
      add(p, r);
      if (r.last > p.last) p.last = r.last;
      if (r.hidden) hidden = true;
    }
  };
  await grouped('document.read', 'd', 'owner_id', (w) => `SELECT d.project_id, d.kind, COUNT(DISTINCT d.id) AS n, MAX(v.created_at) AS last, MAX(d.visibility != 'shared') AS hidden
      FROM documents d JOIN document_versions v ON v.document_id = d.id WHERE d.project_id IS NOT NULL AND ${w} GROUP BY d.project_id, d.kind`, (p) => { p.files = {}; }, (p, r) => { p.files[r.kind] = r.n; });
  await grouped('task.read', 't', 'requester_id', (w) => `SELECT t.project_id, SUM(t.status NOT IN ('done','cancelled')) AS n, SUM(t.status NOT IN ('done','cancelled') AND t.due_at IS NOT NULL AND t.due_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS late, MAX(COALESCE(t.last_update_at, t.created_at)) AS last, MAX(t.visibility != 'shared') AS hidden
      FROM tasks t WHERE t.project_id IS NOT NULL AND ${w} GROUP BY t.project_id`, (p) => { p.open_tasks = 0; p.overdue_tasks = 0; }, (p, r) => { p.open_tasks = r.n; p.overdue_tasks = r.late || 0; });
  const projects = [...byId.values()].sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0)).map(({ last, ...p }) => ({ ...p, last_activity: day(last) }));
  return { projects, hidden };
}

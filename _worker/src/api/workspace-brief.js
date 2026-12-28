// /api/workspace/projects/<id>/brief — the project's summary («ملخص المشروع»). Everyone in the
// workspace reads it; only the administrator replaces or removes it through the site. It is never
// produced by the site: see src/lib/brief.js.
import { json, nowIso } from '../lib/util.js';
import { bad, body, audit, folderById } from './workspace.js';
import { STAGES, readBrief } from '../lib/brief.js';

export const briefMeta = () => STAGES;

export async function handleBrief(request, env, user, path) {
  const r = path.match(/^projects\/(\d+)\/brief$/);
  if (!r) return null;
  const id = +r[1], m = request.method;
  const f = await folderById(env, id);
  if (!f || f.parent_id !== null) return bad('not_found', 404);
  if (m === 'GET') {
    const b = await env.DB.prepare('SELECT stage, body, updated_at, updated_by FROM ws_project_briefs WHERE project_id = ?1').bind(id).first();
    return json({ ok: true, brief: b || null });
  }
  if (m !== 'PUT' && m !== 'DELETE') return null;
  if (!user.admin) return bad('admin_only', 403);
  if (m === 'DELETE') {
    await env.DB.prepare('DELETE FROM ws_project_briefs WHERE project_id = ?1').bind(id).run();
    await audit(env, user.email, 'brief_delete', 'project:' + id);
    return json({ ok: true });
  }
  const v = readBrief(await body(request));
  if (v.error) return bad(v.error);
  await env.DB.prepare(`INSERT INTO ws_project_briefs (project_id, stage, body, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5)
    ON CONFLICT(project_id) DO UPDATE SET stage = ?2, body = ?3, updated_at = ?4, updated_by = ?5`).bind(id, v.stage, v.body, nowIso(), user.email).run();
  await audit(env, user.email, 'brief_set', 'project:' + id);
  return json({ ok: true });
}

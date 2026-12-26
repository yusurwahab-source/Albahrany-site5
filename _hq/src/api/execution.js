// HTTP routes of the heavy lane. Thin: every rule is in lib/exec/. Wired by the planning thread as
// streamRoutes.push(...routes()).
import { json } from '../lib/util.js';
import { startJob, jobStatus, listJobs, cancelJob, getArtifact } from '../lib/exec/index.js';

export const routes = (registry) => {
  const opts = registry ? { registry } : {};
  return [
    { method: 'POST', pattern: /^\/api\/jobs$/, async handler(request, env, user) {
      const b = await request.json().catch(() => null) || {};
      // over HTTP a file is always a stored document version, so its permissions are checked
      const files = Array.isArray(b.files) ? b.files.map((f) => ({ versionId: f && f.versionId })) : [];
      const { goal, budgetUsd, maxMinutes, network, tier, skills, projectId, taskRef, visibility } = b;
      return json(await startJob(env, user, { goal, budgetUsd, maxMinutes, network, tier, skills, projectId, taskRef, visibility, files }, opts), 201);
    } },
    { method: 'GET', pattern: /^\/api\/jobs$/, async handler(request, env, user) {
      return json({ results: await listJobs(env, user, { activeOnly: new URL(request.url).searchParams.get('active') === '1' }) });
    } },
    { method: 'GET', pattern: /^\/api\/jobs\/files\/(\w+)$/, async handler(request, env, user, m) {
      const f = await getArtifact(env, user, m[1]);
      // made in a sandbox from outside material: download only, never rendered on our origin
      return new Response(f.bytes, { headers: {
        'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(f.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()),
      } });
    } },
    { method: 'GET', pattern: /^\/api\/jobs\/(\w+)$/, handler: async (request, env, user, m) => json(await jobStatus(env, user, m[1], opts)) },
    { method: 'POST', pattern: /^\/api\/jobs\/(\w+)\/cancel$/, handler: async (request, env, user, m) => json(await cancelJob(env, user, m[1], opts)) },
  ];
};

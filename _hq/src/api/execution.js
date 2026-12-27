// HTTP routes of the heavy lane. Thin: every rule is in lib/exec/. Wired by the planning thread as
// streamRoutes.push(...routes()).
import { json, HttpError } from '../lib/util.js';
import { startJob, jobStatus, listJobs, cancelJob, getArtifact, estimateJob, reviewJob } from '../lib/exec/index.js';
import { listResearch, getResearch } from '../lib/research/index.js';
import { skillsLibrary } from '../lib/skills/about.js';
import { saveIdentity, approveIdentity, listIdentities } from '../lib/skills/identities.js';

function fromBase64(text) {
  try { return Uint8Array.from(atob(text), (c) => c.charCodeAt(0)); }
  catch { throw new HttpError(400, 'bad_request', 'a picture is not valid base64'); }
}

export const routes = (registry) => {
  const opts = registry ? { registry } : {};
  return [
    { method: 'POST', pattern: /^\/api\/jobs$/, async handler(request, env, user) {
      const b = await request.json().catch(() => null) || {};
      // over HTTP a file is always a stored document version, so its permissions are checked
      const files = Array.isArray(b.files) ? b.files.map((f) => ({ versionId: f && f.versionId })) : [];
      const { goal, budgetUsd, maxMinutes, network, tier, skills, identity, role, projectId, taskRef, visibility } = b;
      return json(await startJob(env, user, { goal, budgetUsd, maxMinutes, network, tier, skills, identity, role, projectId, taskRef, visibility, files }, opts), 201);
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
    // { budgetUsd, maxMinutes }: a second look by the quality role
    { method: 'POST', pattern: /^\/api\/jobs\/(\w+)\/review$/, async handler(request, env, user, m) {
      const { budgetUsd, maxMinutes } = await request.json().catch(() => null) || {};
      return json(await reviewJob(env, user, m[1], { budgetUsd, maxMinutes }, opts), 201);
    } },
    // ?skills=research,docx[&review=1] -> { runs, lowUsd, highUsd }
    { method: 'GET', pattern: /^\/api\/jobs\/estimate$/, async handler(request, env, user) {
      const q = new URL(request.url).searchParams;
      return json(await estimateJob(env, user, { skills: (q.get('skills') || '').split(',').filter(Boolean), review: q.get('review') === '1' }));
    } },
    { method: 'GET', pattern: /^\/api\/jobs\/(\w+)$/, handler: async (request, env, user, m) => json(await jobStatus(env, user, m[1], opts)) },
    { method: 'POST', pattern: /^\/api\/jobs\/(\w+)\/cancel$/, handler: async (request, env, user, m) => json(await cancelJob(env, user, m[1], opts)) },
    { method: 'GET', pattern: /^\/api\/research$/, handler: async (request, env, user) => json({ results: await listResearch(env, user) }) },
    { method: 'GET', pattern: /^\/api\/research\/(\w+)$/, handler: async (request, env, user, m) => json(await getResearch(env, user, m[1])) },
    { method: 'GET', pattern: /^\/api\/skills$/, handler: async (request, env, user) => json({ results: await skillsLibrary(env, user) }) },
    // the company's letterheads: { identity: {...}, pictures: [{ name, base64 }] }
    { method: 'GET', pattern: /^\/api\/identities$/, handler: async (request, env, user) => json({ results: await listIdentities(env, user) }) },
    { method: 'POST', pattern: /^\/api\/identities$/, async handler(request, env, user) {
      const b = await request.json().catch(() => null) || {};
      const pictures = Array.isArray(b.pictures) ? b.pictures.map((p) => ({ name: p && p.name, bytes: fromBase64(p && p.base64) })) : [];
      return json(await saveIdentity(env, user, b.identity, pictures), 201);
    } },
    { method: 'POST', pattern: /^\/api\/identities\/(\w+)\/approve$/, handler: async (request, env, user, m) => json(await approveIdentity(env, user, m[1])) },
  ];
};

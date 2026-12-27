// ALBAHRANY AI HQ Worker. Thin HTTP layer: identify the caller, check permission in the library,
// do the work, log it. No business rule lives in this file.
import { json, HttpError } from './lib/util.js';
import { userFromRequest } from './lib/identity.js';
import { logEvent } from './lib/events.js';
import { saveMemory, searchMemory, approveMemory, correctMemory } from './lib/memory.js';
// Workstream routers. Each exports `routes`: [{ method, pattern: RegExp, handler(request, env, user, match) }].
// They are matched before the body is read, so a stream can take uploads or raw webhooks.
// `public: true` marks a route that authenticates itself (for example the Telegram webhook secret).
export const streamRoutes = [];
import { makeRoutes as channelRoutes } from './api/telegram.js';
import { runChannels } from './lib/channels/run.js';
import { routes as executionRoutes } from './api/execution.js';
import { advanceJobs } from './lib/exec/index.js';
import { routes as documentRoutes } from './api/documents.js';
import { getFile } from './lib/documents/index.js';
import { routes as chatRoutes } from './api/chat.js';
import { handleMessage } from './lib/brain/index.js';
import { runCoordination } from './lib/brain/coordination.js';
import { runBackup } from './lib/brain/backup.js';
import { checkResearch } from './lib/research/index.js';
import { routes as workspaceRoutes } from './api/workspace-ui.js';
// Website requests come in through a service binding to this entrypoint, never through the public address (T-034).
export { websiteIntake } from './api/website.js';
// What the channels need from the other streams: the brain answers, the documents hand out files.
export const channels = { getFile, handleMessage };
streamRoutes.push(...channelRoutes(channels), ...executionRoutes(), ...documentRoutes(), ...chatRoutes, ...workspaceRoutes);

import { createTask, listTasks, addTaskUpdate, runFollowUps, dueReminders } from './lib/tasks.js';

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname;
  if (p === '/health') return json({ ok: true, env: env.ENVIRONMENT });

  const hit = (r) => r.method === request.method && p.match(r.pattern);
  for (const r of streamRoutes) { const mt = r.public && hit(r); if (mt) return r.handler(request, env, null, mt, ctx); }

  const user = await userFromRequest(request, env);
  if (!user) {
    if (!p.startsWith('/api/')) return json({ error: 'not_found' }, 404);
    await logEvent(env.HQ_DB, { type: 'access.denied', data: { path: p, reason: 'unknown_caller' } });
    return json({ error: 'unauthorized' }, 401);
  }
  for (const r of streamRoutes) { const mt = !r.public && hit(r); if (mt) return r.handler(request, env, user, mt, ctx); }
  const db = env.HQ_DB;
  const body = request.method === 'GET' ? {} : await request.json().catch(() => ({}));
  const m = request.method;

  if (p === '/api/me' && m === 'GET') return json({ id: user.id, name: user.name, role: user.role });
  if (p === '/api/memory' && m === 'POST') return json(await saveMemory(db, user, body), 201);
  if (p === '/api/memory/search' && m === 'GET') return json({ results: await searchMemory(db, user, url.searchParams.get('q'), { includeHistory: url.searchParams.get('history') === '1' }) });
  let mm = p.match(/^\/api\/memory\/([\w]+)\/(approve|correct)$/);
  if (mm && m === 'POST') return json(mm[2] === 'approve' ? await approveMemory(db, user, mm[1]) : await correctMemory(db, user, mm[1], body));
  if (p === '/api/tasks' && m === 'POST') return json(await createTask(db, user, body), 201);
  if (p === '/api/tasks' && m === 'GET') return json({ results: await listTasks(db, user, { status: url.searchParams.get('status'), assigneeId: url.searchParams.get('assignee') }) });
  mm = p.match(/^\/api\/tasks\/([\w]+)\/updates$/);
  if (mm && m === 'POST') return json(await addTaskUpdate(db, user, mm[1], body));
  return json({ error: 'not_found' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    try { return await route(request, env, ctx); }
    catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
      console.error('unhandled', e && e.stack || e);
      return json({ error: 'server_error' }, 500);
    }
  },
  // Every minute. Each part stands alone, so one failing never stops the others.
  async scheduled(controller, env) {
    const part = async (name, fn) => { try { await fn(); } catch (e) { console.error('scheduled', name, String(e?.message || e)); } };
    await part('notices', async () => {
      const notices = [...await runFollowUps(env.HQ_DB), ...(await dueReminders(env.HQ_DB)).map((r) => ({ userId: r.user_id, kind: 'reminder', text: r.text }))];
      for (const n of notices) await logEvent(env.HQ_DB, { type: 'notice.pending', subjectKind: 'user', subjectId: n.userId, data: n });
    });
    await part('jobs', () => advanceJobs(env));
    await part('research', () => checkResearch(env));
    await part('coordination', () => runCoordination(env));
    await part('backup', () => runBackup(env));                // before the channels, whose replies can take minutes
    await part('channels', () => runChannels(env, channels));
  },
};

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

import { createTask, listTasks, addTaskUpdate, runFollowUps, dueReminders } from './lib/tasks.js';

async function route(request, env) {
  const url = new URL(request.url);
  const p = url.pathname;
  if (p === '/health') return json({ ok: true, env: env.ENVIRONMENT });

  const hit = (r) => r.method === request.method && p.match(r.pattern);
  for (const r of streamRoutes) { const mt = r.public && hit(r); if (mt) return r.handler(request, env, null, mt); }

  const user = await userFromRequest(request, env);
  if (!user) {
    if (!p.startsWith('/api/')) return json({ error: 'not_found' }, 404);
    await logEvent(env.HQ_DB, { type: 'access.denied', data: { path: p, reason: 'unknown_caller' } });
    return json({ error: 'unauthorized' }, 401);
  }
  for (const r of streamRoutes) { const mt = !r.public && hit(r); if (mt) return r.handler(request, env, user, mt); }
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
  async fetch(request, env) {
    try { return await route(request, env); }
    catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
      console.error('unhandled', e && e.stack || e);
      return json({ error: 'server_error' }, 500);
    }
  },
  // Follow-ups and reminders. Delivery channels (workspace, Telegram) attach here in later tasks;
  // until then the notices are recorded as events so nothing is lost.
  async scheduled(controller, env) {
    const notices = [...await runFollowUps(env.HQ_DB), ...(await dueReminders(env.HQ_DB)).map((r) => ({ userId: r.user_id, kind: 'reminder', text: r.text }))];
    for (const n of notices) await logEvent(env.HQ_DB, { type: 'notice.pending', subjectKind: 'user', subjectId: n.userId, data: n });
  },
};

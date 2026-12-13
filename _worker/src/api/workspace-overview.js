// /api/workspace/overview — read-only data for the V2 Home, Tasks and Conversations screens, in one
// call: projects with their checklist counts, every open checklist item, and per project chat the
// latest live message and how many live messages from other people the reader has not read yet.
// Read markers (ws_chat_reads, migration 0007) are written by workspace-chat.js (chat/read).
import { json, nowIso } from '../lib/util.js';
import { dueStmt, todayStmt, weekStmt } from './workspace-agenda.js';
import { isApprover } from './workspace-memory.js';

const TASKS_MAX = 200;
// Someone with no read marker for a chat yet (everyone, on the day this shipped) counts only the
// last week's messages as unread, not every saved (★) message ever posted.
const FIRST_UNREAD_DAYS = 7;

function now(request, env) {
  const t = env.ENVIRONMENT === 'test' && request.headers.get('X-Test-Now');
  return t && !isNaN(Date.parse(t)) ? new Date(t).toISOString() : nowIso();
}

export async function handleOverview(request, env, user, path) {
  if (path === 'overview' && request.method === 'GET') return overview(env, user, now(request, env));
  return null;
}

async function overview(env, user, t) {
  const alive = '(c.expires_at IS NULL OR c.expires_at > ?1)';
  const [projects, tasks, unread, last, due, today, mem, week] = await env.DB.batch([
    env.DB.prepare(`SELECT f.id, f.name,
        (SELECT COUNT(*) FROM ws_checklist k WHERE k.project_id = f.id AND k.done = 0) open,
        (SELECT COUNT(*) FROM ws_checklist k WHERE k.project_id = f.id) items
      FROM ws_folders f WHERE f.parent_id IS NULL ORDER BY f.name COLLATE NOCASE`),
    env.DB.prepare(`SELECT k.id, k.project_id, f.name project, k.text, k.created_at
      FROM ws_checklist k JOIN ws_folders f ON f.id = k.project_id
      WHERE k.done = 0 ORDER BY k.id LIMIT ${TASKS_MAX}`),
    env.DB.prepare(`SELECT c.project_id, COUNT(*) n FROM ws_chat c
      LEFT JOIN ws_chat_reads r ON r.project_id = c.project_id AND r.email = ?2
      WHERE ${alive} AND c.author != ?2
        AND (CASE WHEN r.last_read_id IS NULL THEN c.created_at > ?3 ELSE c.id > r.last_read_id END)
      GROUP BY c.project_id`).bind(t, user.email, new Date(Date.parse(t) - FIRST_UNREAD_DAYS * 86400000).toISOString()),
    env.DB.prepare(`SELECT c.project_id, c.id, c.author, c.text, c.audio_key IS NOT NULL voice, c.created_at FROM ws_chat c
      WHERE c.id IN (SELECT MAX(id) FROM ws_chat c WHERE ${alive} GROUP BY c.project_id)`).bind(t),
    dueStmt(env, t, 10),
    todayStmt(env, t, 10),
    // corporate memory: versions waiting for approval, and records the mirror could not write (V2 Phase 4)
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM mem_versions WHERE status = 'pending') pending,
      (SELECT COUNT(*) FROM mem_records WHERE storage = 'github' AND sync_state IN ('failed', 'blocked', 'drift')) attention`),
    weekStmt(env, t, 10),
  ]);
  const unreadBy = new Map(unread.results.map((r) => [r.project_id, r.n]));
  const lastBy = new Map(last.results.map((m) => [m.project_id, { id: m.id, author: m.author, text: m.text, voice: !!m.voice, created_at: m.created_at }]));
  const conversations = projects.results.map((p) => ({ project_id: p.id, project: p.name, unread: unreadBy.get(p.id) || 0, last: lastBy.get(p.id) || null }));
  // projects with a live message first, newest message first; the others keep the name order
  conversations.sort((a, b) => (b.last ? b.last.id : 0) - (a.last ? a.last.id : 0));
  const unreadTotal = conversations.reduce((s, c) => s + c.unread, 0);
  return json({ ok: true, projects: projects.results, tasks: tasks.results, conversations, unread_total: unreadTotal,
    agenda: { reminders: due.results, today: today.results, week: week.results },
    memory: { approver: isApprover(env, user.email), pending: mem.results[0].pending, attention: isApprover(env, user.email) ? mem.results[0].attention : 0 } });
}

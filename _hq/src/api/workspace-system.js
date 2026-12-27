// The page behind «الكلفة والمهارات وحالة النظام»: what the month's money went to, and whether each part
// of the brain can work now. Read only, no model call. The skills on that page come from GET /api/skills.
import { json, nowIso } from '../lib/util.js';
import { requirePermission, scopeFor, visibilityWhere } from '../lib/permissions.js';
import { getSetting } from '../lib/settings.js';
import { spend } from '../lib/resources.js';
import { listJobs } from '../lib/exec/index.js';
import { jobTitle } from '../lib/util.js';
import { backupState } from '../lib/brain/backup.js';
import { listSkills } from '../lib/skills/index.js';
import { runtimes } from '../lib/exec/runtimes.js';

const rows = async (stmt) => (await stmt.all()).results || [];

/** What this month's cost went to. Sums only: a request may come from somebody's private conversation. */
async function monthCosts(env, user) {
  const db = env.HQ_DB;
  if (!(await scopeFor(db, user, 'costs.read'))) return null;
  const month = nowIso().slice(0, 7), s = await spend(db);
  const by = (key, from = '') => rows(db.prepare(`SELECT ${key} AS key, SUM(c.usd) AS usd, COUNT(*) AS uses FROM costs c ${from} WHERE substr(c.at, 1, 7) = ? GROUP BY 1 HAVING SUM(c.usd) > 0 ORDER BY 2 DESC`).bind(month));
  const jobs = (await scopeFor(db, user, 'job.read')) ? (await listJobs(env, user)).filter((j) => j.usd > 0 && j.createdAt.slice(0, 7) === month) : [];
  return {
    spent_usd: s.spent, reserved_usd: s.reserved, budget_usd: await getSetting(db, 'budget.monthly_usd', {}, 0),
    // a model call belongs to the conversation of the message it answered
    purposes: await by("CASE WHEN c.kind != 'model' THEN c.kind WHEN v.channel LIKE 'telegram%' THEN 'telegram' WHEN v.channel IS NOT NULL THEN v.channel ELSE 'other' END",
      'LEFT JOIN messages m ON m.id = c.task_ref LEFT JOIN conversations v ON v.id = m.conversation_id'),
    models: await by("COALESCE(c.model, c.provider, '')"),
    projects: (await by('e.name', 'JOIN entities e ON e.id = c.project_id')).slice(0, 10),
    // who spent how much is for the owner and the partners, who see what she sees (D-038)
    people: ['owner', 'partner'].includes(user.role) ? await by('u.name', 'JOIN users u ON u.id = c.user_id') : null,
    jobs: jobs.sort((a, b) => b.usd - a.usd).slice(0, 5).map((j) => ({ id: j.id, goal: jobTitle(j.goal), status: j.status, usd: j.usd })),
  };
}

/** One entry per part: { key, state: 'ok' | 'off' | 'problem', why?, ... }. From settings, secrets that exist, and records. */
async function parts(env, user) {
  const db = env.HQ_DB, live = env.ENVIRONMENT === 'production', since = nowIso(Date.now() - 7 * 864e5);
  const last = async (sql, ...args) => (await db.prepare(sql).bind(...args).first())?.at || null;
  const part = (key, why, more = {}) => ({ key, state: !why ? 'ok' : why === 'budget_reached' || why === 'failures' ? 'problem' : 'off', ...(why ? { why } : {}), ...more });

  const s = await spend(db), budget = await getSetting(db, 'budget.monthly_usd', {}, 0);
  const providers = (await rows(db.prepare("SELECT DISTINCT p.name FROM providers p JOIN models m ON m.provider = p.name WHERE p.enabled = 1 AND m.enabled = 1 AND p.data_policy != 'none'"))).map((p) => p.name);
  const ready = providers.some((p) => p !== 'anthropic' || env.ANTHROPIC_API_KEY);
  const noAi = !providers.length ? 'no_provider' : !ready ? 'no_key' : !(budget > 0) ? 'no_budget' : s.month >= budget ? 'budget_reached' : null;

  const enabled = (await rows(db.prepare('SELECT name FROM exec_runtimes WHERE enabled = 1'))).map((r) => r.name).filter((n) => !(live && n === 'mock') && runtimes[n]);
  const canRun = enabled.some((n) => runtimes[n].secrets.every((k) => env[k]));
  const noJobs = !(await getSetting(db, 'feature.heavy_tasks', {}, true)) ? 'switched_off' : !enabled.length ? 'no_runtime' : !canRun ? 'no_key' : noAi;

  // a switch that is on is not a tool: the web is used only inside a long job, with a skill made for it
  const skills = noJobs ? [] : (await listSkills(env)).map((k) => k.name), web = await getSetting(db, 'feature.internet_research', {}, true) && await getSetting(db, 'feature.deep_research', {}, false);
  const noWeb = !web ? 'switched_off' : noJobs || (['research', 'study'].some((k) => skills.includes(k)) ? null : 'no_skill');
  const noFiles = noJobs || (['xlsx', 'docx', 'pptx', 'pdf'].some((k) => skills.includes(k)) ? null : 'no_skill');
  const noPictures = !(await getSetting(db, 'feature.ocr', {}, true)) ? 'switched_off' : noAi;

  const failedSends = (await db.prepare("SELECT COUNT(*) AS n FROM channel_outbox WHERE status = 'failed' AND created_at >= ?").bind(since).first()).n;
  const failedReads = (await db.prepare("SELECT COUNT(*) AS n FROM telegram_inbox WHERE status = 'failed' AND received_at >= ?").bind(since).first()).n;
  const paused = await getSetting(db, 'work.background_paused', {}, false), auto = await getSetting(db, 'feature.automations', {}, true);

  const out = [
    part('ai', noAi, { last_at: await last("SELECT MAX(at) AS at FROM costs WHERE kind = 'model'") }),
    part('jobs', noJobs, { last_at: await last("SELECT MAX(finished_at) AS at FROM exec_jobs WHERE status = 'done' AND runtime != 'mock'"),
      failed: (await db.prepare("SELECT COUNT(*) AS n FROM exec_jobs WHERE status = 'failed' AND finished_at >= ?").bind(since).first()).n }),
    part('make_files', noFiles), part('web', noWeb), part('pictures', noPictures),
    part('telegram', !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET ? 'no_key' : failedSends + failedReads ? 'failures' : null,
      { last_at: await last("SELECT MAX(sent_at) AS at FROM channel_outbox WHERE status = 'sent'"), failed: failedSends + failedReads }),
    part('background', paused ? 'paused' : !auto ? 'switched_off' : null),
    { key: 'backup', ...await backupState(db) },
  ];
  const files = await scopeFor(db, user, 'document.read');
  if (files) {
    const v = visibilityWhere(files, user, 'd');
    const n = await db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(v.text_status = 'extracted'), 0) AS readable, COALESCE(SUM(v.text_status = 'needs_ocr'), 0) AS scans
        FROM documents d JOIN document_versions v ON v.id = d.current_version_id WHERE ${v.sql}`).bind(...v.args).first();
    out.push(part('files', !n.total ? 'empty' : !n.readable ? 'unread' : null, n));
  }
  return out;
}

async function system(request, env, user) {
  await requirePermission(env.HQ_DB, user, 'settings.read');
  return json({ live: env.ENVIRONMENT === 'production', costs: await monthCosts(env, user), parts: await parts(env, user) });
}

export const routes = [{ method: 'GET', pattern: /^\/api\/workspace\/system$/, handler: system }];

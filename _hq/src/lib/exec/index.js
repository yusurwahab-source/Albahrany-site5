// The heavy lane (T-019, D-028): long or tool-heavy work in an isolated sandbox. This file is the
// only way in. It decides what may be sent, enforces budget, time and network whichever runtime
// does the work, books the cost, and brings files back to our own storage.
import { newId, nowIso, HttpError } from '../util.js';
import { logEvent, userActor } from '../events.js';
import { requirePermission, visibilityWhere, canUseVisibility } from '../permissions.js';
import { getSetting } from '../settings.js';
import { checkBudget } from '../resources.js';
import { loadSkills, logSkillUse } from '../skills/index.js';
import { identityFiles } from '../skills/identities.js';
import { runtimes as builtIn } from './runtimes.js';
import { firstRun } from './first-run.js';
import { roleIsOff, nextAttempt, handover, storedFiles, afterwards } from './resume.js';
import { normalizeNetwork, safeName, mostPrivate, sha256, MAX_FILES, MAX_FILE_BYTES, VISIBILITY_ORDER } from './limits.js';

const ACTIVE = "('queued','running','stopping')";
const FINAL = ['done', 'failed', 'stopped', 'refused'];
const TIERS = ['economy', 'balanced', 'strong'];
const STOP_GRACE_MS = 5 * 60000;     // how long a runtime may take to confirm a stop
const START_LOST_MS = 10 * 60000;    // a start that never reported back
const LEASE_MS = 10 * 60000;
const POLL_GAP_MS = 3000;            // a page refreshing its status does not hammer the runtime
const COLLECT_TRIES = 3;
const MAX_ARTIFACTS = 100;
const WEB_SKILLS = ['research', 'study'];

const bad = (message) => new HttpError(400, 'bad_request', message);
const short = (e) => String(e && e.message || e).slice(0, 300);

// ---- starting -------------------------------------------------------------------------------

/**
 * Start a heavy job. input: { goal, files: [{ versionId } | { name, bytes, mime }], budgetUsd, maxMinutes,
 * network: 'none' | 'open' | { hosts }, tier, skills: ['docx'], identity, projectId, taskRef, visibility,
 * role: the digital employee whose work this is, reviewOf: the job this one reviews (see reviewJob) }.
 * Only the files listed here reach the sandbox, and with the company_docs skill the company identity
 * (identity: its name, 'neutral', or left out for the usual one).
 */
export async function startJob(env, user, input, { registry = builtIn, now = Date.now() } = {}) {
  const db = env.HQ_DB;
  const runScope = await requirePermission(db, user, 'job.run');
  const goal = String(input.goal || '').trim();
  if (!goal) throw bad('goal is required');
  const projectId = input.projectId || null;
  const taskRef = input.taskRef || null;
  const scope = { projectId, taskId: taskRef };
  if (projectId && !(await db.prepare('SELECT id FROM entities WHERE id = ?').bind(projectId).first())) throw bad('unknown project');
  if (await switchedOff(db, scope)) throw new HttpError(409, 'heavy_tasks_off', 'heavy tasks are switched off');

  const role = input.role || null;
  if (role && !(await db.prepare('SELECT 1 x FROM roles_registry WHERE name = ?').bind(String(role)).first())) throw bad('unknown role');
  if (role && await roleIsOff(db, role, scope)) throw new HttpError(409, 'role_disabled', 'this role is switched off');

  const maxAllowed = await getSetting(db, 'limit.max_minutes', scope, 30);
  const maxMinutes = input.maxMinutes ?? maxAllowed;
  if (!(typeof maxMinutes === 'number' && maxMinutes > 0 && maxMinutes <= maxAllowed)) throw bad(`maxMinutes must be between 0 and ${maxAllowed} minutes`);
  const taskLimit = await getSetting(db, 'budget.task_usd', scope, null);
  const budgetUsd = input.budgetUsd ?? taskLimit;
  if (!(typeof budgetUsd === 'number' && budgetUsd >= 0.01 && Number.isFinite(budgetUsd))) throw bad('budgetUsd must be a number of US dollars, at least 0.01');

  const skills = await loadSkills(env, input.skills || [], scope);
  const { files, levels } = await resolveFiles(env, user, input.files || []);
  files.push(...await identityFiles(env, skills.map((s) => s.name), input.identity));
  if (input.visibility && !VISIBILITY_ORDER.includes(input.visibility)) throw bad('unknown visibility');
  const visibility = mostPrivate([input.visibility || 'shared', ...levels]);
  if (!canUseVisibility(runScope, visibility)) throw new HttpError(403, 'forbidden', 'not allowed at this visibility');

  const network = normalizeNetwork(input.network);
  if (network.mode !== 'none' && !(await getSetting(db, 'feature.internet_research', scope, true))) throw new HttpError(409, 'internet_off', 'internet use is switched off');
  if (skills.some((s) => WEB_SKILLS.includes(s.name))) {
    if (network.mode === 'none') throw bad('this skill needs the internet: set network');
    // off until someone who may change settings switches it on, for everything or for this project or task
    if (!(await getSetting(db, 'feature.deep_research', scope, false))) throw new HttpError(409, 'research_off', 'research is switched off');
  }
  // "shared" means the three partners, not the public: a text on a web page could make the agent send the file out
  if (network.mode === 'open' && files.some((f) => f.versionId)) throw new HttpError(409, 'network_refused', 'an open network is not allowed together with company files; name the hosts, or leave the files out');
  if (network.mode === 'open' && visibility !== 'shared') throw new HttpError(409, 'network_refused', 'an open network is not allowed for a job with confidential content; name the hosts');

  const { row, runtime } = await pickRuntime(env, registry);
  if (!runtime.networks.includes(network.mode)) throw new HttpError(409, 'network_unsupported', `${row.name} cannot enforce this network rule`);
  const model = await pickJobModel(db, row.provider, input.tier || 'balanced', visibility);

  // Reserve first, then check: two starts at the same moment each see the other's reservation.
  const id = newId('job');
  const at = nowIso(now);
  await db.batch([
    db.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, visibility, project_id, task_ref, network, budget_usd, deadline_at, created_at, role, skills, review_of)
        VALUES (?,?,?,'queued',?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, user.id, goal, row.name, model.id, visibility, projectId, taskRef, JSON.stringify(network), budgetUsd, nowIso(now + maxMinutes * 60000), at, role, JSON.stringify(skills.map(({ name, version }) => ({ name, version }))), input.reviewOf || null),
    ...files.map((f, i) => db.prepare('INSERT INTO exec_job_files (job_id, seq, name, version_id, bytes, sha256, r2_key, mime) VALUES (?,?,?,?,?,?,?,?)').bind(id, i, f.name, f.versionId, f.bytes, f.sha256, f.versionId ? null : f.r2Key || inputKey(id, i), f.mime)),
  ]);
  const refusal = await reservationRefusal(db, { budgetUsd, taskLimit, projectId, taskRef, scope });
  if (refusal) {
    await db.prepare("UPDATE exec_jobs SET status = 'refused', stop_reason = ?, finished_at = ? WHERE id = ?").bind(refusal, at, id).run();
    if (refusal === 'too_many_jobs') throw new HttpError(409, refusal, 'too many heavy jobs are running');
    await logEvent(db, { actor: userActor(user), type: 'budget.stopped', subjectKind: 'job', subjectId: id, data: { reason: refusal, estimate: budgetUsd } });
    throw new HttpError(402, refusal, 'stopped by the budget: ' + refusal);
  }

  const ctx = contextFor(env, row.name, runtime);
  let ref;
  try {
    // what is not already in our storage is kept there while the job runs, so that a later attempt gets the same files
    for (const [i, f] of files.entries()) if (!f.versionId && !f.r2Key) await env.HQ_FILES.put(inputKey(id, i), await f.read());
    ref = await runtime.start({
      id, goal, budgetUsd, maxMinutes, network, model: model.id,
      files: files.map(({ name, mime, bytes, read }) => ({ name, mime, bytes, read })),
      skills,
    }, ctx);
  } catch (e) {
    await db.prepare("UPDATE exec_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").bind(short(e), nowIso(now), id).run();
    await afterwards(env, id);
    await logEvent(db, { actor: userActor(user), type: 'job.failed', subjectKind: 'job', subjectId: id, data: { stage: 'start', runtime: row.name } });
    throw new HttpError(502, 'start_failed', 'the job could not start: ' + short(e));
  }
  const started = await db.prepare("UPDATE exec_jobs SET status = 'running', ref = ?, started_at = ?, cleanup = 'pending' WHERE id = ? AND status = 'queued'").bind(JSON.stringify(ref), at, id).run();
  if (!started.meta.changes) {        // it was given up as lost while starting: leave nothing running
    await runtime.stop(ref, ctx).catch(() => {});
    await runtime.close(ref, ctx).catch(() => {});
    throw new HttpError(504, 'start_failed', 'the job could not start in time');
  }
  await logEvent(db, { actor: userActor(user), type: 'job.started', subjectKind: 'job', subjectId: id, data: { runtime: row.name, model: model.id, budgetUsd, maxMinutes, network: network.mode, files: files.length, ...(role ? { role } : {}) } });
  await logSkillUse(db, userActor(user), id, skills);
  return view(db, id);
}

async function switchedOff(db, scope) {
  return !(await getSetting(db, 'feature.heavy_tasks', scope, true)) || await getSetting(db, 'work.background_paused', scope, false);
}

const inputKey = (id, i) => `jobs/${id}/in-${i}`;

/** Files by document version (checked against what the user may read) or bytes the caller already holds. */
async function resolveFiles(env, user, inputs) {
  if (!Array.isArray(inputs) || inputs.length > MAX_FILES) throw bad(`at most ${MAX_FILES} files`);
  const files = [];
  const levels = [];
  for (const f of inputs) {
    if (f.versionId) {
      const scope = await requirePermission(env.HQ_DB, user, 'document.read');
      const v = visibilityWhere(scope, user, 'd');
      const row = await env.HQ_DB.prepare(`SELECT v.*, d.visibility FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ? AND ${v.sql}`).bind(f.versionId, ...v.args).first();
      if (!row) throw new HttpError(404, 'not_found', 'file not found');
      levels.push(row.visibility);
      files.push({
        name: safeName(row.file_name), mime: row.mime || 'application/octet-stream', bytes: row.bytes, sha256: row.sha256, versionId: row.id,
        async read() {
          const o = await env.HQ_FILES.get(row.r2_key);
          if (!o) throw new Error('a file is missing from storage');
          return new Uint8Array(await o.arrayBuffer());
        },
      });
    } else if (f.bytes) {
      const bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes);
      files.push({ name: safeName(f.name), mime: f.mime || 'application/octet-stream', bytes: bytes.length, sha256: await sha256(bytes), versionId: null, read: async () => bytes });
    } else throw bad('a file needs a versionId, or a name and bytes');
    if (files[files.length - 1].bytes > MAX_FILE_BYTES) throw bad('a file is larger than 50 MB');
  }
  return { files, levels };
}

async function pickRuntime(env, registry) {
  const res = await env.HQ_DB.prepare('SELECT * FROM exec_runtimes WHERE enabled = 1 ORDER BY rowid').all();
  for (const row of res.results || []) {
    if (row.name === 'mock' && env.ENVIRONMENT === 'production') continue;
    if (registry[row.name]) return { row, runtime: registry[row.name] };
  }
  throw new HttpError(409, 'no_runtime', 'no execution runtime is enabled');
}

/** The nearest enabled model of the runtime's own provider, if that provider may receive this data. */
async function pickJobModel(db, provider, tier, visibility) {
  const want = TIERS.indexOf(tier);
  if (want < 0) throw bad('unknown tier');
  const res = await db.prepare(`SELECT m.*, p.data_policy FROM models m JOIN providers p ON p.name = m.provider
      WHERE m.provider = ? AND m.enabled = 1 AND p.enabled = 1 AND p.data_policy != 'none'`).bind(provider).all();
  const allowed = (res.results || []).filter((m) => visibility === 'shared' || m.data_policy === 'all');
  allowed.sort((a, b) => Math.abs(TIERS.indexOf(a.tier) - want) - Math.abs(TIERS.indexOf(b.tier) - want) || a.input_usd_mtok - b.input_usd_mtok);
  if (!allowed.length) {
    await logEvent(db, { type: 'model.refused', data: { reason: 'no_allowed_provider', visibility, provider } });
    throw new HttpError(409, 'no_allowed_provider', 'no enabled provider may receive this data');
  }
  return allowed[0];
}

/** Why this job (already recorded as queued) may not run, or null. Counts what every active job may still spend. */
async function reservationRefusal(db, { budgetUsd, taskLimit, projectId, taskRef, scope }) {
  const open = async (where, ...args) => db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(MAX(budget_usd - usd, 0)), 0) s FROM exec_jobs WHERE status IN ${ACTIVE} ${where}`).bind(...args).first();
  const all = await open('');
  if (all.n > await getSetting(db, 'limit.max_concurrent_agents', {}, 3)) return 'too_many_jobs';
  if (taskLimit !== null && budgetUsd > taskLimit) return 'task_budget_reached';
  // checkBudget already counts every active job's reservation, this one included
  const b = await checkBudget(db, 0, { projectId, taskRef });
  if (!b.ok) return b.reason;
  return null;
}

/** All a runtime gets from us besides the job: the secrets it declares and its own saved ids. */
function contextFor(env, name, runtime) {
  const db = env.HQ_DB;
  return {
    secrets: Object.fromEntries(runtime.secrets.map((k) => [k, env[k]])),
    refs: {
      async get(key) { const r = await db.prepare('SELECT value FROM exec_refs WHERE runtime = ? AND key = ?').bind(name, key).first(); return r ? r.value : null; },
      async set(key, value) { await db.prepare('INSERT INTO exec_refs (runtime, key, value, created_at) VALUES (?,?,?,?) ON CONFLICT (runtime, key) DO UPDATE SET value = excluded.value').bind(name, key, value, nowIso()).run(); },
    },
  };
}

// ---- reading and cancelling -----------------------------------------------------------------

async function findJob(env, user, id) {
  const scope = await requirePermission(env.HQ_DB, user, 'job.read');
  const v = visibilityWhere(scope, user);
  const job = await env.HQ_DB.prepare(`SELECT * FROM exec_jobs WHERE id = ? AND ${v.sql}`).bind(id, ...v.args).first();
  if (!job) throw new HttpError(404, 'not_found', 'job not found');
  return job;
}

/** Where the job stands now. An active job is brought up to date first. */
export async function jobStatus(env, user, id, opts = {}) {
  const job = await findJob(env, user, id);
  if (!FINAL.includes(job.status)) await advance(env, id, opts);
  return view(env.HQ_DB, id);
}

export async function listJobs(env, user, { activeOnly = false } = {}) {
  const scope = await requirePermission(env.HQ_DB, user, 'job.read');
  const v = visibilityWhere(scope, user);
  const res = await env.HQ_DB.prepare(`SELECT *, (SELECT text FROM exec_progress WHERE job_id = exec_jobs.id ORDER BY id DESC LIMIT 1) last_progress FROM exec_jobs WHERE ${v.sql} ${activeOnly ? `AND status IN ${ACTIVE}` : ''} ORDER BY created_at DESC LIMIT 100`).bind(...v.args).all();
  return (res.results || []).map((j) => ({ ...summaryView(j), lastProgress: j.last_progress }));
}

/** What finished jobs with exactly these skills have cost, to show before a costly one is confirmed. No runs, no figure.
 *  Reviews count apart: ask for them with review: true. */
export async function estimateJob(env, user, { skills = [], review = false } = {}) {
  await requirePermission(env.HQ_DB, user, 'job.read');
  const key = (names) => [...new Set(names)].sort().join();
  const res = await env.HQ_DB.prepare(`SELECT skills, usd FROM exec_jobs WHERE status = 'done' AND cost_known = 1 AND review_of IS ${review ? 'NOT ' : ''}NULL ORDER BY finished_at DESC LIMIT 200`).all();
  const usd = (res.results || []).filter((j) => key(JSON.parse(j.skills).map((s) => s.name)) === key(skills)).slice(0, 20).map((j) => j.usd);
  return { runs: usd.length, lowUsd: usd.length ? Math.min(...usd) : null, highUsd: usd.length ? Math.max(...usd) : null };
}

/** Stop a job and keep what it produced. For the person who started it, or the owner. */
export async function cancelJob(env, user, id, opts = {}) {
  const db = env.HQ_DB;
  const job = await findJob(env, user, id);
  const scope = await requirePermission(db, user, 'job.run');
  if (job.owner_id !== user.id && scope !== 'all') throw new HttpError(403, 'forbidden', 'only the person who started the job, or the owner, may cancel it');
  if (FINAL.includes(job.status)) return view(db, id);
  await db.prepare('UPDATE exec_jobs SET cancel_requested = 1 WHERE id = ?').bind(id).run();
  await logEvent(db, { actor: userActor(user), type: 'job.cancel_requested', subjectKind: 'job', subjectId: id });
  await advance(env, id, { ...opts, force: true });
  return view(db, id);
}

/**
 * A second look at a finished job by the quality role, in a new sandbox that knows only the request and
 * the files handed in. It costs money like any job, so whoever calls this has the person confirm it.
 */
export async function reviewJob(env, user, id, { budgetUsd, maxMinutes } = {}, opts = {}) {
  const db = env.HQ_DB;
  const job = await findJob(env, user, id);
  if (job.review_of) throw new HttpError(409, 'already_a_review', 'a review is not reviewed again');
  if (job.status !== 'done') throw new HttpError(409, 'not_finished', 'only finished work can be reviewed');
  const rows = (await db.prepare(`SELECT id FROM exec_artifacts a WHERE job_id = ?
      AND attempt = (SELECT MAX(attempt) FROM exec_artifacts WHERE job_id = a.job_id AND name = a.name) ORDER BY rowid LIMIT ?`).bind(id, MAX_FILES).all()).results;
  if (!rows.length) throw new HttpError(409, 'nothing_to_review', 'the job left no files');
  const files = [];
  for (const a of rows) files.push(await getArtifact(env, user, a.id));
  const network = JSON.parse(job.network);
  return startJob(env, user, {
    goal: `You are the independent quality reviewer. Somebody else did the work below; its files are attached. Do not redo it and do not correct the files: find what is wrong.
- Does it answer the request, all of it? What is missing?
- Follow the main figures back to their source or calculation, also between the files. With a skill that has a check or verify step, run it.
- With network access, open the sources behind the statements that decide the result, and say whether they support them.
- Are assumptions visible as assumptions? Would the conclusion survive if the weakest one were wrong?
Hand in one file, review.md, in the language of the request: first the verdict (ready, ready after corrections, not ready), then each finding with its place, its weight and what to do, then what you could not check.

The request was:
${job.goal}`,
    files, budgetUsd, maxMinutes, network: network.mode === 'hosts' ? { hosts: network.hosts } : network.mode,
    skills: JSON.parse(job.skills).map((s) => s.name).filter((n) => n !== 'company_docs'),
    role: 'quality_assurance', projectId: job.project_id, taskRef: job.task_ref, visibility: job.visibility, reviewOf: id,
  }, opts);
}

/** One returned file: { name, mime, bytes }. */
export async function getArtifact(env, user, artifactId) {
  const a = await env.HQ_DB.prepare('SELECT * FROM exec_artifacts WHERE id = ?').bind(artifactId).first();
  if (!a) throw new HttpError(404, 'not_found', 'file not found');
  await findJob(env, user, a.job_id);
  const o = await env.HQ_FILES.get(a.r2_key);
  if (!o) throw new HttpError(404, 'not_found', 'file not found');
  return { name: a.name, mime: a.mime, bytes: new Uint8Array(await o.arrayBuffer()) };
}

const summaryView = (j) => ({
  id: j.id, goal: j.goal, status: j.status, stopReason: j.stop_reason, error: j.error, summary: j.summary, runtime: j.runtime, model: j.model,
  visibility: j.visibility, projectId: j.project_id, taskRef: j.task_ref, network: JSON.parse(j.network), skills: JSON.parse(j.skills), budgetUsd: j.budget_usd, usd: j.usd, costKnown: !!j.cost_known,
  role: j.role, reviewOf: j.review_of, attempt: j.attempt, startedBy: j.owner_id, createdAt: j.created_at, deadlineAt: j.deadline_at, finishedAt: j.finished_at,
});
async function view(db, id) {
  const job = await db.prepare('SELECT * FROM exec_jobs WHERE id = ?').bind(id).first();
  const progress = (await db.prepare('SELECT at, text FROM (SELECT * FROM exec_progress WHERE job_id = ? ORDER BY id DESC LIMIT 100) ORDER BY id').bind(id).all()).results;
  const artifacts = (await db.prepare(`SELECT id, name, mime, bytes, partial FROM exec_artifacts a WHERE job_id = ?
      AND attempt = (SELECT MAX(attempt) FROM exec_artifacts WHERE job_id = a.job_id AND name = a.name) ORDER BY rowid`).bind(id).all()).results;
  return { ...summaryView(job), progress, artifacts: artifacts.map((a) => ({ ...a, partial: !!a.partial })) };
}

// ---- advancing ------------------------------------------------------------------------------

/** For the scheduler (every minute): enforces the limits of every active job and finishes pending clean-ups. */
export async function advanceJobs(env, opts = {}) {
  const res = await env.HQ_DB.prepare(`SELECT id FROM exec_jobs WHERE status IN ${ACTIVE} OR cleanup = 'pending' ORDER BY COALESCE(polled_at, '') LIMIT 20`).all();
  await closeEarlier(env, opts);
  try { await firstRun(env, startJob, opts); } catch (e) { console.error('first run', short(e)); }
  for (const { id } of res.results || []) {
    try { await advance(env, id, opts); } catch (e) { console.error('job', id, short(e)); }   // one bad job must not hold up the others' limits
  }
}

/** Clean-ups of earlier attempts that did not work the first time. */
async function closeEarlier(env, { registry = builtIn } = {}) {
  const db = env.HQ_DB;
  const res = await db.prepare("SELECT a.job_id, a.n, a.ref, j.runtime FROM exec_attempts a JOIN exec_jobs j ON j.id = a.job_id WHERE a.cleanup = 'pending' LIMIT 20").all();
  for (const a of res.results || []) {
    const runtime = registry[a.runtime];
    if (!runtime) continue;
    try { await runtime.close(JSON.parse(a.ref), contextFor(env, a.runtime, runtime)); } catch (e) { console.error('close', a.job_id, short(e)); continue; }
    await db.prepare("UPDATE exec_attempts SET cleanup = 'done' WHERE job_id = ? AND n = ?").bind(a.job_id, a.n).run();
  }
}

async function advance(env, id, { registry = builtIn, now = Date.now(), force = false } = {}) {
  const db = env.HQ_DB;
  const token = newId('lse');
  const at = nowIso(now);
  const got = await db.prepare(`UPDATE exec_jobs SET lease = ?, lease_until = ?, polled_at = ? WHERE id = ? AND (lease IS NULL OR lease_until < ?) AND (? OR polled_at IS NULL OR polled_at <= ?)`)
    .bind(token, nowIso(now + LEASE_MS), at, id, at, force ? 1 : 0, nowIso(now - POLL_GAP_MS)).run();
  if (!got.meta.changes) return;      // someone else is on it, or it was just done
  try {
    const job = await db.prepare('SELECT * FROM exec_jobs WHERE id = ?').bind(id).first();
    const runtime = registry[job.runtime];
    if (!runtime) throw new Error('runtime is not available: ' + job.runtime);
    const run = { env, db, job, runtime, token, now, at, ref: job.ref && JSON.parse(job.ref), ctx: contextFor(env, job.runtime, runtime) };
    if (FINAL.includes(job.status)) { if (job.cleanup === 'pending') await cleanUp(run); }
    else if (!run.ref && job.resume_after) await resume(run);
    else if (!run.ref) { if (now - Date.parse(job.created_at) >= START_LOST_MS) await finish(run, { status: 'failed', error: 'the job never started' }); }
    else await step(run);
  } finally {
    await db.prepare('UPDATE exec_jobs SET lease = NULL WHERE id = ? AND lease = ?').bind(id, token).run();
  }
}

async function step(run) {
  const { db, job, now } = run;
  let s = await pollAndBook(run);
  if (job.status === 'running' && !isOver(s)) {
    const reason = await stopReason(run);
    if (!reason) return;
    Object.assign(job, { status: 'stopping', stop_reason: reason, stopping_since: run.at });
    await db.prepare("UPDATE exec_jobs SET status = 'stopping', stop_reason = ?, stopping_since = ? WHERE id = ? AND lease = ?").bind(reason, run.at, job.id, run.token).run();
  }
  if (job.status === 'stopping' && !isOver(s)) {
    // repeated on every pass until it is confirmed, so a lost stop request does not leave it running
    await run.runtime.stop(run.ref, run.ctx).catch((e) => console.error('stop', job.id, short(e)));
    s = await pollAndBook(run);
    if (!isOver(s) && now - Date.parse(job.stopping_since) < STOP_GRACE_MS) return;
  }
  const stopped = job.status === 'stopping' || (s && s.outcome === 'budget');
  const status = stopped ? 'stopped' : s.state === 'failed' ? 'failed' : 'done';
  const problem = await collect(run, status !== 'done');
  if (problem === 'retry') return;
  const error = [s && s.error, problem].filter(Boolean).join('; ') || null;
  if (status === 'failed') {
    const next = await nextAttempt(run, { error, usd: job.usd, cleanup: problem ? 'kept' : 'pending' });
    if (next) { if (!problem) await closeEarlier(run.env, { registry: { [job.runtime]: run.runtime } }); return; }
  }
  await finish(run, { status, stopReason: stopped ? job.stop_reason || 'budget' : null, error, summary: s && s.summary, keepRemote: !!problem });
}
/** The next attempt of a job whose last one failed: the same files, plus what that one left. */
async function resume(run) {
  const { env, db, job, runtime, now, at, token, ctx } = run;
  const why = await stopReason(run);
  if (why && !job.starting_at) return finish(run, { status: 'stopped', stopReason: why });
  if (job.starting_at) {
    // it was asked to start and nobody knows what came of it: it may be running and spending, so do not start a second one
    if (now - Date.parse(job.starting_at) < START_LOST_MS) return;
    job.cost_known = 0;
    return finish(run, { status: 'failed', error: 'the next attempt never reported back' });
  }
  if (now < Date.parse(job.resume_after)) return;
  let next;
  try {
    const owner = await db.prepare('SELECT * FROM users WHERE id = ?').bind(job.owner_id).first();
    await requirePermission(db, owner, 'job.run');
    await stillAllowed(env, job);
    const rows = (await db.prepare('SELECT * FROM exec_job_files WHERE job_id = ? AND attempt = 1 ORDER BY seq').bind(job.id).all()).results;
    const own = [];
    for (const r of rows) own.push(...(r.version_id ? (await resolveFiles(env, owner, [{ versionId: r.version_id }])).files : storedFiles(env, [r])));
    const skills = await loadSkills(env, JSON.parse(job.skills).map((s) => s.name), { projectId: job.project_id, taskId: job.task_ref });
    next = { skills, ...(await handover(run, own)) };
  } catch (e) { return finish(run, { status: 'failed', error: 'the job could not continue: ' + short(e) }); }

  const marked = await db.prepare('UPDATE exec_jobs SET starting_at = ? WHERE id = ? AND lease = ?').bind(at, job.id, token).run();
  if (!marked.meta.changes) return;
  let ref;
  try {
    ref = await runtime.start({
      id: job.id, goal: next.goal, budgetUsd: job.budget_usd - job.usd, maxMinutes: Math.floor((Date.parse(job.deadline_at) - now) / 60000),
      network: JSON.parse(job.network), model: job.model, files: next.files.map(({ name, mime, bytes, read }) => ({ name, mime, bytes, read })), skills: next.skills,
    }, ctx);
  } catch (e) {
    const error = 'the next attempt could not start: ' + short(e);
    if (!await nextAttempt(run, { error, usd: job.usd, cleanup: 'none' })) await finish(run, { status: 'failed', error });
    return;
  }
  const kept = await db.prepare('UPDATE exec_jobs SET ref = ?, resume_after = NULL, starting_at = NULL WHERE id = ? AND lease = ?').bind(JSON.stringify(ref), job.id, token).run();
  if (!kept.meta.changes) {
    await runtime.stop(ref, ctx).catch(() => {});
    await runtime.close(ref, ctx).catch(() => {});
    return;
  }
  await logEvent(db, { type: 'job.resumed', subjectKind: 'job', subjectId: job.id, data: { attempt: job.attempt, ...(job.role ? { role: job.role } : {}) } });
}

/** The runtime and the model were allowed when the job began; the owner may have changed that since. */
async function stillAllowed(env, job) {
  const row = await env.HQ_DB.prepare(`SELECT p.data_policy FROM exec_runtimes r JOIN models m ON m.id = ? JOIN providers p ON p.name = m.provider
      WHERE r.name = ? AND r.enabled = 1 AND m.enabled = 1 AND p.enabled = 1`).bind(job.model, job.runtime).first();
  if (!row || row.data_policy === 'none' || (job.visibility !== 'shared' && row.data_policy !== 'all')) throw new Error('the runtime or its model is no longer allowed');
}

const isOver = (s) => !!s && s.state !== 'running';

async function stopReason({ db, job, now }) {
  const fresh = await db.prepare('SELECT cancel_requested FROM exec_jobs WHERE id = ?').bind(job.id).first();
  if (fresh.cancel_requested) return 'cancelled';
  if (job.usd >= job.budget_usd) return 'budget';
  if (now >= Date.parse(job.deadline_at)) return 'time';
  const scope = { projectId: job.project_id, taskId: job.task_ref };
  if (await switchedOff(db, scope) || (job.role && await roleIsOff(db, job.role, scope))) return 'switched_off';
  return null;
}

/** Reads the runtime once; books new cost and progress together with the cursor, only while we hold the lease. Null when unreachable. */
async function pollAndBook(run) {
  const { db, job, runtime, token, at } = run;
  let s;
  try { s = await runtime.poll(run.ref, job.cursor && JSON.parse(job.cursor), run.ctx); }
  catch (e) { console.error('poll', job.id, short(e)); return null; }
  const known = typeof s.usd === 'number';
  const total = known ? Math.max(job.usd, job.base_usd + s.usd) : job.usd;
  const cursor = JSON.stringify(s.cursor ?? null);
  const lines = (s.progress || []).map((t) => String(t).trim().slice(0, 1000)).filter(Boolean);
  await db.batch([
    ...lines.map((t) => db.prepare('INSERT INTO exec_progress (job_id, at, text) SELECT id, ?, ? FROM exec_jobs WHERE id = ? AND lease = ?').bind(at, t, job.id, token)),
    ...bookCost(run, total),
    db.prepare('UPDATE exec_jobs SET usd = ?, cost_known = ?, cursor = ? WHERE id = ? AND lease = ?').bind(total, known ? 1 : 0, cursor, job.id, token),
  ]);
  Object.assign(job, { usd: total, cost_known: known ? 1 : 0, cursor });
  // the text stays in exec_progress, where the job's own visibility applies; the log gets the fact only
  if (lines.length) await logEvent(db, { type: 'job.progress', subjectKind: 'job', subjectId: job.id, data: { lines: lines.length, usd: total } });
  return s;
}

function bookCost({ db, job, token, at }, total) {
  const delta = total - job.usd;
  if (!(delta > 0)) return [];
  return [db.prepare(`INSERT INTO costs (id, at, kind, provider, model, usd, user_id, task_ref, project_id)
      SELECT ?, ?, 'sandbox', runtime, model, ?, owner_id, task_ref, project_id FROM exec_jobs WHERE id = ? AND lease = ?`).bind(newId('cst'), at, delta, job.id, token)];
}

const remoteId = (job, a) => (job.attempt > 1 ? job.attempt + ':' : '') + a.remoteId;   // unique for the whole job

/** Copies the job's files to our storage. Returns null, 'retry', or a sentence saying what is missing. */
async function collect({ env, db, job, runtime, ref, ctx, at }, partial) {
  let skipped = 0;
  try {
    const list = await runtime.artifacts(ref, ctx);
    skipped = Math.max(0, list.length - MAX_ARTIFACTS);
    for (const a of list.slice(0, MAX_ARTIFACTS)) {
      if (await db.prepare('SELECT id FROM exec_artifacts WHERE job_id = ? AND attempt = ? AND remote_id = ?').bind(job.id, job.attempt, remoteId(job, a)).first()) continue;
      if (a.bytes > MAX_FILE_BYTES) { skipped++; continue; }
      const bytes = await a.read();
      const id = newId('art');
      const key = `jobs/${job.id}/${id}`;
      await env.HQ_FILES.put(key, bytes);
      await db.prepare('INSERT OR IGNORE INTO exec_artifacts (id, job_id, remote_id, name, mime, r2_key, bytes, sha256, partial, created_at, attempt) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id, job.id, remoteId(job, a), safeName(a.name), a.mime || null, key, bytes.length, await sha256(bytes), partial ? 1 : 0, at, job.attempt).run();
    }
  } catch (e) {
    const tries = job.collect_tries + 1;
    await db.prepare('UPDATE exec_jobs SET collect_tries = ? WHERE id = ?').bind(tries, job.id).run();
    return tries < COLLECT_TRIES ? 'retry' : 'some files could not be collected: ' + short(e);
  }
  return skipped ? `${skipped} files were too large or too many and could not be collected` : null;
}

async function finish(run, { status, stopReason: why = null, error = null, summary = null, keepRemote = false }) {
  const { db, job, token, at } = run;
  // No cost figure at the end: book the whole budget, so the monthly limit can only err on the safe side.
  const total = job.cost_known ? job.usd : Math.max(job.usd, job.budget_usd);
  const out = await db.batch([
    ...bookCost(run, total),
    db.prepare(`UPDATE exec_jobs SET status = ?, stop_reason = ?, error = ?, summary = ?, usd = ?, cost_known = ?, resume_after = NULL, starting_at = NULL, finished_at = ?, cleanup = ? WHERE id = ? AND lease = ?`)
      .bind(status, why, error, summary ? String(summary).slice(0, 20000) : null, total, job.cost_known, at, !run.ref ? 'none' : keepRemote ? 'kept' : 'pending', job.id, token),
  ]);
  if (!out[out.length - 1].meta.changes) return;
  await logEvent(db, { type: 'job.finished', subjectKind: 'job', subjectId: job.id, data: { status, reason: why, usd: total, costKnown: !!job.cost_known, attempts: job.attempt, ...(job.role ? { role: job.role } : {}) } });
  await logEvent(db, { type: 'notice.pending', subjectKind: 'user', subjectId: job.owner_id, data: { userId: job.owner_id, kind: 'job_finished', jobId: job.id, status, reason: why } });
  await afterwards(run.env, job.id);
  if (run.ref && !keepRemote) await cleanUp(run);
}

/** Removes the runtime's copies once ours are safe. A failure is retried by the scheduler. */
async function cleanUp({ db, job, runtime, ref, ctx }) {
  try { await runtime.close(ref, ctx); } catch (e) { console.error('close', job.id, short(e)); return; }
  await db.prepare("UPDATE exec_jobs SET cleanup = 'done' WHERE id = ?").bind(job.id).run();
}

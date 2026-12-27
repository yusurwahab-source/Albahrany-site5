// Heavy lane rules, exercised through the public interface with a scripted runtime. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { startJob, jobStatus, cancelJob, advanceJobs, listJobs, getArtifact } from '../../src/lib/exec/index.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';
import { setSetting } from '../../src/lib/settings.js';
import { routes } from '../../src/api/execution.js';
import { spend } from '../../src/lib/resources.js';

const MIN = 60000;
const T0 = Date.now();
const enc = (s) => new TextEncoder().encode(s);

function makeBucket() {
  const m = new Map();
  return {
    m,
    async put(k, v) { m.set(k, new Uint8Array(v)); },
    async delete(k) { m.delete(k); },
    async get(k) { const v = m.get(k); return v ? { async arrayBuffer() { return v.slice().buffer; } } : null; },
  };
}

/** A database with a budget and the mock runtime switched on, plus one job helper bound to it. */
async function setup({ steps, runtime = createMockRuntime({ steps }), budget = 20 } = {}) {
  const db = makeDb();
  const u = await seedUsers(db);
  const env = { ENVIRONMENT: 'test', HQ_DB: db, HQ_FILES: makeBucket(), SOME_SECRET: 'never-pass-me', ANTHROPIC_API_KEY: 'k' };
  if (budget) await setSetting(db, u.owner, 'budget.monthly_usd', budget);
  db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  const registry = { mock: runtime };
  const at = (min) => ({ registry, now: T0 + min * MIN });
  return { db, u, env, runtime, registry, at };
}
const addDocument = async (s, { id, visibility = 'shared', ownerId = null, text = 'synthetic' }) => {
  await s.db.prepare("INSERT INTO documents (id, title, visibility, owner_id, created_at) VALUES (?,?,?,?,'2026-01-01')").bind(id, id, visibility, ownerId).run();
  await s.db.prepare("INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, created_at) VALUES (?,?,?,?,?,?,'2026-01-01')")
    .bind('v_' + id, id, 'docs/' + id, id + '.txt', 'x', text.length).run();
  await s.env.HQ_FILES.put('docs/' + id, enc(text));
};
const events = (db, type) => db.raw.prepare('SELECT * FROM events WHERE type = ?').all(type);

const THREE = [
  { text: 'reading', usd: 0.1 },
  { text: 'writing', usd: 0.2, files: [{ name: 'draft.txt', content: 'half' }] },
  { text: 'finished', usd: 0.3, files: [{ name: 'report.txt', content: 'whole' }] },
];

test('a job runs, reports progress, returns its files and books its real cost', async () => {
  const s = await setup({ steps: THREE });
  const job = await startJob(s.env, s.u.owner, { goal: 'compare two lists', budgetUsd: 1, maxMinutes: 10 }, s.at(0));
  assert.equal(job.status, 'running');
  const mid = await jobStatus(s.env, s.u.owner, job.id, s.at(1));
  assert.equal(mid.status, 'running');
  assert.deepEqual(mid.progress.map((p) => p.text), ['reading']);
  await jobStatus(s.env, s.u.owner, job.id, s.at(2));
  const end = await jobStatus(s.env, s.u.owner, job.id, s.at(3));
  assert.equal(end.status, 'done');
  assert.deepEqual(end.progress.map((p) => p.text), ['reading', 'writing', 'finished']);
  assert.deepEqual(end.artifacts.map((a) => [a.name, a.partial]), [['draft.txt', false], ['report.txt', false]]);
  assert.ok(Math.abs(end.usd - 0.3) < 1e-9);
  assert.ok(Math.abs((await spend(s.db)).month - 0.3) < 1e-9);
  const file = await getArtifact(s.env, s.u.owner, end.artifacts[1].id);
  assert.equal(new TextDecoder().decode(file.bytes), 'whole');
  assert.equal(events(s.db, 'job.finished').length, 1);
  assert.equal(JSON.parse(events(s.db, 'notice.pending')[0].data).userId, 'usr_owner');
  // asking again changes nothing
  await jobStatus(s.env, s.u.owner, job.id, s.at(4));
  assert.equal(events(s.db, 'job.finished').length, 1);
  assert.equal(s.runtime.closed.length, 1);
});

test('a job stops at its budget and keeps its partial files', async () => {
  const s = await setup({ steps: [THREE[0], { text: 'costly', usd: 0.6, files: [{ name: 'draft.txt', content: 'half' }] }, { text: 'never', usd: 5 }] });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 0.5, maxMinutes: 10 }, s.at(0));
  await jobStatus(s.env, s.u.owner, job.id, s.at(1));
  const end = await jobStatus(s.env, s.u.owner, job.id, s.at(2));
  assert.equal(end.status, 'stopped'); assert.equal(end.stopReason, 'budget');
  assert.deepEqual(end.artifacts.map((a) => [a.name, a.partial]), [['draft.txt', true]]);
  assert.ok(Math.abs(end.usd - 0.6) < 1e-9);               // the real figure, even past the limit
  assert.ok(!end.progress.some((p) => p.text === 'never'));
});

test('a job stops at its time limit from the scheduler, with nobody asking, and keeps partial files', async () => {
  const s = await setup({ steps: [{ text: 'slow', usd: 0.1, files: [{ name: 'draft.txt', content: 'half' }], repeat: true }] });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, maxMinutes: 5 }, s.at(0));
  await advanceJobs(s.env, s.at(4));
  assert.equal((await jobStatus(s.env, s.u.owner, job.id, s.at(4.5))).status, 'running');
  await advanceJobs(s.env, s.at(5));
  const end = await jobStatus(s.env, s.u.owner, job.id, s.at(6));
  assert.equal(end.status, 'stopped'); assert.equal(end.stopReason, 'time');
  assert.equal(end.artifacts[0].partial, true);
});

test('limits hold for a runtime that ignores stop: the job closes after the grace period', async () => {
  const runtime = createMockRuntime({ steps: [{ text: 'x', usd: 0.1, repeat: true }], ignoreStop: true });
  const s = await setup({ runtime });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, maxMinutes: 5 }, s.at(0));
  assert.equal((await jobStatus(s.env, s.u.owner, job.id, s.at(5))).status, 'stopping');
  assert.equal((await jobStatus(s.env, s.u.owner, job.id, s.at(11))).status, 'stopped');
});

test('time still runs out while the runtime cannot be reached', async () => {
  const runtime = createMockRuntime({ steps: THREE });
  const s = await setup({ runtime });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, maxMinutes: 5 }, s.at(0));
  runtime.poll = async () => { throw new Error('unreachable'); };
  assert.equal((await jobStatus(s.env, s.u.owner, job.id, s.at(1))).status, 'running');
  await jobStatus(s.env, s.u.owner, job.id, s.at(5));
  const end = await jobStatus(s.env, s.u.owner, job.id, s.at(11));
  assert.equal(end.status, 'stopped'); assert.equal(end.stopReason, 'time');
  assert.equal(runtime.stopped.length > 0, true);
});

test('cancel keeps what was produced; another partner may not cancel it', async () => {
  const s = await setup({ steps: [THREE[1], THREE[1], THREE[2]] });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  await jobStatus(s.env, s.u.owner, job.id, s.at(1));
  await assert.rejects(() => cancelJob(s.env, s.u.partner, job.id, s.at(1)), /only the person/);
  const end = await cancelJob(s.env, s.u.owner, job.id, s.at(1));
  assert.equal(end.status, 'stopped'); assert.equal(end.stopReason, 'cancelled');
  assert.equal(end.artifacts.length, 1);
  assert.equal((await cancelJob(s.env, s.u.owner, job.id, s.at(2))).status, 'stopped');
});

test('switching heavy work off refuses new jobs and stops running ones', async () => {
  const s = await setup({ steps: [{ text: 'x', usd: 0.1, repeat: true }] });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  await setSetting(s.db, s.u.owner, 'feature.heavy_tasks', false);
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(1)), /switched off/);
  assert.equal((await jobStatus(s.env, s.u.owner, job.id, s.at(1))).stopReason, 'switched_off');
});

test('isolation: the runtime receives the goal and the passed files, and no database, bucket or other secret', async () => {
  const s = await setup({ steps: THREE });
  await addDocument(s, { id: 'given', text: 'given text' });
  await addDocument(s, { id: 'other', text: 'not given' });
  await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, files: [{ versionId: 'v_given' }, { name: '../../x\n.txt', bytes: enc('inline') }] }, s.at(0));
  const { job, ctx, contents } = s.runtime.started[0];
  assert.deepEqual(contents, ['given text', 'inline']);
  assert.deepEqual(job.files.map((f) => f.name), ['given.txt', 'x .txt']);
  assert.deepEqual(Object.keys(job).sort(), ['budgetUsd', 'files', 'goal', 'id', 'maxMinutes', 'model', 'network', 'skills']);
  assert.deepEqual(Object.keys(ctx).sort(), ['refs', 'secrets']);
  assert.deepEqual(ctx.secrets, {});                       // the mock declares none, so it gets none
  assert.equal(s.db.raw.prepare('SELECT COUNT(*) n FROM exec_job_files').get().n, 2);
});

test('a file the user may not read cannot be passed in, and a raw storage key is not accepted', async () => {
  const s = await setup({ steps: THREE });
  await addDocument(s, { id: 'secret', visibility: 'restricted' });
  await addDocument(s, { id: 'personal', visibility: 'private', ownerId: 'usr_owner' });
  await assert.rejects(() => startJob(s.env, s.u.partner, { goal: 'g', budgetUsd: 1, files: [{ versionId: 'v_personal' }] }, s.at(0)), /file not found/);
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, files: [{ r2Key: 'docs/secret' }] }, s.at(0)), /versionId/);
  assert.equal(s.runtime.started.length, 0);
  // company files are open to the three users (D-038), and the matrix can narrow that again
  assert.equal((await startJob(s.env, s.u.partner, { goal: 'g', budgetUsd: 1, files: [{ versionId: 'v_secret' }] }, s.at(0))).visibility, 'restricted');
  s.db.raw.exec("UPDATE permissions SET scope = 'shared' WHERE role = 'partner' AND action = 'document.read'");
  await assert.rejects(() => startJob(s.env, s.u.partner, { goal: 'g', budgetUsd: 1, files: [{ versionId: 'v_secret' }] }, s.at(0)), /file not found/);
});

test('a job is as private as its most private file, for its status, list and results', async () => {
  const s = await setup({ steps: [THREE[2]] });
  await addDocument(s, { id: 'personal', visibility: 'private', ownerId: 'usr_owner' });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, files: [{ versionId: 'v_personal' }] }, s.at(0));
  const end = await jobStatus(s.env, s.u.owner, job.id, s.at(1));
  assert.equal(end.visibility, 'private');
  await assert.rejects(() => jobStatus(s.env, s.u.partner, job.id, s.at(1)), /not found/);
  await assert.rejects(() => getArtifact(s.env, s.u.partner, end.artifacts[0].id), /not found/);
  assert.equal((await listJobs(s.env, s.u.partner)).length, 0);
  assert.equal((await listJobs(s.env, s.u.owner)).length, 1);
});

test('restricted data is not sent to a provider limited to shared data', async () => {
  const s = await setup({ steps: THREE });
  await addDocument(s, { id: 'secret', visibility: 'restricted' });
  s.db.raw.exec("UPDATE providers SET data_policy = 'shared_only' WHERE name = 'anthropic'");
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, files: [{ versionId: 'v_secret' }] }, s.at(0)), /may receive this data/);
  assert.equal((await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0))).status, 'running');
});

test('network: closed by default, named hosts on request, open only without confidential files, never against the setting', async () => {
  const s = await setup({ steps: THREE });
  await setSetting(s.db, s.u.owner, 'limit.max_concurrent_agents', 10);
  const go = (input) => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, ...input }, s.at(0));
  await go({}); await go({ network: { hosts: ['Example.com', '*.example.org', 'example.com'] } }); await go({ network: 'open' });
  assert.deepEqual(s.runtime.started.map((x) => x.job.network), [{ mode: 'none' }, { mode: 'hosts', hosts: ['*.example.org', 'example.com'] }, { mode: 'open' }]);
  for (const bad of ['127.0.0.1', 'localhost', 'https://example.com', 'example.com/path', '*', '*.com', '']) await assert.rejects(() => go({ network: { hosts: [bad] } }), /host/);
  await assert.rejects(() => go({ network: 'everything' }), /network/);
  await addDocument(s, { id: 'secret', visibility: 'restricted' });
  await assert.rejects(() => go({ network: 'open', files: [{ versionId: 'v_secret' }] }), /open network/);
  await setSetting(s.db, s.u.owner, 'feature.internet_research', false);
  await assert.rejects(() => go({ network: 'open' }), /internet/);
  assert.equal((await go({})).status, 'running');
});

test('a runtime that cannot enforce the requested network rule is not used', async () => {
  const s = await setup({ runtime: Object.assign(createMockRuntime({ steps: THREE }), { networks: ['open'] }) });
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0)), /cannot enforce/);
});

test('money: no budget means no job, and running jobs reserve what they may still spend', async () => {
  const none = await setup({ steps: THREE, budget: 0 });
  await assert.rejects(() => startJob(none.env, none.u.owner, { goal: 'g', budgetUsd: 1 }, none.at(0)), /no_budget_set/);
  const s = await setup({ steps: THREE, budget: 2.5 });
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 3 }, s.at(0)), /task_budget_reached/);   // default 2 per task
  await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1.5 }, s.at(0));
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1.5 }, s.at(0)), /monthly_budget_reached/);
  assert.equal((await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0))).status, 'running');
  assert.equal(events(s.db, 'budget.stopped').length, 2);
  for (const bad of [0, -1, NaN, 'x']) await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: bad }, s.at(0)), /budgetUsd/);
});

test('starts at the same moment cannot pass the budget or the concurrency limit together', async () => {
  const s = await setup({ steps: THREE, budget: 2 });
  const go = () => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1.5 }, s.at(0));
  await Promise.allSettled([go(), go(), go()]);
  assert.ok(s.runtime.started.length <= 1);
  const c = await setup({ steps: THREE });
  await setSetting(c.db, c.u.owner, 'limit.max_concurrent_agents', 1);
  await startJob(c.env, c.u.owner, { goal: 'g', budgetUsd: 1 }, c.at(0));
  await assert.rejects(() => startJob(c.env, c.u.owner, { goal: 'g', budgetUsd: 1 }, c.at(0)), /too many/);
});

test('two callers advancing one job at once book its cost and progress once', async () => {
  const s = await setup({ steps: THREE });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  await Promise.all([advanceJobs(s.env, s.at(1)), jobStatus(s.env, s.u.owner, job.id, s.at(1)), jobStatus(s.env, s.u.owner, job.id, s.at(1))]);
  assert.equal(s.db.raw.prepare('SELECT COUNT(*) n FROM costs').get().n, 1);
  assert.equal(s.db.raw.prepare('SELECT COUNT(*) n FROM exec_progress').get().n, 1);
});

test('while one caller is still reading the runtime, a later one leaves the job alone', async () => {
  const runtime = createMockRuntime({ steps: THREE });
  const s = await setup({ runtime });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  const poll = runtime.poll;
  let release;
  const slow = new Promise((r) => { release = r; });
  let polls = 0;
  runtime.poll = async (...a) => { polls++; await slow; return poll(...a); };
  const one = advanceJobs(s.env, s.at(1));
  await new Promise((r) => setTimeout(r, 5));
  await advanceJobs(s.env, s.at(2));
  assert.equal(polls, 1);
  release(); await one;
  assert.equal(s.db.raw.prepare('SELECT COUNT(*) n FROM costs').get().n, 1);
});

test('who may do what: staff read but do not start; the time limit cannot be exceeded', async () => {
  const s = await setup({ steps: THREE });
  await assert.rejects(() => startJob(s.env, s.u.staff, { goal: 'g', budgetUsd: 1 }, s.at(0)), /not allowed/);
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1, maxMinutes: 31 }, s.at(0)), /minutes/);
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: ' ', budgetUsd: 1 }, s.at(0)), /goal/);
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  assert.equal((await jobStatus(s.env, s.u.staff, job.id, s.at(0.5))).id, job.id);
});

test('nothing runs until a runtime is enabled, and the mock never runs in production', async () => {
  const s = await setup({ steps: THREE });
  s.db.raw.exec('UPDATE exec_runtimes SET enabled = 0');
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0)), /no execution runtime/);
  s.db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  await assert.rejects(() => startJob({ ...s.env, ENVIRONMENT: 'production' }, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0)), /no execution runtime/);
});

test('a start that fails is recorded as failed and frees its reservation', async () => {
  const runtime = createMockRuntime({ steps: THREE });
  const start = runtime.start;
  runtime.start = async () => { throw new Error('quota'); };
  const s = await setup({ runtime, budget: 2 });
  await assert.rejects(() => startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 2 }, s.at(0)), /could not start/);
  assert.equal(s.db.raw.prepare('SELECT status FROM exec_jobs').get().status, 'failed');
  runtime.start = start;
  assert.equal((await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 2 }, s.at(0))).status, 'running');
});

test('files that cannot be collected are retried, then reported, and the remote copy is kept', async () => {
  const runtime = createMockRuntime({ steps: [THREE[2]] });
  const s = await setup({ runtime });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  runtime.artifacts = async () => { throw new Error('storage down'); };
  let st;
  for (let i = 1; i <= 3; i++) st = await jobStatus(s.env, s.u.owner, job.id, s.at(i));
  assert.equal(st.status, 'done');
  assert.match(st.error, /files could not be collected/);
  await advanceJobs(s.env, s.at(9));
  assert.equal(runtime.closed.length, 0);
});

test('a failed clean-up is retried by the scheduler', async () => {
  const runtime = createMockRuntime({ steps: [THREE[2]] });
  const s = await setup({ runtime });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  const close = runtime.close;
  runtime.close = async () => { throw new Error('later'); };
  assert.equal((await jobStatus(s.env, s.u.owner, job.id, s.at(1))).status, 'done');
  runtime.close = close;
  await advanceJobs(s.env, s.at(2)); await advanceJobs(s.env, s.at(3));
  assert.equal(runtime.closed.length, 1);
});

test('an unknown cost is flagged and booked at the full budget, never as zero', async () => {
  const s = await setup({ steps: [{ text: 'x', usd: null }, { text: 'y', usd: null }] });
  const job = await startJob(s.env, s.u.owner, { goal: 'g', budgetUsd: 1 }, s.at(0));
  assert.equal((await jobStatus(s.env, s.u.owner, job.id, s.at(1))).costKnown, false);
  const end = await jobStatus(s.env, s.u.owner, job.id, s.at(2));
  assert.equal(end.status, 'done'); assert.equal(end.usd, 1); assert.equal(end.costKnown, false);
  assert.equal((await spend(s.db)).month, 1);
});

test('HTTP routes: start, read, cancel and download as an attachment; raw bytes and outsiders are refused', async () => {
  const s = await setup({ steps: THREE });
  await addDocument(s, { id: 'given' });
  s.registry.claude_managed_agents = s.runtime;
  const call = async (user, method, path, body) => {
    const request = new Request('https://hq.test' + path, { method, body: body && JSON.stringify(body) });
    const r = routes(s.registry).find((x) => x.method === method && path.match(x.pattern));
    assert.ok(r, method + ' ' + path);
    return r.handler(request, s.env, user, path.match(r.pattern));
  };
  const made = await call(s.u.owner, 'POST', '/api/jobs', { goal: 'g', budgetUsd: 1, files: [{ versionId: 'v_given' }] });
  assert.equal(made.status, 201);
  const { id } = await made.json();
  assert.equal((await (await call(s.u.staff, 'GET', '/api/jobs')).json()).results.length, 1);
  assert.equal((await (await call(s.u.owner, 'GET', '/api/jobs/' + id)).json()).id, id);
  assert.equal((await (await call(s.u.owner, 'POST', `/api/jobs/${id}/cancel`)).json()).id, id);
  await assert.rejects(() => call(s.u.owner, 'POST', '/api/jobs', { goal: 'g', budgetUsd: 1, files: [{ name: 'x', bytes: [1] }] }), /versionId/);
  await assert.rejects(() => call(s.u.staff, 'POST', '/api/jobs', { goal: 'g' }), /not allowed/);
  await s.env.HQ_FILES.put('k', enc('<script>'));
  s.db.raw.prepare("INSERT INTO exec_artifacts (id, job_id, remote_id, name, mime, r2_key, bytes, sha256, partial, created_at) VALUES ('art_1',?,'r','تقرير \"1\".html','text/html','k',8,'x',0,'2026')").run(id);
  const f = await call(s.u.owner, 'GET', '/api/jobs/files/art_1');
  assert.equal(f.headers.get('Content-Type'), 'application/octet-stream');
  assert.equal(f.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(f.headers.get('Content-Disposition'), /^attachment; filename\*=UTF-8''%D8%AA/);
});

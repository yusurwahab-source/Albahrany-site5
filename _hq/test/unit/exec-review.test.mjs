// A second, independent look at a finished heavy job by the quality role (T-023). Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { startJob, advanceJobs, reviewJob, jobStatus, estimateJob } from '../../src/lib/exec/index.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled } from '../../src/lib/roles.js';

const T0 = Date.now();
async function setup() {
  const db = makeDb();
  const u = await seedUsers(db);
  const m = new Map();
  const HQ_FILES = {
    async put(k, v) { m.set(k, new Uint8Array(v)); }, async delete(k) { m.delete(k); },
    async get(k) { const v = m.get(k); return v ? { arrayBuffer: async () => v.slice().buffer } : null; },
  };
  const runtime = createMockRuntime({ steps: [{ text: 'working', usd: 0.1 }, { text: 'done', usd: 0.4, files: [{ name: 'report.txt', content: 'the result' }] }] });
  const env = { ENVIRONMENT: 'test', HQ_DB: db, HQ_FILES };
  await setSetting(db, u.owner, 'budget.monthly_usd', 30);
  await setSetting(db, u.owner, 'feature.deep_research', true);
  db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  const at = (min) => ({ registry: { mock: runtime }, now: T0 + min * 60000 });
  const job = await startJob(env, u.owner, { goal: 'study the market', budgetUsd: 1, network: { hosts: ['*.example.org'] }, skills: ['study', 'xlsx'], visibility: 'private' }, at(0));
  return { db, u, env, runtime, at, job, finish: async () => { for (const i of [1, 2]) await advanceJobs(env, at(i)); } };
}

test('the reviewer is a new job of the quality role: same request, the finished files, the same limits on data', async () => {
  const s = await setup();
  await s.finish();
  const r = await reviewJob(s.env, s.u.owner, s.job.id, { budgetUsd: 0.5 }, s.at(3));
  const { job, contents } = s.runtime.started[1];
  assert.deepEqual([r.role, r.visibility, r.budgetUsd, r.reviewOf], ['quality_assurance', 'private', 0.5, s.job.id]);
  assert.ok(job.goal.includes('study the market') && job.goal.includes('review.md'));
  assert.deepEqual([job.files.map((f) => f.name), contents], [['report.txt'], ['the result']]);
  assert.deepEqual(job.network, { mode: 'hosts', hosts: ['*.example.org'] });
  assert.deepEqual(r.skills.map((x) => x.name), ['study', 'xlsx']);
  assert.equal((await jobStatus(s.env, s.u.owner, s.job.id, s.at(3))).reviewOf, null);
});

test('no review of unfinished work, of a review, of a job one may not see, or while the role is off', async () => {
  const s = await setup();
  const ask = (user = s.u.owner, id = s.job.id) => reviewJob(s.env, user, id, { budgetUsd: 0.5 }, s.at(3));
  await assert.rejects(ask(), (e) => e.code === 'not_finished');
  await s.finish();
  await assert.rejects(ask(s.u.partner), (e) => e.status === 404);
  await setRoleEnabled(s.db, s.u.owner, 'quality_assurance', false);
  await assert.rejects(ask(), (e) => e.code === 'role_disabled');
  await setRoleEnabled(s.db, s.u.owner, 'quality_assurance', true);
  const r = await ask();
  for (const i of [4, 5]) await advanceJobs(s.env, s.at(i));
  await assert.rejects(ask(s.u.owner, r.id), (e) => e.code === 'already_a_review');
  // the cost of a review says nothing about the cost of a study, and the other way round
  for (const review of [false, true]) assert.equal((await estimateJob(s.env, s.u.owner, { skills: ['study', 'xlsx'], review })).runs, 1);
});

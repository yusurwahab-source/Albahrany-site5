// The first real sandbox run, prepared: it starts only after the owner's yes is recorded, once, on staging. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { advanceJobs } from '../../src/lib/exec/index.js';
import { FIRST_RUN, APPROVE_SQL } from '../../src/lib/exec/first-run.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';
import { setSetting } from '../../src/lib/settings.js';

const MIN = 60000, T0 = Date.now();
async function setup(steps, environment = 'staging') {
  const db = makeDb(), m = new Map();
  const u = await seedUsers(db);
  await setSetting(db, u.owner, 'budget.monthly_usd', 30);
  const env = { ENVIRONMENT: environment, HQ_DB: db, HQ_FILES: {
    async put(k, v) { m.set(k, new Uint8Array(v)); }, async delete(k) { m.delete(k); },
    async get(k) { const v = m.get(k); return v ? { async arrayBuffer() { return v.slice().buffer; } } : null; },
  } };
  const runtime = createMockRuntime({ steps });
  return {
    u, db, env, runtime,
    tick: (min) => advanceJobs(env, { registry: { claude_managed_agents: runtime }, now: T0 + min * MIN }),
    approve: () => db.raw.prepare(APPROVE_SQL).run(JSON.stringify({ approval: 'cmsg_yes' }), '2026-12-27T00:00:00Z'),
    enabled: () => db.raw.prepare("SELECT enabled FROM exec_runtimes WHERE name = 'claude_managed_agents'").get().enabled,
    jobs: () => db.raw.prepare('SELECT * FROM exec_jobs').all(),
    state: () => JSON.parse(db.raw.prepare("SELECT value FROM settings WHERE key = 'exec.first_run'").get().value),
  };
}
const STEPS = [{ text: 'working', usd: 0.1 }, { text: 'finished', usd: 0.2, files: [{ name: 'boq.xlsx', content: 'x' }] }];

test('nothing starts without the recorded approval, and never in production', async () => {
  const s = await setup(STEPS);
  await s.tick(0);
  assert.deepEqual([s.jobs().length, s.enabled()], [0, 0]);
  const p = await setup(STEPS, 'production');
  p.approve();
  await p.tick(0);
  assert.deepEqual([p.jobs().length, p.enabled()], [0, 0]);
});

test('after the approval the prepared job runs once, exactly as described, and the runtime is off again afterwards', async () => {
  const s = await setup(STEPS);
  s.approve();
  await s.tick(0);
  assert.equal(s.enabled(), 1);
  const { job } = s.runtime.started[0];
  assert.deepEqual([job.goal, job.network, job.budgetUsd, job.maxMinutes, job.model, job.skills.map((x) => x.name)],
    [FIRST_RUN.goal, { mode: 'none' }, 1, 15, 'claude-sonnet-5-6', ['xlsx']]);
  assert.deepEqual(job.files.map((f) => f.name), ['quantities.csv']);
  assert.match(s.runtime.started[0].contents[0], /مثال/);
  assert.equal(s.jobs()[0].owner_id, s.u.owner.id);
  for (const min of [1, 2, 3, 4, 5]) await s.tick(min);
  assert.equal(s.jobs().length, 1);
  assert.equal(s.jobs()[0].status, 'done');
  assert.equal(s.enabled(), 0);
  assert.deepEqual(s.state(), { approval: 'cmsg_yes', job: s.jobs()[0].id, over: 'done' });
  assert.throws(() => s.approve(), /UNIQUE/);                                    // the same yes cannot start it a second time
});

test('when the Worker is lost while starting, the runtime is switched off and nothing is started again', async () => {
  const s = await setup(STEPS);
  s.approve();
  s.db.raw.prepare("UPDATE settings SET value = ?, updated_at = ? WHERE key = 'exec.first_run'").run('{"approval":"cmsg_yes","over":"starting"}', new Date(T0).toISOString());
  s.db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'claude_managed_agents'");
  await s.tick(5);
  assert.equal(s.enabled(), 1);
  await s.tick(11);
  assert.deepEqual([s.enabled(), s.state().over, s.jobs().length], [0, 'lost', 0]);
});

test('a run that cannot start is not tried again, and the runtime is off', async () => {
  const s = await setup(STEPS);
  s.runtime.start = async () => { throw new Error('refused by the provider'); };
  s.approve();
  for (const min of [0, 1, 2]) await s.tick(min);
  assert.equal(s.jobs().length, 1);
  assert.equal(s.enabled(), 0);
  assert.match(s.state().error, /refused by the provider/);
});

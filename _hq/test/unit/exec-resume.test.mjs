// Long jobs that survive a failure (T-021, Test 12): saved progress, resumed from what was done. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { startJob, jobStatus, cancelJob, advanceJobs, listJobs } from '../../src/lib/exec/index.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled } from '../../src/lib/roles.js';
import { spend } from '../../src/lib/resources.js';

const T0 = Date.now();
const enc = (s) => new TextEncoder().encode(s);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

async function setup(attempts) {
  const db = makeDb();
  const u = await seedUsers(db);
  const m = new Map();
  const HQ_FILES = {
    async put(k, v) { m.set(k, new Uint8Array(v)); }, async delete(k) { m.delete(k); },
    async get(k) { const v = m.get(k); return v ? { arrayBuffer: async () => v.slice().buffer } : null; },
  };
  const runtime = createMockRuntime({ attempts });
  const env = { ENVIRONMENT: 'test', HQ_DB: db, HQ_FILES };
  await setSetting(db, u.owner, 'budget.monthly_usd', 20);
  db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  await db.prepare("INSERT INTO documents (id, title, visibility, created_at) VALUES ('d1','d1','shared','2026-01-01')").run();
  await db.prepare("INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, created_at) VALUES ('v1','d1','docs/d1','list.txt','x',4,'2026-01-01')").run();
  m.set('docs/d1', enc('list'));
  const at = (min) => ({ registry: { mock: runtime }, now: T0 + min * 60000 });
  const start = (more = {}) => startJob(env, u.owner, { goal: 'build the study', budgetUsd: 1, maxMinutes: 30, ...more }, at(0));
  // the scheduler, once a minute, with nothing kept in memory between two passes
  const pass = async (from, to) => { for (let i = from; i <= to; i++) await advanceJobs(env, at(i)); };
  const see = (id, min = 60) => jobStatus(env, u.owner, id, at(min));
  const row = (id) => db.raw.prepare('SELECT * FROM exec_jobs WHERE id = ?').get(id);
  return { db, u, env, m, runtime, at, start, pass, see, row };
}
const step = (n, more = {}) => ({ text: 'step ' + n, usd: n / 100, ...more });
const CRASH = [step(1), step(2), step(3, { files: [{ name: 'part-1.txt', content: 'first half' }] }), { text: 'lost', usd: 0.04, fail: 'sandbox lost' }];
const REST = [step(1), step(2, { files: [{ name: 'part-1.txt', content: 'first half, checked' }, { name: 'part-2.txt', content: 'second half' }] })];

test('Test 12: a 20-minute job with a failure in the middle finishes, keeps its progress and reports once', async () => {
  const long = (n) => Array.from({ length: n }, (_, i) => step(i + 1));
  const s = await setup([[...long(9), step(10, { files: [{ name: 'part-1.txt', content: 'first half' }] }), { text: 'lost', usd: 0.11, fail: 'sandbox lost' }],
    [...long(8), step(9, { files: [{ name: 'study.txt', content: 'whole' }] })]]);
  const job = await s.start();
  await s.pass(1, 11);
  const mid = await s.see(job.id, 11);
  assert.equal(mid.status, 'running');
  assert.equal(mid.attempt, 2);
  await s.pass(12, 25);
  const end = await s.see(job.id);
  assert.equal(end.status, 'done');
  assert.equal(end.error, null);
  assert.deepEqual(end.artifacts.map((a) => a.name).sort(), ['part-1.txt', 'study.txt']);
  near(end.usd, 0.2);
  near((await spend(s.db)).month, 0.2);
  assert.ok(end.progress.some((p) => p.text === 'step 10') && end.progress.some((p) => /محاولة 2 من 3/.test(p.text)));
  assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM events WHERE type = 'notice.pending'").get().n, 1);
  assert.equal(s.runtime.closed.length, 2);                        // nothing is left behind by either attempt
});

test('the next attempt gets the same files, what was finished, the notes, and only the money and time that are left', async () => {
  const s = await setup([CRASH, REST]);
  const job = await s.start({ files: [{ versionId: 'v1' }, { name: 'raw.txt', bytes: enc('raw') }], skills: ['pdf'] });
  await s.pass(1, 10);
  const [first, second] = s.runtime.started;
  assert.deepEqual(first.job.files.map((f) => f.name), ['list.txt', 'raw.txt']);
  assert.deepEqual(second.job.files.map((f) => f.name), ['list.txt', 'raw.txt', 'earlier-part-1.txt', 'earlier-notes.txt']);
  assert.deepEqual(second.contents.slice(0, 3), ['list', 'raw', 'first half']);
  assert.deepEqual(second.job.skills.map((x) => x.name), ['pdf']);
  assert.ok(second.job.goal.startsWith('build the study'));
  assert.ok(second.job.files.some((f) => f.name === 'earlier-part-1.txt'));
  // what an agent wrote after reading web pages is material: it never becomes part of the task
  assert.doesNotMatch(second.job.goal, /step 3/);
  assert.match(second.contents[second.job.files.findIndex((f) => f.name === 'earlier-notes.txt')], /step 3/);
  assert.equal([...s.m.keys()].filter((k) => k.includes('/in-')).length, 0);
  near(second.job.budgetUsd, 0.96);
  assert.ok(second.job.maxMinutes < 30 && second.job.maxMinutes > 20);
  const end = await s.see(job.id);
  assert.equal(end.goal, 'build the study');
  // the finished version of a file replaces the earlier one of the same name
  assert.deepEqual(end.artifacts.map((a) => [a.name, a.partial]), [['part-1.txt', false], ['part-2.txt', false]]);
  assert.deepEqual(s.db.raw.prepare('SELECT name, attempt FROM exec_job_files WHERE job_id = ? ORDER BY seq').all(job.id).map((r) => [r.name, r.attempt]), [['list.txt', 1], ['raw.txt', 1], ['earlier-part-1.txt', 2], ['earlier-notes.txt', 2]]);
  assert.ok(![...s.m.keys()].some((k) => k.includes('/in-')));      // our temporary copy of the raw file is gone
});

test('it gives up after three attempts, says why, and keeps what there is', async () => {
  const s = await setup([CRASH]);
  const job = await s.start();
  await s.pass(1, 29);
  const end = await s.see(job.id);
  assert.equal(s.runtime.started.length, 3);
  assert.equal(end.status, 'failed');
  assert.match(end.error, /sandbox lost/);
  near(end.usd, 0.12);
  assert.deepEqual(end.artifacts.map((a) => [a.name, a.partial]), [['part-1.txt', true]]);
});

test('no new attempt without money, time or a known cost', async () => {
  for (const [last, more, usd] of [[{ usd: 0.95 }, {}, 0.95], [{ usd: 0.04 }, { maxMinutes: 5 }, 0.04], [{ usd: null }, {}, 1]]) {
    const s = await setup([[step(1), step(2), step(3), { text: 'x', fail: 'lost', ...last }]]);
    const job = await s.start(more);
    await s.pass(1, 12);
    const end = await s.see(job.id);
    assert.equal(s.runtime.started.length, 1);
    assert.equal(end.status, 'failed');
    near(end.usd, usd);
  }
});

test('cancelling or switching heavy work off while it waits for the next attempt ends it', async () => {
  for (const [reason, act] of [['cancelled', (s, id) => cancelJob(s.env, s.u.owner, id, s.at(4.1))], ['switched_off', (s) => setSetting(s.db, s.u.owner, 'feature.heavy_tasks', false)]]) {
    const s = await setup([CRASH, REST]);
    const job = await s.start();
    await s.pass(1, 4);
    assert.equal(s.row(job.id).ref, null);
    await act(s, job.id);
    await s.pass(5, 8);
    const end = await s.see(job.id);
    assert.deepEqual([end.status, end.stopReason, s.runtime.started.length], ['stopped', reason, 1]);
    assert.equal(end.artifacts.length, 1);
  }
});

test('a next attempt that cannot start is tried again later; one that never reported back is not repeated', async () => {
  const s = await setup([CRASH, REST]);
  const job = await s.start();
  const start = s.runtime.start;
  await s.pass(1, 4);
  s.runtime.start = async () => { throw new Error('busy'); };
  await s.pass(5, 5);
  s.runtime.start = start;
  await s.pass(6, 20);
  assert.equal((await s.see(job.id)).status, 'done');
  assert.equal(s.row(job.id).attempt, 3);

  const t = await setup([CRASH, REST]);
  const lost = await t.start();
  await t.pass(1, 4);
  t.db.raw.prepare('UPDATE exec_jobs SET starting_at = ? WHERE id = ?').run(new Date(T0 + 5 * 60000).toISOString(), lost.id);
  await t.pass(6, 14);
  assert.equal(t.runtime.started.length, 1);
  await t.pass(15, 16);
  const end = await t.see(lost.id);
  assert.equal(end.status, 'failed');
  near(end.usd, 1);                                                 // it may be running and spending: book the limit
});

test('a file the person may no longer read, or a person who left, stops the next attempt', async () => {
  for (const sql of ["UPDATE documents SET visibility = 'private', owner_id = 'usr_staff' WHERE id = 'd1'", "UPDATE users SET active = 0 WHERE id = 'usr_owner'", "UPDATE exec_runtimes SET enabled = 0"]) {
    const s = await setup([CRASH, REST]);
    const job = await s.start({ files: [{ versionId: 'v1' }] });
    await s.pass(1, 4);
    s.db.raw.exec(sql);
    await s.pass(5, 12);
    assert.equal(s.row(job.id).status, 'failed');
    assert.equal(s.runtime.started.length, 1);
  }
});

test('files that could not be saved are not thrown away by a new attempt', async () => {
  const s = await setup([CRASH, REST]);
  const job = await s.start();
  const get = s.runtime.artifacts;
  s.runtime.artifacts = async () => { throw new Error('storage down'); };
  await s.pass(1, 6);
  s.runtime.artifacts = get;
  await s.pass(7, 14);
  assert.equal((await s.see(job.id)).status, 'done');
  assert.equal(s.runtime.closed.length, 1);                        // the first sandbox is kept, with its files
});

test('a failed clean-up of an earlier attempt is retried', async () => {
  const s = await setup([CRASH, REST]);
  const job = await s.start();
  const close = s.runtime.close;
  s.runtime.close = async () => { throw new Error('later'); };
  await s.pass(1, 5);
  s.runtime.close = close;
  await s.pass(6, 12);
  assert.equal((await s.see(job.id)).status, 'done');
  assert.equal(new Set(s.runtime.closed).size, 2);
});

test('a role that is switched off starts no job, and its running job stops', async () => {
  const s = await setup([[step(1), step(2, { repeat: true })]]);
  const job = await s.start({ role: 'quotation_specialist' });
  assert.equal(job.role, 'quotation_specialist');
  await s.pass(1, 2);
  await setRoleEnabled(s.db, s.u.owner, 'quotation_specialist', false);
  await s.pass(3, 4);
  const end = await s.see(job.id);
  assert.deepEqual([end.status, end.stopReason], ['stopped', 'switched_off']);
  await assert.rejects(s.start({ role: 'quotation_specialist' }), { code: 'role_disabled' });
  await assert.rejects(s.start({ role: 'nobody' }), { code: 'bad_request' });
  await setSetting(s.db, s.u.owner, 'feature.marketing_agent', false);
  await assert.rejects(s.start({ role: 'marketing_agent' }), { code: 'role_disabled' });
  assert.equal((await s.start()).role, null);
});

test('the list shows the last line of progress and the attempt', async () => {
  const s = await setup([CRASH, REST]);
  await s.start();
  await s.pass(1, 2);
  const [j] = await listJobs(s.env, s.u.owner);
  assert.deepEqual([j.lastProgress, j.attempt], ['step 2', 1]);
});

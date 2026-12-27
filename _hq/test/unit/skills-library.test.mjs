// Skills library: loading by name, who may be loaded, and how a heavy job receives them. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { makeDb, seedUsers } from '../helpers.mjs';
import { listSkills, loadSkills } from '../../src/lib/skills/index.js';
import { skillsLibrary, lastCheck } from '../../src/lib/skills/about.js';
import { PACKAGES } from '../../src/lib/skills/packages.js';
import { SKILLS, pack, files } from '../../skills/build.mjs';
import { startJob } from '../../src/lib/exec/index.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';
import { createManagedAgents } from '../../src/lib/exec/managed-agents.js';
import { setSetting } from '../../src/lib/settings.js';
import { routes } from '../../src/api/execution.js';

async function setup(environment = 'test') {
  const db = makeDb();
  const u = await seedUsers(db);
  await setSetting(db, u.owner, 'budget.monthly_usd', 20);
  db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  const runtime = createMockRuntime({ steps: [{ text: 'ok', usd: 0.1 }] });
  return { db, u, env: { ENVIRONMENT: environment, HQ_DB: db }, runtime, registry: { mock: runtime } };
}
const JOB = { goal: 'write a synthetic letter', budgetUsd: 1, maxMinutes: 10 };

test('the packed skills match the files in skills/ (run node skills/build.mjs after a change)', () => {
  assert.deepEqual(Object.keys(PACKAGES), Object.keys(SKILLS));
  for (const name of Object.keys(SKILLS)) {
    const p = pack(name);
    assert.equal(PACKAGES[name].sha256, p.sha256, name);
    assert.equal(PACKAGES[name].version, SKILLS[name].version, name);
    assert.ok(gunzipSync(Buffer.from(PACKAGES[name].tgz, 'base64')).equals(p.tar), name);
  }
});

test('every skill carries its set-up and matches its record; an adapted one its licence, notice and pinned source', async () => {
  const { db } = await setup();
  for (const name of Object.keys(SKILLS)) {
    const f = files(name);
    for (const need of ['SKILL.md', 'setup.sh']) assert.ok(f.has(`${name}/${need}`), name + ' ' + need);
    const row = db.raw.prepare('SELECT * FROM skills WHERE name = ?').get(name);
    if (row.class === 'adapted') {
      assert.match(row.source_commit, /^[0-9a-f]{40}$/);
      assert.ok(f.has(`${name}/LICENSE.txt`), name);
      assert.ok(f.get(`${name}/NOTICE.md`).toString().includes(row.source_commit), name);
      assert.equal(row.license, 'Apache-2.0');
    } else assert.equal(row.class, 'custom');
    assert.equal(row.status, 'experimental');        // approved only after a run in the real sandbox and the owner's yes
    const front = f.get(`${name}/SKILL.md`).toString();
    assert.ok(front.includes(`name: ${name}\n`) && front.includes(`description: ${row.description}\n`), name + ': description differs from its record');
    assert.ok(db.raw.prepare('SELECT 1 FROM skill_versions WHERE skill = ? AND version = ?').get(name, SKILLS[name].version), name + ' version row');
  }
});

test('the vendored wheel is the one whose hash the notice records', () => {
  const wheel = 'defusedxml-0.7.1-py2.py3-none-any.whl';
  const f = files('docx');
  const sha = createHash('sha256').update(f.get('docx/vendor/' + wheel)).digest('hex');
  for (const name of ['docx', 'xlsx', 'pptx', 'pdf']) assert.ok(files(name).get(`${name}/NOTICE.md`).toString().includes(sha), name);
});

test('the list has one short line per skill and never the skill itself', async () => {
  const s = await setup();
  const list = await listSkills(s.env);
  assert.deepEqual(list.map((x) => x.name), ['company_docs', 'docx', 'pdf', 'pptx', 'research', 'study', 'xlsx']);
  for (const x of list) { assert.deepEqual(Object.keys(x), ['name', 'description', 'status']); assert.ok(x.description.length < 260); }
});

test('only the named skills are loaded, each once', async () => {
  const s = await setup();
  const got = await loadSkills(s.env, ['xlsx', 'xlsx']);
  assert.deepEqual(got.map((x) => [x.name, x.version]), [['xlsx', 1]]);
  assert.match(got[0].instructions, /\{package\}/);
  assert.equal(gunzipSync(await got[0].file.read()).toString('latin1', 0, 4), 'xlsx');
  assert.deepEqual(await loadSkills(s.env, []), []);
});

test('unknown, retired, switched-off and too many skills are refused', async () => {
  const s = await setup();
  await assert.rejects(loadSkills(s.env, ['nope']), { code: 'unknown_skill' });
  await assert.rejects(loadSkills(s.env, ['docx', 'pdf', 'pptx', 'research', 'study', 'xlsx']), { code: 'bad_request' });
  await assert.rejects(loadSkills(s.env, 'docx'), { code: 'bad_request' });
  await setSetting(s.db, s.u.owner, 'feature.skill_pdf', false);
  await assert.rejects(loadSkills(s.env, ['pdf']), { code: 'skill_off' });
  s.db.raw.exec("UPDATE skills SET status = 'retired' WHERE name = 'docx'");
  await assert.rejects(loadSkills(s.env, ['docx']), { code: 'unknown_skill' });
  assert.deepEqual((await listSkills(s.env)).map((x) => x.name), ['company_docs', 'pptx', 'research', 'study', 'xlsx']);
});

test('production uses approved skills only', async () => {
  const s = await setup('production');
  assert.deepEqual(await listSkills(s.env), []);
  await assert.rejects(loadSkills(s.env, ['docx']), { code: 'skill_not_approved' });
  s.db.raw.exec("UPDATE skills SET status = 'approved' WHERE name = 'docx'");
  assert.equal((await loadSkills(s.env, ['docx'])).length, 1);
});

test('a job gets the skills it names, keeps its goal unchanged and records the versions', async () => {
  const s = await setup();
  const job = await startJob(s.env, s.u.owner, { ...JOB, skills: ['docx'] }, { registry: s.registry });
  assert.deepEqual(job.skills, [{ name: 'docx', version: 1 }]);
  const sent = s.runtime.started[0].job;
  assert.equal(sent.goal, JOB.goal);
  assert.deepEqual(sent.files, []);
  assert.deepEqual(sent.skills.map((x) => x.name), ['docx']);
  const plain = await startJob(s.env, s.u.owner, JOB, { registry: s.registry });
  assert.deepEqual(plain.skills, []);
});

test('a refused skill stops the job before anything is recorded or sent', async () => {
  const s = await setup();
  await setSetting(s.db, s.u.owner, 'feature.skill_docx', false);
  await assert.rejects(startJob(s.env, s.u.owner, { ...JOB, skills: ['docx'] }, { registry: s.registry }), { code: 'skill_off' });
  assert.equal(s.runtime.started.length, 0);
  assert.equal(s.db.raw.prepare('SELECT COUNT(*) n FROM exec_jobs').get().n, 0);
});

test('skills can be named over HTTP', async () => {
  const s = await setup();
  const post = routes(s.registry).find((r) => r.method === 'POST' && r.pattern.test('/api/jobs'));
  const res = await post.handler(new Request('https://hq.test/api/jobs', { method: 'POST', body: JSON.stringify({ ...JOB, skills: ['pdf'] }) }), s.env, s.u.owner);
  assert.equal(res.status, 201);
  assert.deepEqual((await res.json()).skills, [{ name: 'pdf', version: 1 }]);
});

test('Managed Agents mounts the package and tells the agent where it is', async () => {
  const s = await setup();
  const uploads = [];
  let session;
  const id = (x) => async () => ({ id: x });
  const client = { beta: {
    agents: { create: id('agt') }, environments: { create: id('env') },
    files: { upload: async (b) => { uploads.push(b); return { id: 'file_' + uploads.length }; }, delete: async () => {} },
    sessions: { create: async (b) => { session = b; return { id: 'ses' }; } },
  } };
  const runtime = createManagedAgents({ makeClient: async () => client });
  const ref = await runtime.start({ id: 'job_12345678', ...JOB, network: { mode: 'none' }, model: 'm', files: [], skills: await loadSkills(s.env, ['docx']) },
    { secrets: {}, refs: { get: async () => null, set: async () => {} } });
  assert.deepEqual(ref.inputs, ['file_1']);              // so it is removed with the other uploads
  assert.equal(uploads[0].file.name, 'skill-docx.tgz');
  assert.deepEqual(session.resources, [{ type: 'file', file_id: 'file_1', mount_path: '/skill-docx.tgz' }]);
  const text = session.initial_events[0].content[0].text;
  assert.ok(text.startsWith(JOB.goal));
  assert.match(text, /\/mnt\/session\/uploads\/skill-docx\.tgz/);
  assert.ok(!text.includes('{package}'));
});

test('the library page has a full Arabic entry for every skill, and counts real runs instead of claiming them', async () => {
  const db = makeDb();
  const u = await seedUsers(db);
  const add = (id, runtime, status) => db.raw.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, visibility, network, budget_usd, deadline_at, created_at, skills)
      VALUES (?, 'usr_owner', 'g', ?, ?, 'm', 'shared', '{"mode":"none"}', 1, 'x', 'x', '[{"name":"docx","version":1}]')`).run(id, status, runtime);
  add('j1', 'mock', 'done'); add('j2', 'claude_managed_agents', 'failed'); add('j3', 'claude_managed_agents', 'done');
  const list = await skillsLibrary({ HQ_DB: db }, u.staff);
  assert.deepEqual(list.map((x) => x.name).sort(), Object.keys(SKILLS).sort());
  for (const x of list) for (const k of ['title', 'does', 'tested', 'notTested']) assert.match(x[k], /[\u0600-\u06ff]/, x.name + ' ' + k);
  for (const x of list) { assert.match(x.lastCheck.at, /^\d{4}-\d\d-\d\d$/); assert.ok(x.lastCheck.checks.length); assert.equal(x.lastCheck.sha256, undefined); }
  assert.equal(lastCheck('docx', { docx: { sha256: 'of an older package', at: '2026-01-01', checks: ['x'] } }), null);      // a check of an older package says nothing about this one
  assert.equal(lastCheck('docx', {}), null);
  assert.deepEqual(list.filter((x) => x.realRuns).map((x) => [x.name, x.realRuns]), [['docx', 1]]);
});

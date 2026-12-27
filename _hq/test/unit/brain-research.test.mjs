// T-022, the brain's part: a research job needs the internet, says what it may cost, and says which switch is off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { startJob, estimateJob } from '../../src/lib/exec/index.js';
import { setSetting } from '../../src/lib/settings.js';

/** A model that plays back a script. Each step is an object (sent as JSON), text, or a function of the request. */
function scripted(...steps) {
  const calls = [];
  const complete = async (req) => {
    calls.push(req);
    let s = steps[calls.length - 1];
    if (s === undefined) throw new Error('script ended');
    if (typeof s === 'function') s = s(req);
    if (s instanceof Error) throw s;
    return { text: typeof s === 'string' ? s : JSON.stringify(s), inputTokens: 100, outputTokens: 20 };
  };
  return { registry: { anthropic: { complete }, workers_ai: { complete } }, calls };
}
const lastContent = (req) => req.messages[req.messages.length - 1].content;

const study = 'ادرس سوق المبردات بالكامل';
async function setup() {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db }, started = [];
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const jobs = { startJob: async (e, user, input) => { started.push(input); return { id: 'job_1' }; }, listJobs: async () => [], estimateJob };
  const ask = (args, { text = study, after = { reply: 'أحتاج موافقتك.', basis: 'chat' } } = {}) => handleMessage(env, u.owner, { text }, { jobs, ...scripted({ tool: 'start_heavy_job', args: { goal: 'دراسة سوق المبردات', ...args } }, after) });
  const yes = (r, j = jobs) => handleMessage(env, u.owner, { conversationId: r.conversationId, text: 'نعم' }, { jobs: j });
  return { db, u, env, started, jobs, ask, yes };
}
const done = (db, id, usd, skills) => db.prepare("INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, network, budget_usd, usd, cost_known, skills, deadline_at, created_at, finished_at) VALUES (?, 'usr_owner', 'x', 'done', (SELECT name FROM exec_runtimes LIMIT 1), 'm', '{}', 2, ?, 1, ?, '2026-12-27', '2026-12-27', '2026-12-27')").bind(id, usd, JSON.stringify(skills.map((name) => ({ name, version: 1 })))).run();

test('a research job gets the internet also when the model forgets it, and shows what earlier ones cost', async () => {
  const { db, u, started, ask, yes } = await setup();
  await setSetting(db, u.owner, 'feature.deep_research', true);
  let r = await ask({ skills: ['research'] });
  assert.match(r.reply, /ويا بحث بالإنترنت/); assert.match(r.reply, /ما عندي قياس سابق/);
  await yes(r); assert.equal(started[0].network, 'open'); assert.ok(!('estimate' in started[0]));
  await done(db, 'a', 0.4, ['research']); await done(db, 'b', 1.25, ['research']); await done(db, 'c', 9, ['docx']);
  r = await ask({ skills: ['research'] }); assert.match(r.reply, /المشابهة قبل كلفت من 0\.40 إلى 1\.25 دولار/);
});

test('research that is switched off is not offered for a yes: the model is told which switch to name', async () => {
  const { db, u, ask } = await setup();
  const refused = (re) => (q) => { assert.match(lastContent(q), re); return { reply: 'ما بديت.', basis: 'chat' }; };
  assert.equal((await ask({ skills: ['research'] }, { after: refused(/شغل البحث المعمق/) })).pending.length, 0);
  await setSetting(db, u.owner, 'feature.deep_research', true); await setSetting(db, u.owner, 'feature.internet_research', false);
  assert.equal((await ask({ skills: ['research'] }, { after: refused(/شغل البحث بالإنترنت/) })).pending.length, 0);
});

test('"our files only" is kept: no job of that request gets the internet', async () => {
  const { db, u, ask } = await setup();
  await setSetting(db, u.owner, 'feature.deep_research', true);
  for (const args of [{ skills: ['research'] }, { network: 'open' }]) {
    const r = await ask(args, { text: study + '، ملفاتنا فقط', after: (q) => { assert.match(lastContent(q), /ERROR .*without the internet/); return { reply: 'ما بديت.', basis: 'chat' }; } });
    assert.equal(r.pending.length, 0);
  }
});

test('switched off between the question and the yes: the refusal is in Arabic and names the switch', async () => {
  const { db, u, jobs, ask, yes } = await setup();
  await setSetting(db, u.owner, 'feature.deep_research', true);
  const r = await ask({ skills: ['research'] });
  await setSetting(db, u.owner, 'feature.deep_research', false);
  const no = await yes(r, { ...jobs, startJob });
  assert.match(no.reply, /البحث المعمق متوقف.*شغل البحث المعمق/); assert.doesNotMatch(no.reply, /switched off/);
});

test('company files and an open internet are never in one job: said in Arabic before a yes is asked for', async () => {
  const { db, u, env, jobs, started, yes } = await setup();
  await setSetting(db, u.owner, 'feature.deep_research', true);
  const documents = { searchDocuments: async () => [{ versionId: 'ver_1', fileName: 'boq.xlsx', title: 'boq', text: 'chiller', visibility: 'shared' }] };
  const run = (args, after) => handleMessage(env, u.owner, { text: study }, { jobs, documents, ...scripted({ tool: 'search_documents', args: { query: 'chiller' } }, { tool: 'start_heavy_job', args: { goal: 'دراسة', files: ['ver_1'], ...args } }, after) });
  for (const args of [{ network: 'open' }, { skills: ['research'] }]) {
    const r = await run(args, (q) => { assert.match(lastContent(q), /ERROR .*ملفات الشركة ما تنفتح بمهمة عدها إنترنت مفتوح/); return { reply: 'ما بديت.', basis: 'chat' }; });
    assert.equal(r.pending.length, 0);
  }
  const r = await run({}, { reply: 'أحتاج موافقتك.', basis: 'chat' });
  assert.equal(r.pending.length, 1); await yes(r); assert.equal(started[0].network, 'none');
});

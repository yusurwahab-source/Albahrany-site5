// Research jobs (T-022): what comes back from the sandbox is checked again here, against the pages themselves. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { startJob, advanceJobs, estimateJob } from '../../src/lib/exec/index.js';
import { createMockRuntime } from '../../src/lib/exec/mock.js';
import { problems, contains, pageText, webAddress } from '../../src/lib/research/record.js';
import { checkResearch, listResearch, getResearch } from '../../src/lib/research/index.js';
import { routes } from '../../src/api/execution.js';
import { setSetting } from '../../src/lib/settings.js';
import { RECORD, BROKEN, broken, PAGES } from './research.fixtures.mjs';

const T0 = Date.now();
async function setup({ record = RECORD, pages = PAGES, name = 'research.json' } = {}) {
  const db = makeDb();
  const u = await seedUsers(db);
  const m = new Map();
  const HQ_FILES = {
    async put(k, v) { m.set(k, new Uint8Array(v)); }, async delete(k) { m.delete(k); },
    async get(k) { const v = m.get(k); return v ? { arrayBuffer: async () => v.slice().buffer } : null; },
  };
  const content = typeof record === 'string' ? record : JSON.stringify(record);
  const runtime = createMockRuntime({ steps: [{ text: 'done', usd: 0.4, files: [{ name, content }] }] });
  const env = { ENVIRONMENT: 'test', HQ_DB: db, HQ_FILES };
  await setSetting(db, u.owner, 'budget.monthly_usd', 30);
  await setSetting(db, u.owner, 'feature.deep_research', true);
  db.raw.exec("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'");
  const opts = { registry: { mock: runtime }, now: T0 };
  const asked = [];
  const fetcher = async (url, init) => {
    asked.push({ url: String(url), init });
    const p = pages[String(url)];
    if (p === undefined) throw new Error('unreachable');
    return typeof p === 'string' ? new Response(p, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }) : p();
  };
  const start = (more = {}) => startJob(env, u.owner, { goal: 'research it', budgetUsd: 2, network: 'open', skills: ['research'], ...more }, opts);
  const pass = () => checkResearch(env, { fetcher });
  const run = async (more) => { const j = await start(more); await advanceJobs(env, { ...opts, now: T0 + 60000 }); await pass(); return getResearch(env, u.owner, j.id); };
  return { db, u, env, m, start, run, pass, asked, runtime, opts };
}

test('the record rules are the same here as in the sandbox', () => {
  assert.deepEqual(problems(RECORD), []);
  for (const [what, change, names] of BROKEN) {
    const p = problems(broken(change));
    assert.ok(p.length && p.join('\n').includes(names), what + ': ' + p);
  }
  for (const odd of [null, [], 'text', { statements: [null], sources: [7] }]) assert.ok(problems(odd).length);
});

test('a quote is found through markup, entities and Arabic marks, and a figure is never cut short', () => {
  const text = pageText(PAGES['https://maker.example.com/sheet']);
  assert.equal(contains(text, 'a declared COP of 5.2 at 35 °C ambient'), true);
  assert.equal(contains(text, 'a declared COP of 9.9'), false);              // it stands in a script, not on the page
  assert.equal(contains('the capacity of it is 50 kW', 'the capacity of it is 5'), false);
  assert.equal(contains('the lowest value was 15 °C there', 'the lowest value was -15 °C'), false);
  assert.equal(contains('إنَّ الكفاءة العالية ٥٫٢ عند التشغيل', 'إن الكفاءة العالية 5.2'), true);
});

test('only public web addresses are opened', () => {
  for (const ok of ['https://a.example.com/x?y=1', 'http://example.org/']) assert.equal(webAddress(ok), true, ok);
  for (const no of ['ftp://a.example.com', 'http://localhost/', 'http://10.0.0.1/', 'http://[::1]/', 'http://2130706433/', 'https://u:p@example.com/', 'https://example.com:8443/', 'x', null]) assert.equal(webAddress(no), false, String(no));
});

test('a finished research job is checked against its sources', async () => {
  const s = await setup();
  const r = await s.run();
  assert.equal(r.state, 'checked');
  assert.deepEqual(r.counts, { facts: 2, quoteFound: 2, notConfirmed: 0, unchecked: 0, inferences: 1, assumptions: 1, sources: 2 });
  assert.deepEqual(r.sources.map((x) => [x.id, x.published, x.accessed, x.check]), [['S1', '2025-03', '2026-12-20', 'opened'], ['S2', null, '2026-12-20', 'opened']]);
  assert.equal(r.statements[2].check, undefined);                            // an inference is not presented as checked
  assert.equal(s.db.raw.prepare("SELECT COUNT(*) n FROM events WHERE type = 'research.checked'").get().n, 1);
  await s.pass();
  assert.equal(s.asked.length, 2);                                           // once
  for (const a of s.asked) assert.doesNotMatch(JSON.stringify(a.init), /bahrany/i);
});

test('the record of a full study is checked in the same way', async () => {
  const s = await setup();
  assert.equal((await s.run({ skills: ['study', 'xlsx', 'pptx'] })).counts.quoteFound, 2);
  await assert.rejects(s.start({ skills: ['study'], network: 'none' }), /internet/);
});

test('a quote the page does not contain is reported, and an unreachable page is not called wrong', async () => {
  const s = await setup({ pages: { 'https://maker.example.com/sheet': '<p>a declared COP of 4.1 at 35 °C ambient</p>' } });
  const r = await s.run();
  assert.deepEqual(r.statements.slice(0, 2).map((x) => x.check), ['not_confirmed', 'unchecked']);
  assert.deepEqual(r.sources.map((x) => x.check), ['opened', 'not_opened']);
  assert.equal(r.counts.quoteFound, 0);
});

test('a PDF or an error page confirms nothing and refutes nothing', async () => {
  const s = await setup({ pages: {
    'https://maker.example.com/sheet': () => new Response('%PDF', { headers: { 'Content-Type': 'application/pdf' } }),
    'https://climate.example.org/note': () => new Response('blocked', { status: 403, headers: { 'Content-Type': 'text/html' } }),
  } });
  const r = await s.run();
  assert.deepEqual(r.sources.map((x) => x.check), ['unreadable', 'not_opened']);
  assert.equal(r.counts.unchecked, 2);
});

test('a redirect is followed only to a public address', async () => {
  const to = (url) => () => new Response(null, { status: 302, headers: { Location: url } });
  const s = await setup({ pages: { ...PAGES, 'https://maker.example.com/sheet': to('/moved'), 'https://maker.example.com/moved': PAGES['https://maker.example.com/sheet'], 'https://climate.example.org/note': to('http://127.0.0.1/admin') } });
  const r = await s.run();
  assert.deepEqual(r.sources.map((x) => x.check), ['opened', 'not_opened']);
  assert.ok(!s.asked.some((a) => a.url.includes('127.0.0.1')));
});

test('a record that breaks the rules is kept with its problems and opens nothing', async () => {
  const s = await setup({ record: broken(BROKEN[0][1]) });
  const r = await s.run();
  assert.equal(r.state, 'invalid');
  assert.ok(r.problems.join().includes('F1'));
  assert.equal(s.asked.length, 0);
  assert.equal((await (await setup({ record: '{not json' })).run()).state, 'invalid');
  assert.match((await (await setup({ name: 'other.txt' })).run()).problems.join(), /research\.json/);
});

test('a long list of sources is checked over several passes, and an interrupted check is not repeated for ever', async () => {
  const record = structuredClone(RECORD);
  const pages = { ...PAGES };
  for (let i = 3; i <= 12; i++) {
    const url = `https://p${i}.example.com/`;
    record.sources.push({ ...RECORD.sources[0], id: 'S' + i, url });
    record.statements[0].evidence.push({ source: 'S' + i, quote: 'a declared COP of 5.2 at 35 °C ambient' });
    pages[url] = PAGES[RECORD.sources[0].url];
  }
  const s = await setup({ record, pages });
  const r = await s.run();
  assert.equal(r.state, 'checking');
  await s.pass();
  assert.equal((await getResearch(s.env, s.u.owner, r.jobId)).state, 'checked');
  // a Worker that died in the middle leaves its marks: started twice, no result
  const data = JSON.parse(s.db.raw.prepare('SELECT data FROM research_reports').get().data);
  delete data.sources[0].check; data.sources[0].tries = 2;
  s.db.raw.prepare("UPDATE research_reports SET state = 'checking', data = ?").run(JSON.stringify(data));
  const before = s.asked.length;
  await s.pass();
  const again = await getResearch(s.env, s.u.owner, r.jobId);
  assert.deepEqual([again.state, again.sources[0].check, s.asked.length], ['checked', 'not_opened', before]);
});

test('the switches are obeyed: at the start and again before pages are opened', async () => {
  const s = await setup();
  await assert.rejects(s.start({ network: 'none' }), /internet/);
  await setSetting(s.db, s.u.owner, 'feature.deep_research', false);
  await assert.rejects(s.start(), (e) => e.code === 'research_off');
  await setSetting(s.db, s.u.owner, 'feature.deep_research', true);
  const j = await s.start();
  await advanceJobs(s.env, { ...s.opts, now: T0 + 60000 });
  await setSetting(s.db, s.u.owner, 'feature.internet_research', false);
  await s.pass();
  const r = await getResearch(s.env, s.u.owner, j.id);
  assert.deepEqual([r.state, r.counts.unchecked, s.asked.length], ['unchecked', 2, 0]);
});

test('a job limited to named hosts has only those opened', async () => {
  const s = await setup();
  const r = await s.run({ network: { hosts: ['*.example.org'] } });
  assert.deepEqual(s.asked.map((a) => a.url), ['https://climate.example.org/note']);
  assert.deepEqual(r.sources.map((x) => x.check), ['not_opened', 'opened']);
});

test('research is as private as its job, in the list and by id', async () => {
  const s = await setup();
  const r = await s.run({ visibility: 'private', network: { hosts: ['*.example.org'] } });
  assert.equal((await listResearch(s.env, s.u.owner)).length, 1);
  assert.equal((await listResearch(s.env, s.u.partner)).length, 0);
  await assert.rejects(getResearch(s.env, s.u.partner, r.jobId), (e) => e.status === 404);
  const list = routes().find((x) => x.method === 'GET' && x.pattern.test('/api/research'));
  const [one] = (await (await list.handler(new Request('https://hq.test/api/research'), s.env, s.u.owner)).json()).results;
  assert.deepEqual([one.jobId, one.question, one.state], [r.jobId, RECORD.question, 'checked']);
});

test('the estimate comes from finished runs with the same skills, or says there are none', async () => {
  const s = await setup();
  assert.deepEqual(await estimateJob(s.env, s.u.owner, { skills: ['research'] }), { runs: 0, lowUsd: null, highUsd: null });
  await s.run();
  assert.deepEqual(await estimateJob(s.env, s.u.owner, { skills: ['research'] }), { runs: 1, lowUsd: 0.4, highUsd: 0.4 });
  assert.equal((await estimateJob(s.env, s.u.owner, { skills: ['docx'] })).runs, 0);
});

test('a page built to stall the check does not', () => {
  const started = Date.now();
  for (const piece of ['<script>', '<!--', '<', '<style ', '&#', '<script></scrip']) pageText(piece.repeat(200000));
  contains('a '.repeat(500000), 'a phrase that is not there at all');
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  assert.equal(contains(pageText('before <script>hidden words one two three</script > after the script ends here'), 'after the script ends'), true);
  assert.equal(contains(pageText('text <scripture>is not a script at all</scripture>'), 'is not a script at all'), true);
});

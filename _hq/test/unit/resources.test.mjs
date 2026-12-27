import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { planWork, pickModel, runModel, spend, checkBudget } from '../../src/lib/resources.js';
import { setSetting, getSetting } from '../../src/lib/settings.js';
import { saveMemory, searchMemory } from '../../src/lib/memory.js';
import { providers } from '../../src/lib/providers.js';

// the test provider answers for whichever provider name the model row carries
const registry = { anthropic: providers.mock, workers_ai: providers.mock };
const msg = (t) => [{ role: 'user', content: t }];
const count = async (db, type) => (await db.prepare('SELECT COUNT(*) n FROM events WHERE type = ?').bind(type).first()).n;

test('T15/T17: registering a project stores only and needs no AI; lookups need no AI', async () => {
  const db = makeDb();
  const p = await planWork(db, 'سجل هذا المشروع فقط');
  assert.equal(p.level, 'register_only'); assert.equal(p.needsAi, false);
  assert.deepEqual(p.tools, { internet: false, deepResearch: false, sandbox: false });
  assert.equal((await planWork(db, 'شكد صرفنا على الذكاء الاصطناعي هذا الشهر؟')).needsAi, false);
  assert.equal(await getSetting(db, 'work.default_level'), 'register_only');
});

test('T16: simple work gets the economy model, full studies the strong one, modes shift it', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  assert.equal((await planWork(db, 'انطيني فكرة سريعة عن المشروع')).tier, 'economy');
  assert.equal((await planWork(db, 'جهزلي عرض سعر')).review, 'human_approval');
  const deep = await planWork(db, 'ادرس المشروع بالكامل');
  assert.equal(deep.tier, 'strong'); assert.equal(deep.tools.sandbox, true); assert.equal(deep.tools.deepResearch, false); // deep research is opt-in
  assert.equal((await pickModel(db, 'economy')).id, 'claude-haiku-5-5');
  await setSetting(db, u.owner, 'quality.mode', 'economy');
  assert.equal((await planWork(db, 'ادرس المشروع بالكامل')).tier, 'balanced');
  await setSetting(db, u.owner, 'quality.mode', 'balanced');
  assert.equal((await planWork(db, 'خلي هذا المشروع اقتصادي بالاستهلاك وجهزلي عرض سعر')).tier, 'economy');
});

test('T24: external search is off when switched off, by setting or by instruction, per project too', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  assert.equal((await planWork(db, 'جهزلي عرض سعر')).tools.internet, true);
  assert.equal((await planWork(db, 'جهزلي عرض سعر، لا تبحث بالإنترنت، استخدم ملفاتنا فقط')).tools.internet, false);
  await setSetting(db, u.owner, 'feature.internet_research', false, { projectId: 'prj_1' });
  assert.equal((await planWork(db, 'ادرس المشروع بالكامل', { projectId: 'prj_1' })).tools.internet, false);
  assert.equal((await planWork(db, 'ادرس المشروع بالكامل', { projectId: 'prj_2' })).tools.internet, true);
  await setSetting(db, u.owner, 'feature.heavy_tasks', false);
  assert.equal((await planWork(db, 'ادرس المشروع بالكامل')).tools.sandbox, false);
});

test('T19/T20: no budget means no paid call; the monthly and task limits stop calls and keep what was spent', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  const env = { HQ_DB: db };
  const plan = await planWork(db, 'جهزلي عرض سعر');
  await assert.rejects(() => runModel(env, u.owner, { plan, messages: msg('hello') }, registry), /no_budget_set/);
  await setSetting(db, u.owner, 'budget.monthly_usd', 0.05);
  const r = await runModel(env, u.owner, { plan, messages: msg('hello'), maxTokens: 500, taskRef: 'tsk_1' }, registry);
  assert.equal(r.model, 'claude-sonnet-5-6'); assert.ok(r.usd > 0);
  assert.ok(Math.abs((await spend(db, { taskRef: 'tsk_1' })).task - r.usd) < 1e-12);
  await assert.rejects(() => runModel(env, u.owner, { plan, messages: msg('x'), maxTokens: 8000 }, registry), /monthly_budget_reached/);
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  await setSetting(db, u.owner, 'budget.task_usd', 0.001, { taskId: 'tsk_2' });
  await assert.rejects(() => runModel(env, u.owner, { plan, messages: msg('x'), taskRef: 'tsk_2' }, registry), /task_budget_reached/);
  assert.equal(await count(db, 'budget.stopped'), 3);
  await assert.rejects(() => setSetting(db, u.staff, 'budget.monthly_usd', 999), /not allowed/);   // only the owner
  await assert.rejects(() => setSetting(db, u.owner, 'security.checks', false), /not a changeable setting/);
});

test('T18: a disabled model or provider is never picked; pausing work stops calls', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  db.raw.exec("UPDATE models SET enabled = 0 WHERE id = 'claude-opus-5-6'");
  assert.equal((await pickModel(db, 'strong')).id, 'claude-sonnet-5-6');    // nearest enabled tier
  db.raw.exec("UPDATE providers SET enabled = 0 WHERE name = 'anthropic'");
  assert.equal(await pickModel(db, 'strong'), null);
  const plan = await planWork(db, 'جهزلي عرض سعر');
  await assert.rejects(() => runModel({ HQ_DB: db }, u.owner, { plan, messages: msg('x') }, registry), /no enabled provider/);
  db.raw.exec("UPDATE providers SET enabled = 1 WHERE name = 'anthropic'");
  await setSetting(db, u.owner, 'work.background_paused', true);
  await assert.rejects(() => runModel({ HQ_DB: db }, u.owner, { plan, messages: msg('x'), background: true }, registry), /paused/);
  assert.ok((await runModel({ HQ_DB: db }, u.owner, { plan, messages: msg('x') }, registry)).text);   // a live chat is still answered
});

test('T21/T22/T23: changing model or provider keeps memory, and restricted data never goes to a shared-only provider', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  await saveMemory(db, u.owner, { type: 'decision', title: 'قرار', body: 'نعتمد مورد الضواغط الحالي', approve: true });
  db.raw.exec("UPDATE providers SET enabled = 0 WHERE name = 'anthropic'; UPDATE providers SET enabled = 1 WHERE name = 'workers_ai'");
  db.raw.exec("INSERT INTO models (id, provider, tier, input_usd_mtok, output_usd_mtok) VALUES ('open-model-x', 'workers_ai', 'balanced', 0.3, 0.6)");
  assert.equal((await searchMemory(db, u.owner, 'الضواغط')).length, 1);     // memory untouched by the switch
  const plan = await planWork(db, 'جهزلي عرض سعر');
  const env = { HQ_DB: db };
  assert.equal((await runModel(env, u.owner, { plan, messages: msg('x') }, registry)).provider, 'workers_ai');
  await assert.rejects(() => runModel(env, u.owner, { plan, messages: msg('x'), visibility: 'restricted' }, registry), /no enabled provider/);
  assert.equal(await count(db, 'model.refused'), 1);
});

test('money reserved by a running heavy job cannot be used by a chat call', async () => {
  const db = makeDb(); const users = await seedUsers(db);
  await setSetting(db, users.owner, 'budget.monthly_usd', 5);
  assert.equal((await checkBudget(db, 1)).ok, true);
  await db.prepare("UPDATE exec_runtimes SET enabled = 1 WHERE name = 'mock'").run();
  await db.prepare(`INSERT INTO exec_jobs (id, owner_id, goal, status, runtime, model, network, budget_usd, usd, deadline_at, created_at)
    VALUES ('job_t', ?, 'g', 'running', 'mock', 'm', '{"mode":"none"}', 4.5, 0.5, '2099-01-01T00:00:00Z', '2026-12-26T00:00:00Z')`).bind(users.owner.id).run();
  assert.equal((await checkBudget(db, 1.5)).reason, 'monthly_budget_reached');   // 4 still reserved
  const sp = await spend(db); assert.equal(sp.spent, 0); assert.equal(sp.reserved, 4); assert.equal(sp.month, 4);
  await db.prepare("UPDATE exec_jobs SET status = 'done' WHERE id = 'job_t'").run();
  assert.equal((await checkBudget(db, 1.5)).ok, true);
});

test('the fixed start of the instructions reaches the provider for caching, and cache writes and reads are priced', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const plan = await planWork(db, 'جهزلي عرض سعر');
  let seen = null;
  const reg = { anthropic: { async complete(req) { seen = req; return { text: 'ok', inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 2000 }; } } };
  const r = await runModel({ HQ_DB: db }, u.owner, { plan, system: 'fixed part|request part', cacheChars: 11, messages: msg('x') }, reg);
  assert.equal(seen.cacheChars, 11);
  // Sonnet 5.6: 2 USD in, 10 USD out per million tokens
  assert.ok(Math.abs(r.usd - ((100 + 2000 * 1.25) * 2 + 10 * 10 + 1000 * 2 * 0.1) / 1e6) < 1e-12);
  const row = await db.prepare('SELECT input_tokens, cache_read_tokens FROM costs').first();
  assert.equal(row.input_tokens, 2100); assert.equal(row.cache_read_tokens, 1000);
});

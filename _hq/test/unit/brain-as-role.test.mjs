// "Talk to the brain in that role" (T-037): the caller names the employee, and the answer says who really did the work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { routes } from '../../src/api/chat.js';
import { listMessages } from '../../src/lib/brain/store.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled } from '../../src/lib/roles.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); const s = steps[calls.length - 1]; if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 10, outputTokens: 5 }; };
  return { registry: { anthropic: { complete }, workers_ai: { complete } }, calls };
}
const hello = { reply: 'هلا بيك', basis: 'chat' };
async function setup() {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const title = JSON.parse((await db.prepare("SELECT definition FROM roles_registry WHERE name = 'hvac_engineer'").first()).definition).title_ar;
  return { db, u, env, title };
}
const role = 'hvac_engineer';

test('the named employee does the turn with its own guide, and is named with the answer everywhere it is read', async () => {
  const s = await setup(), m = scripted(hello);
  const msg = { text: 'اكتبلي منشور عن الشركة', role, externalMessageId: 'a' };
  const r = await handleMessage(s.env, s.u.owner, msg, m);
  assert.deepEqual(r.role, { name: role, title: s.title });
  assert.match(m.calls[0].system, new RegExp(`You are working as: ${s.title}`));
  assert.deepEqual((await handleMessage(s.env, s.u.owner, msg)).role, r.role, 'the stored reply');
  const list = await listMessages(s.db, s.u.owner, r.conversationId);
  assert.deepEqual(list.map((x) => x.role), [null, r.role]);
  // for that message only
  const next = await handleMessage(s.env, s.u.owner, { conversationId: r.conversationId, text: 'هلا' }, scripted(hello));
  assert.notEqual(next.role?.name, role);
});

test('nobody is named who did not do the work', async () => {
  const s = await setup();
  assert.equal((await handleMessage(s.env, s.u.owner, { text: 'اشرحلي الدكت', role }, scripted())).role, null, 'the model failed');
  const saved = await handleMessage(s.env, s.u.owner, { text: 'سجل ملاحظة: تجربة', role });
  assert.equal(saved.role.name, 'knowledge_manager');
  assert.equal((await handleMessage(s.env, s.u.owner, { text: 'وقف التسويق', role })).role, null);
});

test('an employee who is off refuses, and an unknown name is a bad request that stores nothing', async () => {
  const s = await setup();
  await setRoleEnabled(s.db, s.u.owner, role, false);
  const m = scripted(hello), r = await handleMessage(s.env, s.u.owner, { text: 'اشرحلي الدكت', role }, m);
  assert.match(r.reply, /متوقف/); assert.equal(r.role, null); assert.equal(m.calls.length, 0);
  const n = async () => (await s.db.prepare('SELECT COUNT(*) AS n FROM messages').first()).n, before = await n();
  for (const bad of ['nobody', '', 5, {}]) await assert.rejects(handleMessage(s.env, s.u.owner, { text: 'هلا', role: bad }), (e) => e.status === 400);
  assert.equal(await n(), before);
});

test('a role gives no permission', async () => {
  const s = await setup();
  const r = await handleMessage(s.env, s.u.staff, { text: 'غير الجودة', role: 'executive_orchestrator' }, scripted({ tool: 'change_setting', args: { key: 'quality.mode', value: 'economy' } }, { reply: 'ما أكدر', basis: 'chat' }));
  assert.equal(r.pending.length, 0);
});

test('a second try keeps the employee of the first: after a cut-off, and with "try again"', async () => {
  const s = await setup(), msg = { text: 'اشرحلي الدكت', role, externalMessageId: 'b' };
  await handleMessage(s.env, s.u.owner, msg, scripted(hello));
  s.db.raw.exec("DELETE FROM messages WHERE direction = 'out'"); s.db.raw.exec("UPDATE messages SET created_at = '2020-01-01T00:00:00.000Z'");
  assert.equal((await handleMessage(s.env, s.u.owner, { ...msg, role: undefined }, scripted(hello))).role.name, role);
  const f = await handleMessage(s.env, s.u.owner, { text: 'اشرحلي الدكت', role }, scripted());
  assert.equal((await handleMessage(s.env, s.u.owner, { conversationId: f.conversationId, text: 'جرب مرة ثانية' }, scripted(hello))).role.name, role);
});

test('HTTP: the field is passed on', async () => {
  const s = await setup(), post = routes.find((r) => r.method === 'POST' && r.pattern.test('/api/chat'));
  await assert.rejects(post.handler(new Request('https://x/api/chat', { method: 'POST', body: JSON.stringify({ text: 'هلا', role: 'nobody' }) }), s.env, s.u.owner), (e) => e.status === 400);
});

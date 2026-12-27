// T-032: a taught instruction is compared with the version in use, applied only after a yes, and can be taken back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { setSetting } from '../../src/lib/settings.js';

const LINE = 'اذكر القدرة بالطن وبالكيلوواط سوا';
/** Answers by what the request contains, because the old and the new version run side by side. */
function model(answer = () => ({ reply: 'جواب', basis: 'general' })) {
  const calls = [];
  const complete = async (req) => { calls.push(req); return { text: JSON.stringify(answer(req, calls.length)), inputTokens: 10, outputTokens: 5 }; };
  return { registry: { anthropic: { complete }, workers_ai: { complete } }, calls };
}
const taught = (req) => req.system.includes(LINE);
async function setup({ budget = 50 } = {}) {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db };
  if (budget) await setSetting(db, u.owner, 'budget.monthly_usd', budget);
  const title = JSON.parse((await db.prepare("SELECT definition FROM roles_registry WHERE name = 'hvac_engineer'").first()).definition).title_ar;
  let cnv;
  const say = async (text, m = model(), user = u.owner, extra = {}) => { const r = await handleMessage(env, user, { text, ...(user === u.owner && cnv ? { conversationId: cnv } : {}), ...extra }, m); if (user === u.owner) cnv = r.conversationId; return r; };
  const versions = async () => (await db.prepare('SELECT * FROM role_instructions ORDER BY version').all()).results;
  const ask = async () => { const m = model(); await say('اشرحلي أنواع الدكت', m, u.owner, { role: 'hvac_engineer' }); return m.calls[0].system; };
  return { db, u, env, title, say, versions, ask, teach: `علم ${title}: ${LINE}` };
}

test('taught, compared with the version in use, applied after a yes, and taken back', async () => {
  const s = await setup();
  await s.say('اشرحلي الفرق بين VRF والسبلت', model(), s.u.owner, { role: 'hvac_engineer' });
  const first = model(), r1 = await s.say(s.teach, first);
  assert.ok(r1.reply.includes(LINE)); assert.equal(first.calls.length, 0, 'nothing is spent before a yes'); assert.equal(r1.pending.length, 1);
  assert.ok(!(await s.ask()).includes(LINE));

  await s.say(s.teach);
  const trial = model((req) => ({ reply: taught(req) ? 'الجواب الجديد' : 'الجواب القديم', basis: 'general' })), r2 = await s.say('نعم', trial);
  assert.equal(trial.calls.filter(taught).length, trial.calls.length / 2, 'the same requests, half with it and half without');
  assert.ok(trial.calls.some((c) => c.messages.at(-1).content.includes('VRF')), 'a request really made before');
  assert.match(r2.reply, /الجواب القديم/); assert.match(r2.reply, /الجواب الجديد/); assert.equal(r2.pending.length, 1);
  assert.equal((await s.versions()).at(-1).status, 'tested');

  await s.say('نعم');
  const v = (await s.versions()).at(-1);
  assert.equal(v.status, 'active'); assert.equal(v.decided_by, s.u.owner.id); assert.equal(JSON.parse(v.eval_result).worse, 0);
  assert.ok((await s.ask()).includes(LINE));

  assert.match((await s.say(`رجع تعليمات ${s.title}`)).reply, /رجعت/);
  assert.ok(!(await s.ask()).includes(LINE)); assert.equal((await s.versions()).at(-1).status, 'rolled_back');
});

test('a second instruction is added to the first, and taking it back leaves the first', async () => {
  const s = await setup(), second = 'ابدأ بالخلاصة';
  for (const t of [LINE, second]) { await s.say(`علم ${s.title}: ${t}`); await s.say('نعم'); await s.say('نعم'); }
  let sys = await s.ask(); assert.ok(sys.includes(LINE) && sys.includes(second));
  await s.say(`رجع تعليمات ${s.title}`);
  sys = await s.ask(); assert.ok(sys.includes(LINE) && !sys.includes(second));
});

test('a version that answers worse is not offered', async () => {
  const s = await setup(); await s.say(s.teach);
  const r = await s.say('نعم', model((req) => (taught(req) ? { reply: 'ما أعرف', basis: 'unknown' } : { reply: 'جواب', basis: 'general' })));
  assert.equal(r.pending.length, 0); assert.equal((await s.versions())[0].status, 'rejected');
  assert.ok(!(await s.ask()).includes(LINE));
});

test('a trial without one good answer proves nothing, so nothing is offered', async () => {
  const s = await setup(); await s.say(s.teach);
  const r = await s.say('نعم', model(() => ({ reply: 'ما أعرف', basis: 'unknown' })));
  assert.equal(r.pending.length, 0); assert.equal((await s.versions())[0].status, 'rejected');
});

test('"from now on, always" teaches when the owner says it, and is an ordinary message from others', async () => {
  const s = await setup(), text = `من هسه دايماً ${LINE}`;
  assert.equal((await s.say(text)).pending.length, 1);
  const m = model(); assert.doesNotMatch((await s.say(text, m, s.u.staff)).reply, /صلاحية/); assert.equal(m.calls.length, 1);
});

test('a trial that could not run approves nothing', async () => {
  const s = await setup({ budget: 0 }); await s.say(s.teach);
  const m = model(), r = await s.say('نعم', m);
  assert.equal(m.calls.length, 0); assert.equal(r.pending.length, 0); assert.match(r.reply, /ميزانية/);
  assert.equal((await s.versions())[0].status, 'rejected');
});

test('a trial changes nothing: the tools that write are not there', async () => {
  const s = await setup(); await s.say(s.teach);
  const m = model((req) => (req.messages.at(-1).content.includes('TOOL_RESULT') ? { reply: 'جواب', basis: 'general' } : { tool: 'create_task', args: { title: 'مهمة' } }));
  await s.say('نعم', m);
  assert.ok(m.calls.length); assert.ok(m.calls.every((c) => !c.system.includes('- create_task')));
  assert.equal((await s.db.prepare('SELECT COUNT(*) AS n FROM tasks').first()).n, 0);
});

test('only the owner teaches, and only in a private chat', async () => {
  const s = await setup();
  assert.match((await s.say(s.teach, model(), s.u.staff)).reply, /صلاحية/);
  const g = await handleMessage(s.env, s.u.owner, { text: s.teach, channel: 'telegram_group', externalId: 'g1' }, model());
  assert.match(g.reply, /الخاصة/); assert.equal((await s.versions()).length, 0);
});

test('an old trial cannot replace what was approved after it', async () => {
  const s = await setup(); await s.say(s.teach); await s.say('نعم');
  await s.db.prepare("INSERT INTO role_instructions (role, version, lines, status, proposed_by, created_at) VALUES ('hvac_engineer', 9, '[\"غيرها\"]', 'active', ?, 'x')").bind(s.u.owner.id).run();
  assert.match((await s.say('نعم')).reply, /تغيرت/);
  assert.equal((await s.versions()).find((v) => v.status === 'active').version, 9);
});

test('an instruction for all work reaches every employee', async () => {
  const s = await setup(); await s.say(`تعلم: ${LINE}`); await s.say('نعم'); await s.say('نعم');
  assert.ok((await s.ask()).includes(LINE));
});

test('a correction is kept with the answer it is about, and its words stay with the person', async () => {
  const s = await setup();
  await s.say('اشرحلي أنواع الدكت', model(), s.u.owner, { role: 'hvac_engineer' });
  const m = model(), r = await s.say('جوابك غلط', m);
  assert.equal(m.calls.length, 0); assert.match(r.reply, /شنو الصحيح/);
  await s.say('اشرحلي أنواع الدكت', model(), s.u.owner, { role: 'hvac_engineer' });
  const m2 = model(); await s.say('غلط، الدكت المرن مو للمسافات الطويلة', m2); assert.equal(m2.calls.length, 1, 'answered again');
  const rows = (await s.db.prepare('SELECT * FROM lessons').all()).results;
  assert.equal(rows.length, 2); assert.ok(rows.every((x) => x.kind === 'correction' && x.role === 'hvac_engineer' && x.owner_id === s.u.owner.id && x.ref));
  const mine = model(), own = await s.say('راجع أداءك', mine);
  assert.equal(mine.calls.length, 0); assert.match(own.reply, /الدكت المرن/); assert.match(own.reply, /صححتوا.*2|2.*تصحيح/);
  assert.doesNotMatch((await s.say('راجع أداءك', model(), s.u.partner)).reply, /الدكت المرن/);
});

test('a word about something else is not a correction', async () => {
  const s = await setup(); await s.say('هلا');
  await s.say('غلط بالعقد شلون نصلحه');
  assert.equal((await s.db.prepare('SELECT COUNT(*) AS n FROM lessons').first()).n, 0);
});

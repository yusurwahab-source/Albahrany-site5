// Plain questions about what is stored, answered by rule, and a question that arrives in two messages. Names are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { docx, fakeR2 } from './documents.fixtures.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { parseHoldings } from '../../src/lib/brain/control.js';
import { registerProject } from '../../src/lib/brain/store.js';

const PROJECTS = ['مجمع النخيل', 'برج الواحة', 'معمل الشمس'];
/** No budget: any answer that is not by rule says so. */
async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db, HQ_FILES: fakeR2() };
  for (const p of PROJECTS) await registerProject(db, u.owner, p);
  const at = { channel: 'telegram_private', externalId: '7' };
  const say = (text, extra = {}, who = u.owner) => handleMessage(env, who, { ...at, text, ...extra });
  let n = 0;
  const file = async (name, text, where = {}, who = u.owner) => { const key = `inbox/${who.id}/${++n}`; await env.HQ_FILES.put(key, docx([text])); return say('', { ...where, attachments: [{ r2Key: key, name, mime: 'x' }] }, who); };
  return { db, u, env, say, file };
}

test('questions about what is stored are recognised, and nothing more specific is', () => {
  const projects = PROJECTS.map((name, i) => ({ id: 'p' + i, name }));
  const parse = (t) => { const r = parseHoldings(t, projects, null); return r && [r.what, r.project?.id || null]; };
  for (const t of ['كم مشروع عدنا؟', 'شكد عدد المشاريع حاليا', 'شنو المشاريع المسجلة', 'المشاريع', 'اسماء المشاريع رجاء', 'كم مش حاليا موجود', 'كم مشروغ موجود', 'how many projects do we have?', 'كم مشروع بالشركة', 'كم مشروع في الشركة', 'كم مشروع عندنا بالشركة؟', 'شكد عدد المشاريع المسجلة عدنا', 'شنو مشاريع الشركة', 'list the projects']) assert.deepEqual(parse(t), ['projects', null], t);
  for (const t of ['كم ملف عندك', 'شكد عدد الملفات المحفوظة', 'how many files are there']) assert.deepEqual(parse(t), ['files', null], t);
  for (const t of ['شنو ملفات مشروع مجمع النخيل', 'كم ملف بمجمع النخيل', 'ملفات مجمع النخيل']) assert.deepEqual(parse(t), ['files', 'p0'], t);
  for (const t of ['شنو بالملف؟', 'كم مشروع خسرنا السنة الماضية', 'شنو المشاريع المتأخرة', 'شنو سعر مشروع مجمع النخيل', 'كم', 'مشروع', 'ملف', 'لخص ملفات مجمع النخيل', 'شنو الملفات اللي دزيتها البارحة', 'مشروع مجمع النخيل']) assert.equal(parse(t), null, t);
});

test('projects are counted and named without a model', async () => {
  const { db, say } = await setup();
  const r = await say('كم مشروع عدنا؟');
  assert.match(r.reply, /3 مشاريع/); for (const p of PROJECTS) assert.match(r.reply, new RegExp(p));
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM costs').first()).n, 0);
});

test('the question that came in two messages is answered', async () => {
  const { say } = await setup();
  await say('كم حاليا موجود');
  assert.match((await say('مشروع')).reply, /3 مشاريع/);
});

test('a second message is joined only when the first was not understood, soon after it, and by the same person', async () => {
  const { db, u, env, say } = await setup();
  await say('كم حاليا موجود');
  assert.doesNotMatch((await say('شكرا')).reply, /مشاريع/);
  await say('كم حاليا موجود');
  await db.prepare("UPDATE messages SET created_at = '2020-01-01T00:00:00.000Z'").run();
  assert.doesNotMatch((await say('مشروع')).reply, /3 مشاريع/);
  await say('كم مشروع عدنا');
  assert.doesNotMatch((await say('مشروع')).reply, /3 مشاريع/);
  const g = { channel: 'telegram_group', externalId: '-9' };
  await handleMessage(env, u.owner, { ...g, text: 'كم حاليا موجود' });
  assert.doesNotMatch((await handleMessage(env, u.staff, { ...g, text: 'مشروع' })).reply, /3 مشاريع/);
});

test('files are counted for the company and listed for a project; private ones only for their owner', async () => {
  const { u, env, say, file } = await setup();
  const shared = { channel: 'workspace', externalId: null };
  await file('schedule.docx', 'مشروع مجمع النخيل، جدول المضخات', shared);
  await file('catalogue.docx', 'Valve catalogue', shared);
  const own = await file('my-note.docx', 'Personal note');
  assert.match(own.reply, /إلك وحدك/);
  const list = await say('شنو ملفات مشروع مجمع النخيل');
  assert.match(list.reply, /schedule\.docx/); assert.doesNotMatch(list.reply, /my-note|catalogue/);
  assert.match((await say('شنو ملفات برج الواحة')).reply, /ماكو ملفات/);
  const mine = (await say('كم ملف عدنا')).reply, partner = (await handleMessage(env, u.partner, { text: 'كم ملف عدنا' })).reply;
  assert.match(mine, /3 ملفات/); assert.match(partner, /ملفين/);
  const group = await handleMessage(env, u.owner, { channel: 'telegram_group', externalId: '-9', text: 'كم ملف عدنا' });
  assert.match(group.reply, /ملفين/);
});

test('"files of this project" with no project being discussed asks which one', async () => {
  const { say } = await setup();
  assert.match((await say('كم ملف بهذا المشروع')).reply, /أي مشروع/);
});

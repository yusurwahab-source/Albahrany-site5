// T-025, Test 13: what depends on what, and what happens when an approved source changes. Names are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { linkItems, linksOf, waitingReview } from '../../src/lib/brain/depend.js';
import { runCoordination } from '../../src/lib/brain/coordination.js';
import { parseOffice } from '../../src/lib/brain/control.js';
import { registerProject } from '../../src/lib/brain/store.js';
import { recordState } from '../../src/lib/documents/index.js';
import { saveMemory, correctMemory, approveMemory } from '../../src/lib/memory.js';
import { createTask, addTaskUpdate, listTasks, runFollowUps } from '../../src/lib/tasks.js';
import { collectNotices, markNoticeRead } from '../../src/lib/channels/notices.js';
import { setSetting } from '../../src/lib/settings.js';
import { setRoleEnabled, rolesActivity } from '../../src/lib/roles.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); const s = steps[calls.length - 1]; if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
const later = (days = 0) => Date.now() + days * 864e5 + 1000;
async function setup() {
  const db = makeDb(), u = await seedUsers(db), env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  let n = 0;
  const version = async (doc, name, by = 'usr_owner') => {
    const id = `ver_${++n}`, at = new Date().toISOString();
    await db.prepare('INSERT INTO document_versions (id, document_id, r2_key, file_name, sha256, bytes, added_by, created_at) VALUES (?,?,?,?,?,1,?,?)').bind(id, doc, id, name, id, by, at).run();
    await db.prepare('UPDATE documents SET current_version_id = ? WHERE id = ?').bind(id, doc).run();
    return id;
  };
  const file = async (id, kind, { by, visibility = 'shared', projectId = null } = {}) => {
    await db.prepare('INSERT INTO documents (id, title, kind, visibility, owner_id, project_id, created_at) VALUES (?,?,?,?,?,?,?)').bind(id, id, kind, visibility, visibility === 'private' ? by || 'usr_owner' : null, projectId, new Date().toISOString()).run();
    return version(id, id + '.pdf', by);
  };
  const doc = (id) => ({ kind: 'document', id });
  const link = (item, on, user = u.owner) => linkItems(db, user, item, on);
  const run = (nowMs = later()) => runCoordination(env, nowMs);
  const waiting = async (user = u.owner) => (await waitingReview(db, user)).map((f) => f.title).sort();
  const all = async (sql) => (await db.prepare(sql).all()).results;
  /** spec <- offer <- BOQ <- contract <- a task, and a note on the spec */
  const chain = async () => {
    const r1 = await file('spec', 'spec'); await file('offer', 'our_quotation', { by: 'usr_staff' }); await file('boq', 'boq'); await file('contract', 'draft_contract', { by: 'usr_partner' }); await file('other', 'report');
    await recordState(db, u.owner, r1, { state: 'approved' });
    const t = await createTask(db, u.owner, { title: 'طلب المواد', assigneeId: u.staff.id });
    const note = await saveMemory(db, u.owner, { type: 'decision', title: 'قرار العزل', body: 'العزل حسب المواصفة', approve: true });
    await link(doc('offer'), doc('spec')); await link(doc('boq'), doc('offer')); await link(doc('contract'), doc('boq'));
    await link({ kind: 'task', id: t.id }, doc('contract')); await link({ kind: 'memory_record', id: note.id }, doc('spec'));
    return { r1, t, note };
  };
  return { db, u, env, version, file, doc, link, run, waiting, all, chain };
}

test('Test 13: a changed approved specification flags everything that depends on it, once', async () => {
  const { db, u, version, run, waiting, all, chain } = await setup();
  await chain(); await run();
  assert.deepEqual(await waiting(), []);                                  // the first approval changed nothing
  const r2 = await version('spec', 'spec-R2.pdf'); await run();
  assert.deepEqual(await waiting(), []);                                  // a new file is not an approved one
  await recordState(db, u.owner, r2, { state: 'approved' }); await run();
  assert.deepEqual(await waiting(), ['boq', 'contract', 'offer', 'طلب المواد', 'قرار العزل']);
  const tasks = (await listTasks(db, u.owner)).filter((t) => t.title.includes('spec'));
  assert.deepEqual(tasks.map((t) => t.assignee_id).sort(), ['usr_owner', 'usr_partner', 'usr_staff']);   // one each, not one per item
  const mine = tasks.find((t) => t.assignee_id === 'usr_staff');
  assert.match(mine.details, /offer/); assert.match(mine.details, /طلب المواد/); assert.doesNotMatch(mine.details, /boq\n/);
  await run(); await run();
  assert.equal((await all('SELECT id FROM review_flags')).length, 5); assert.equal((await listTasks(db, u.owner)).length, 4);
  const office = (await rolesActivity(db, u.owner)).find((r) => r.name === 'coordination_officer');
  assert.equal(office.working, false); assert.equal(office.lastEvent.outcome, 'done');
  assert.equal((await all("SELECT id FROM events WHERE type = 'role.started' AND subject_id = 'coordination_officer'")).length, 1);
  assert.equal((await all('SELECT id FROM costs')).length, 0);
});

test('receipt: the person is told, silence is followed up, and closing the task closes the review', async () => {
  const { db, u, env, version, run, waiting, chain } = await setup();
  await chain(); await recordState(db, u.owner, await version('spec', 'R2.pdf'), { state: 'approved' }); await run();
  await collectNotices(env, later());
  const notice = await db.prepare("SELECT * FROM notices WHERE user_id = 'usr_staff'").first();
  assert.match(notice.text, /spec/); assert.ok(notice.task_id);
  const offer = async () => (await waitingReview(db, u.owner)).find((f) => f.title === 'offer');
  assert.equal((await offer()).received, false);
  await markNoticeRead(db, u.staff, notice.id);
  assert.equal((await offer()).received, true);
  assert.ok((await runFollowUps(db, later(3))).some((n) => n.taskId === notice.task_id));
  await addTaskUpdate(db, u.staff, notice.task_id, { text: 'راجعتها', status: 'done' }); await run();
  assert.deepEqual(await waiting(), ['boq', 'contract', 'قرار العزل']);
  // the next change flags it again
  await recordState(db, u.owner, await version('spec', 'R3.pdf'), { state: 'approved' }); await run();
  assert.ok((await waiting()).includes('offer'));
});

test('a circle of links ends, and is refused when it is stated', async () => {
  const { db, u, version, file, doc, link, run, waiting } = await setup();
  await recordState(db, u.owner, await file('a', 'spec'), { state: 'approved' }); await file('b', 'boq'); await file('c', 'report');
  await link(doc('b'), doc('a')); await link(doc('c'), doc('b'));
  await assert.rejects(link(doc('a'), doc('c')), /circle/); await assert.rejects(link(doc('a'), doc('a')), /itself/);
  await db.prepare("INSERT INTO dependencies (id, item_kind, item_id, on_kind, on_id, created_at) VALUES ('x','document','b','document','c','2020-01-01')").run();
  await recordState(db, u.owner, await version('a', 'a2.pdf'), { state: 'approved' }); await run();
  assert.deepEqual(await waiting(), ['b', 'c']);
});

test('a corrected approved decision flags what was built on it, and the link follows the new record', async () => {
  const { db, u, file, doc, link, run, waiting } = await setup();
  const rec = await saveMemory(db, u.owner, { type: 'decision', title: 'سماكة الدكت', body: 'السماكة 1 ملم', approve: true });
  await file('offer', 'our_quotation'); await link(doc('offer'), { kind: 'memory_record', id: rec.id });
  const draft = await correctMemory(db, u.owner, rec.id, { body: 'السماكة 2 ملم' }); await run();
  assert.deepEqual(await waiting(), []);                                  // proposed, not approved
  await approveMemory(db, u.owner, draft.id); await run();
  assert.deepEqual(await waiting(), ['offer']);
  assert.equal((await linksOf(db, u.owner, doc('offer'))).depends_on[0].id, draft.id);
  await correctMemory(db, u.owner, draft.id, { body: 'السماكة 3 ملم', approve: true }); await run();
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM review_flags').first()).n, 2);
});

test('withdrawing an approval counts as a change, for what was built on that version', async () => {
  const { db, u, file, doc, link, run, waiting } = await setup();
  const v = await file('spec', 'spec'); await recordState(db, u.owner, v, { state: 'approved' });
  await file('offer', 'our_quotation'); await link(doc('offer'), doc('spec'));
  await recordState(db, u.owner, v, { state: 'approved', at: '2026-01-01' }); await run();
  assert.deepEqual(await waiting(), []);                                  // the same approval, better dated
  await recordState(db, u.owner, v, { state: 'approved', withdraw: true }); await run();
  assert.deepEqual(await waiting(), ['offer']);
});

test('private things stay private: neither the title nor the dependency reaches anyone else', async () => {
  const { db, u, version, file, doc, link, run, waiting } = await setup();
  await recordState(db, u.owner, await file('spec', 'spec'), { state: 'approved' });
  await file('mine', 'other', { visibility: 'private', by: 'usr_partner' }); await file('open', 'boq');
  await link(doc('mine'), doc('spec'), u.partner); await link(doc('open'), doc('mine'), u.partner);
  await assert.rejects(link(doc('open'), doc('mine'), u.staff), /no such/);
  await recordState(db, u.owner, await version('spec', 'R2.pdf'), { state: 'approved' }); await run();
  assert.deepEqual(await waiting(u.partner), ['mine', 'open']); assert.deepEqual(await waiting(u.owner), []);
  assert.deepEqual((await linksOf(db, u.owner, doc('spec'))).dependents, []);
  assert.deepEqual((await listTasks(db, u.owner)), []);
  const [t] = await listTasks(db, u.partner); assert.equal(t.visibility, 'private'); assert.equal(t.assignee_id, 'usr_partner');
});

test('paused work, a role that is off and a halted project wait, and nothing is lost', async () => {
  const { db, u, version, file, doc, link, run, waiting, all } = await setup();
  const p = await registerProject(db, u.owner, 'مجمع النخيل');
  await recordState(db, u.owner, await file('spec', 'spec'), { state: 'approved' }); await file('offer', 'our_quotation', { projectId: p.id }); await link(doc('offer'), doc('spec'));
  await recordState(db, u.owner, await version('spec', 'R2.pdf'), { state: 'approved' });
  await setSetting(db, u.owner, 'work.background_paused', true); await run(); assert.deepEqual(await waiting(), []);
  await setSetting(db, u.owner, 'work.background_paused', false); await setRoleEnabled(db, u.owner, 'coordination_officer', false); await run(); assert.deepEqual(await waiting(), []);
  await setRoleEnabled(db, u.owner, 'coordination_officer', true); await setSetting(db, u.owner, 'feature.automations', false, { projectId: p.id }); await run();
  assert.deepEqual(await waiting(), ['offer']); assert.equal((await all('SELECT id FROM tasks')).length, 0);   // seen when asked, no work opened
  await setSetting(db, u.owner, 'feature.automations', true, { projectId: p.id }); await run();
  assert.equal((await all('SELECT id FROM tasks')).length, 1);
});

test('two runs at once do the work once', async () => {
  const { db, u, version, run, all, chain } = await setup();
  await chain(); await recordState(db, u.owner, await version('spec', 'R2.pdf'), { state: 'approved' });
  await Promise.all([run(), run()]);
  assert.equal((await all("SELECT id FROM tasks WHERE source_ref LIKE 'review:%'")).length, 3);
});

const SUNDAY = Date.parse('2030-01-06T06:00:00Z');                       // 09:00 in Baghdad
test('the weekly internal review is off until it is switched on, runs once, and costs nothing', async () => {
  const { db, u, env, run, all } = await setup();
  await createTask(db, u.owner, { title: 'رد المورد', dueAt: '2020-02-01T00:00:00.000Z' });
  const reviews = () => all("SELECT * FROM events WHERE type = 'notice.pending' AND data LIKE '%internal_review%'");
  await run(SUNDAY); assert.equal((await reviews()).length, 0);
  const r = await handleMessage(env, u.owner, { text: 'شغل المراجعة الداخلية' }, scripted()); assert.match(r.reply, /المراجعة الداخلية: اشتغل/);
  await run(SUNDAY + 864e5); assert.equal((await reviews()).length, 0);   // Monday
  for (let i = 0; i < 3; i++) await db.prepare("INSERT INTO events (id, at, actor_kind, type, data) VALUES (?, '2030-01-05T00:00:00Z', 'system', 'brain.handled', '{\"failed\":\"provider_error\"}')").bind('e' + i).run();
  await setSetting(db, u.owner, 'feature.automations', false); await run(SUNDAY); assert.equal((await reviews()).length, 0);
  await setSetting(db, u.owner, 'feature.automations', true); await run(SUNDAY); await run(SUNDAY + 60e3);
  const got = await reviews(); assert.equal(got.length, 1); assert.equal(got[0].subject_id, 'usr_owner');
  for (const s of [/رد المورد/, /بدون شخص مسؤول/, /ما استجابت[^\n]*3|3[^\n]*ما استجابت/, /دولار/]) assert.match(JSON.parse(got[0].data).text, s);
  await run(SUNDAY + 7 * 864e5); assert.equal((await reviews()).length, 2);
  assert.equal((await all('SELECT id FROM costs')).length, 0);
  assert.match((await handleMessage(env, u.owner, { text: 'وقف المراجعة الداخلية' }, scripted())).reply, /توقف/);
});

test('in conversation: a stated link is recorded, shown, removed, and what waits is answered by rule', async () => {
  const { db, u, env, version, file, doc, run } = await setup();
  const spec = await file('spec', 'spec'), offer = await file('offer', 'our_quotation'); await recordState(db, u.owner, spec, { state: 'approved' });
  const documents = { currentVersion: async () => null, searchDocuments: async () => [{ versionId: spec, fileName: 'spec.pdf' }, { versionId: offer, fileName: 'offer.pdf' }] };
  const find = { tool: 'search_documents', args: { query: 'spec offer' } };
  let conversationId;
  const say = async (text, ...steps) => { const m = { ...scripted(...steps), documents }, r = await handleMessage(env, u.owner, { conversationId, text }, m); conversationId = r.conversationId; return { ...r, calls: m.calls }; };
  const guess = await say('العرض مبني على المواصفة', { tool: 'link_items', args: { item: offer, depends_on: spec } }, find, { tool: 'link_items', args: { item: offer, depends_on: spec } }, { reply: 'أحتاج تأكيدك.', basis: 'chat' });
  assert.match(guess.calls[1].messages.at(-1).content, /ERROR/);          // an id nobody found is refused
  assert.match(guess.reply, /أسجل إن offer\.pdf يعتمد على spec\.pdf/); assert.deepEqual((await linksOf(db, u.owner, doc('offer'))).depends_on, []);
  assert.match((await say('نعم')).reply, /تسجل: offer يعتمد على spec/);
  assert.equal((await linksOf(db, u.owner, doc('offer'))).depends_on[0].title, 'spec');
  const shown = await say('شنو يعتمد على المواصفة بالضبط لو سمحت', find, { tool: 'show_links', args: { id: spec } }, { reply: 'العرض offer يعتمد عليها.', basis: 'company', sources: [offer] });
  assert.match(shown.calls[2].messages.at(-1).content, /dependents[^]*offer/);
  await recordState(db, u.owner, await version('spec', 'R2.pdf'), { state: 'approved' }); await run();
  assert.equal(parseOffice('شنو يحتاج مراجعة؟'), 'coordination');
  assert.match((await say('شنو يحتاج مراجعة؟')).reply, /offer[^\n]*spec/);
  await say('العرض بعد ما يعتمد على المواصفة', find, { tool: 'link_items', args: { item: offer, depends_on: spec, remove: true } }, { reply: 'أحتاج تأكيدك.', basis: 'chat' }); await say('نعم');
  assert.deepEqual((await linksOf(db, u.owner, doc('offer'))).depends_on, []);
});

test('in the group only shared links are shown', async () => {
  const { db, u, env, version, file, doc, link, run } = await setup();
  await recordState(db, u.owner, await file('spec', 'spec'), { state: 'approved' }); await file('secret', 'other', { visibility: 'private' }); await file('offer', 'our_quotation');
  await link(doc('secret'), doc('spec')); await link(doc('offer'), doc('spec'));
  await recordState(db, u.owner, await version('spec', 'R2.pdf'), { state: 'approved' }); await run();
  const r = (await handleMessage(env, u.owner, { text: 'شوف التعارضات', channel: 'telegram_group', externalId: '-9' }, scripted())).reply;
  assert.match(r, /offer/); assert.doesNotMatch(r, /secret/);
});

test('a heavy job carries the digital employee whose work it is, and a role that is off refuses in Arabic', async () => {
  const { db, u, env } = await setup();
  const started = [], jobs = { startJob: async (e, user, input) => { started.push(input); return { id: 'job_1', status: 'queued' }; }, estimateJob: async () => ({ runs: 0 }), listJobs: async () => [] };
  const ask = () => handleMessage(env, u.owner, { text: 'ادرس المشروع بالتفصيل وجهز عرض سعر لزبون جديد' }, { ...scripted({ tool: 'start_heavy_job', args: { goal: 'تجهيز العرض' } }, { reply: 'أحتاج تأكيدك.', basis: 'chat' }), jobs });
  let r = await ask(); await handleMessage(env, u.owner, { conversationId: r.conversationId, text: 'نعم' }, { ...scripted(), jobs });
  assert.equal(started[0].role, 'quotation_specialist');
  r = await ask(); await setRoleEnabled(db, u.owner, 'quotation_specialist', false);
  const { startJob } = await import('../../src/lib/exec/index.js');
  const no = await handleMessage(env, u.owner, { conversationId: r.conversationId, text: 'نعم' }, { ...scripted(), jobs: { ...jobs, startJob } });
  assert.match(no.reply, /ما كدرت أسوي[^]*الموظف الرقمي متوقف/);
});

test('built on a file nobody approved: a newer one is listed when asked, and opens no work', async () => {
  const { db, u, env, version, file, doc, link, run, all } = await setup();
  await file('drawing', 'drawing'); await file('offer', 'our_quotation'); await link(doc('offer'), doc('drawing'));
  await version('drawing', 'drawing-R2.pdf'); await run();
  assert.equal((await all('SELECT id FROM tasks')).length, 0);
  assert.match((await handleMessage(env, u.owner, { text: 'شوف التعارضات' }, scripted())).reply, /نسخة أقدم \(1\):\n- offer، يعتمد على drawing/);
});

// The model's list of projects. Names, files and tasks are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { handleMessage } from '../../src/lib/brain/index.js';
import { registerProject } from '../../src/lib/brain/store.js';
import { createTask } from '../../src/lib/tasks.js';
import { setSetting } from '../../src/lib/settings.js';

function scripted(...steps) {
  const calls = [];
  const complete = async (req) => { calls.push(req); let s = steps[calls.length - 1]; if (typeof s === 'function') s = s(req); if (!s) throw new Error('script ended'); return { text: JSON.stringify(s), inputTokens: 1, outputTokens: 1 }; };
  return { registry: { anthropic: { complete } }, calls };
}
const last = (q) => q.messages[q.messages.length - 1].content;
const bye = { reply: 'تمام', basis: 'chat' };
async function setup() {
  const db = makeDb(); const u = await seedUsers(db); const env = { HQ_DB: db };
  await setSetting(db, u.owner, 'budget.monthly_usd', 50);
  const palm = await registerProject(db, u.owner, 'مجمع النخيل'), oasis = await registerProject(db, u.owner, 'برج الواحة');
  let n = 0;
  const doc = async (project, kind, visibility = 'shared', at = '2030-01-01T00:00:00.000Z') => { const i = ++n;
    await db.prepare('INSERT INTO documents (id, title, kind, project_id, visibility, owner_id, current_version_id, created_at) VALUES (?,?,?,?,?,?,?,?)').bind('d' + i, 'f' + i, kind, project.id, visibility, 'usr_owner', 'v' + i, at).run();
    await db.prepare('INSERT INTO document_versions (id, document_id, file_name, sha256, r2_key, bytes, created_at) VALUES (?,?,?,?,?,?,?)').bind('v' + i, 'd' + i, `f${i}.pdf`, 's' + i, 'k' + i, 1, at).run(); };
  await doc(palm, 'our_quotation'); await doc(palm, 'spec'); await doc(oasis, 'spec'); await doc(oasis, 'our_quotation', 'private', '2031-05-05T00:00:00.000Z');
  await createTask(db, u.owner, { title: 'متابعة', projectId: palm.id });
  /** What the tool tells the model when this person asks. */
  const list = async (who, args = {}, at = {}) => {
    let data; const m = scripted({ tool: 'list_projects', args }, (q) => { data = last(q); return bye; });
    await handleMessage(env, who, { ...at, text: 'شنو وضع المشاريع المتأخرة عدنا' }, m);
    return data.includes('ERROR') ? data : JSON.parse(data.slice(data.indexOf('{'), data.lastIndexOf('}') + 1));
  };
  return { db, u, env, palm, oasis, list };
}

test('projects come with their files by kind, open tasks and last activity, newest first', async () => {
  const { u, list } = await setup();
  const d = await list(u.owner);
  assert.equal(d.total, 2);
  const [a, b] = ['برج الواحة', 'مجمع النخيل'].map((n) => d.projects.find((p) => p.name === n));
  assert.deepEqual(a.files, { spec: 1, our_quotation: 1 }); assert.equal(a.last_activity, '2031-05-05'); assert.equal(a.open_tasks, 0);
  assert.deepEqual(b.files, { our_quotation: 1, spec: 1 }); assert.equal(b.open_tasks, 1);
  assert.equal(d.projects[0].name, 'برج الواحة');
});

test('a private file changes nobody else\'s counts, nor the group\'s', async () => {
  const { u, list } = await setup();
  for (const d of [await list(u.partner), await list(u.owner, {}, { channel: 'telegram_group', externalId: '-4' })]) {
    const a = d.projects.find((p) => p.name === 'برج الواحة');
    assert.deepEqual(a.files, { spec: 1 }); assert.notEqual(a.last_activity, '2031-05-05');
  }
});

test('"which projects have no quotation" is answered with the project as its source', async () => {
  const { u, env, oasis } = await setup();
  const m = scripted({ tool: 'list_projects', args: { without: 'our_quotation' } }, (q) => { assert.match(last(q), /برج الواحة/); assert.doesNotMatch(last(q), /مجمع النخيل/); return { reply: 'برج الواحة ما بيه عرض.', basis: 'company', sources: [oasis.id] }; });
  const r = await handleMessage(env, u.partner, { text: 'ياهي المشاريع اللي ما بيها عرض سعر؟' }, m);
  assert.match(r.reply, /برج الواحة/); assert.deepEqual(r.sources, [{ kind: 'project', id: oasis.id, title: 'برج الواحة' }]);
});

test('when every project has such a file, the answer still has sources', async () => {
  const { u, list } = await setup();
  const d = await list(u.owner, { without: 'spec' });
  assert.equal(d.total, 0); assert.equal(d.all_have_it.length, 2);
});

test('counts a person may not see are left out, and cannot be asked for', async () => {
  const { db, u, list } = await setup();
  await db.prepare("DELETE FROM permissions WHERE role = 'staff' AND action IN ('document.read','task.read')").run();
  const d = await list(u.staff);
  assert.equal(d.total, 2); for (const p of d.projects) { assert.ok(!('files' in p)); assert.ok(!('open_tasks' in p)); }
  assert.match(await list(u.staff, { without: 'spec' }), /ERROR/);
});

test('one project by name; an unknown name or kind is an error; no state is made up', async () => {
  const { u, list } = await setup();
  const d = await list(u.owner, { project: 'مجمع النخيل' });
  assert.deepEqual(d.projects.map((p) => p.name), ['مجمع النخيل']); assert.match(d.note, /no state is recorded/); assert.ok(!('state' in d.projects[0]));
  assert.match(await list(u.owner, { project: 'مشروع خيالي' }), /ERROR no registered project/);
  assert.match(await list(u.owner, { without: 'poem' }), /ERROR unknown/);
});

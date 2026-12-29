// Integration tests for a project's transactions («المعاملات»), against the real worker running locally.
// All names and numbers here are invented.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w && w.stop());

const call = async (email, path, method = 'GET', body, headers = {}) => {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json', ...headers },
  });
  return { status: r.status, body: await r.json() };
};
const folder = async (name, parent_id = null) => (await call(ADMIN, 'folders', 'POST', { name, parent_id })).body.id;
const deals = async (pid) => (await call(STAFF, 'projects/' + pid + '/deals')).body.deals;
// the id of a transaction's step that came from the suggested step `std`
const sid = async (pid, dealId, std) => (await deals(pid)).find((d) => d.id === dealId).steps.find((x) => x.std === std).id;
const rec = (email, dealId, stepId, b = {}) => call(email, 'deals/' + dealId + '/steps/' + stepId + '/record', 'PUT', b);

test('the step list comes with /me', async () => {
  const { body } = await call(STAFF, 'me');
  assert.ok(body.deal_steps.some((s) => s.key === 'our_offer' && s.label));
});

test('a new transaction starts from the suggested steps, none recorded, no stage', async () => {
  const p = await folder('مشروع تجريبي أ');
  const sub = await folder('المصعد', p);
  const suggested = (await call(STAFF, 'me')).body.deal_steps;
  const made = await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'المصعد', ref: 'T-100', folder_id: sub, owner: 'موظف تجريبي' });
  assert.equal(made.status, 201);
  const [d] = await deals(p);
  assert.equal(d.title, 'المصعد');
  assert.equal(d.ref, 'T-100');
  assert.equal(d.owner, 'موظف تجريبي');
  assert.equal(d.folder_name, 'المصعد');
  assert.equal(d.files, 0);
  assert.deepEqual(d.steps.map((x) => x.label), suggested.map((x) => x.label));
  assert.ok(d.steps.every((x) => x.recorded_at === null && x.owner === '' && x.tags === ''));
  assert.equal(d.stage, null);
  assert.equal(d.follow_up, null);
});

test('steps are recorded by people, in any order, and can be corrected or cleared', async () => {
  const p = await folder('مشروع تجريبي ب');
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'التكييف' })).body.id;
  const offer = await sid(p, id, 'our_offer'), sup = await sid(p, id, 'supplier_offer');
  assert.equal((await rec(STAFF, id, offer, { on_date: '2026-12-07', by_name: 'موظف تجريبي' })).status, 200);
  assert.equal((await rec(STAFF, id, sup, { note: 'التاريخ غير معروف' })).status, 200);
  let [d] = await deals(p);
  assert.equal(d.stage, 'عرض');
  assert.equal(d.steps.filter((x) => x.recorded_at).length, 2);
  const o = d.steps.find((x) => x.id === offer);
  assert.equal(o.on_date, '2026-12-07');
  assert.equal(o.by_name, 'موظف تجريبي');
  assert.equal(o.recorded_by, STAFF);
  assert.equal(d.steps.find((x) => x.id === sup).on_date, null);
  // a correction replaces the record
  await rec(ADMIN, id, offer, { on_date: '2026-12-08' });
  [d] = await deals(p);
  assert.equal(d.steps.find((x) => x.id === offer).on_date, '2026-12-08');
  assert.equal(d.steps.find((x) => x.id === offer).recorded_by, ADMIN);
  // clearing returns it to "not recorded"
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + offer + '/record', 'DELETE')).status, 200);
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + offer + '/record', 'DELETE')).status, 404);
  [d] = await deals(p);
  assert.equal(d.stage, 'عرض مورد');
});

test('the steps of a transaction are its own: renamed, added, moved, removed, with a responsible person and tags', async () => {
  const p = await folder('مشروع تجريبي ز');
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'صيانة' })).body.id;
  const other = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'أخرى' })).body.id;
  const first = await sid(p, id, 'request'), group = await sid(p, id, 'group_offer');
  // rename, responsible person, tags
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + first, 'PATCH', { label: 'اتصال الزبون', owner: 'سارة التجريبية', tags: 'عاجل، #متابعة' })).status, 200);
  // a new step goes to the end
  const added = await call(STAFF, 'deals/' + id + '/steps', 'POST', { label: 'زيارة الموقع', owner: 'علي التجريبي' });
  assert.equal(added.status, 201);
  // remove a suggested step this transaction does not need
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + group, 'DELETE')).status, 200);
  let d = (await deals(p)).find((x) => x.id === id);
  assert.equal(d.steps.length, 13);
  assert.deepEqual([d.steps[0].label, d.steps[0].owner, d.steps[0].tags], ['اتصال الزبون', 'سارة التجريبية', '#عاجل #متابعة']);
  assert.equal(d.steps[12].label, 'زيارة الموقع');
  assert.ok(!d.steps.some((x) => x.std === 'group_offer'));
  // move the new step up one place, twice; moving the first step up changes nothing
  await call(STAFF, 'deals/' + id + '/steps/' + added.body.id, 'PATCH', { move: 'up' });
  await call(STAFF, 'deals/' + id + '/steps/' + added.body.id, 'PATCH', { move: 'up' });
  await call(STAFF, 'deals/' + id + '/steps/' + first, 'PATCH', { move: 'up' });
  d = (await deals(p)).find((x) => x.id === id);
  assert.equal(d.steps[10].label, 'زيارة الموقع');
  assert.equal(d.steps[0].label, 'اتصال الزبون');
  // the stage carries the person's own name for the step
  await rec(STAFF, id, added.body.id, { on_date: '2026-12-20' });
  d = (await deals(p)).find((x) => x.id === id);
  assert.equal(d.stage, 'زيارة الموقع');
  // a recorded step is not removed until its record is cleared
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + added.body.id, 'DELETE')).body.error, 'recorded');
  // the other transaction keeps the suggested list untouched
  const o = (await deals(p)).find((x) => x.id === other);
  assert.equal(o.steps.length, 13);
  assert.equal(o.steps[0].label, 'استلام طلب الزبون');
  // a step belongs to its transaction only
  assert.equal((await call(STAFF, 'deals/' + other + '/steps/' + first, 'PATCH', { label: 'س' })).status, 404);
});

test('wrong input is refused', async () => {
  const p = await folder('مشروع تجريبي ج'), other = await folder('مشروع آخر');
  const sub = await folder('مجلد في مشروع آخر', other);
  assert.equal((await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: ' ' })).body.error, 'title');
  assert.equal((await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'س', folder_id: sub })).body.error, 'folder');
  assert.equal((await call(STAFF, 'projects/' + sub + '/deals', 'POST', { title: 'س' })).status, 404); // not a project
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'الحريق' })).body.id;
  const sent = await sid(p, id, 'sent');
  assert.equal((await rec(STAFF, id, 999999)).status, 404);
  assert.equal((await rec(STAFF, id, sent, { on_date: '2026-02-30' })).body.error, 'date');
  assert.equal((await call(STAFF, 'deals/' + id + '/steps', 'POST', { label: '  ' })).body.error, 'label');
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + sent, 'PATCH', { tags: '1 2 3 4 5 6' })).body.error, 'tags');
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + sent, 'PATCH', { move: 'sideways' })).body.error, 'move');
  assert.equal((await call(STAFF, 'deals/' + id, 'PATCH', { follow_up: 'soon' })).body.error, 'date');
  assert.equal((await call(STAFF, 'deals/' + id, 'PATCH', { folder_id: sub })).body.error, 'folder');
  assert.equal((await call(STAFF, 'deals/999999', 'PATCH', { title: 'س' })).status, 404);
  // no workspace header: refused as cross-site
  assert.equal((await call(STAFF, 'deals/' + id, 'PATCH', { title: 'س' }, { 'X-AB-WS': '0' })).status, 403);
  assert.equal((await fetch(w.base + '/api/workspace/projects/' + p + '/deals')).status, 401);
});

test('follow-up date, responsible person, closing and reopening', async () => {
  const p = await folder('مشروع تجريبي د');
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'المصعد' })).body.id;
  const signed = await sid(p, id, 'signed');
  await call(STAFF, 'deals/' + id, 'PATCH', { follow_up: '2027-01-15', owner: 'موظف تجريبي' });
  assert.equal((await deals(p))[0].follow_up, '2027-01-15');
  assert.equal((await deals(p))[0].owner, 'موظف تجريبي');
  await call(STAFF, 'deals/' + id, 'PATCH', { closed: true });
  let [d] = await deals(p);
  assert.ok(d.closed_at);
  assert.equal(d.closed_by, STAFF);
  assert.equal(d.follow_up, null);
  assert.equal((await rec(STAFF, id, signed)).body.error, 'closed');
  assert.equal((await call(STAFF, 'deals/' + id + '/steps', 'POST', { label: 'س' })).body.error, 'closed');
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/' + signed, 'PATCH', { label: 'س' })).body.error, 'closed');
  await call(STAFF, 'deals/' + id, 'PATCH', { closed: false });
  [d] = await deals(p);
  assert.equal(d.closed_at, null);
  assert.equal((await rec(STAFF, id, signed)).status, 200);
});

test('only the administrator deletes a transaction, and a project with transactions stays', async () => {
  const p = await folder('مشروع تجريبي هـ');
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'المصعد' })).body.id;
  await rec(STAFF, id, await sid(p, id, 'request'));
  assert.equal((await call(STAFF, 'deals/' + id, 'DELETE')).status, 403);
  assert.equal((await call(ADMIN, 'folders/' + p, 'DELETE')).body.error, 'has_deals');
  assert.equal((await call(ADMIN, 'deals/' + id, 'DELETE')).status, 200);
  assert.deepEqual(await deals(p), []);
  assert.equal((await call(ADMIN, 'folders/' + p, 'DELETE')).status, 200);
});

test('deleting the linked folder only removes the link; the export carries transactions', async () => {
  const p = await folder('مشروع تجريبي و');
  const sub = await folder('أوراق', p);
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'التكييف', folder_id: sub })).body.id;
  await rec(STAFF, id, await sid(p, id, 'request'), { on_date: '2026-12-01' });
  assert.equal((await call(STAFF, 'folders/' + sub, 'DELETE')).status, 200);
  const d = (await deals(p))[0];
  assert.equal(d.folder_id, null);
  const r = await fetch(w.base + '/api/workspace/export', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }) } });
  const m = await r.json();
  assert.ok(m.deals.some((x) => x.id === id));
  assert.ok(m.deal_steps.some((x) => x.deal_id === id && x.std === 'request' && x.on_date === '2026-12-01'));
});

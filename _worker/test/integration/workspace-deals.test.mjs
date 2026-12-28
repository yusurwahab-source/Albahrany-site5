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

test('the step list comes with /me', async () => {
  const { body } = await call(STAFF, 'me');
  assert.ok(body.deal_steps.some((s) => s.key === 'our_offer' && s.label));
});

test('a new transaction has no step recorded and no stage', async () => {
  const p = await folder('مشروع تجريبي أ');
  const sub = await folder('المصعد', p);
  const made = await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'المصعد', ref: 'T-100', folder_id: sub });
  assert.equal(made.status, 201);
  const [d] = await deals(p);
  assert.equal(d.title, 'المصعد');
  assert.equal(d.ref, 'T-100');
  assert.equal(d.folder_name, 'المصعد');
  assert.equal(d.files, 0);
  assert.deepEqual(d.steps, []);
  assert.equal(d.stage, null);
  assert.equal(d.follow_up, null);
});

test('steps are recorded by people, in any order, and can be corrected or cleared', async () => {
  const p = await folder('مشروع تجريبي ب');
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'التكييف' })).body.id;
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/our_offer', 'PUT', { on_date: '2026-12-07', by_name: 'موظف تجريبي' })).status, 200);
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/supplier_offer', 'PUT', { note: 'التاريخ غير معروف' })).status, 200);
  let [d] = await deals(p);
  assert.equal(d.stage, 'our_offer');
  assert.equal(d.steps.length, 2);
  const offer = d.steps.find((s) => s.step === 'our_offer');
  assert.equal(offer.on_date, '2026-12-07');
  assert.equal(offer.by_name, 'موظف تجريبي');
  assert.equal(offer.recorded_by, STAFF);
  assert.equal(d.steps.find((s) => s.step === 'supplier_offer').on_date, null);
  // a correction replaces the record
  await call(ADMIN, 'deals/' + id + '/steps/our_offer', 'PUT', { on_date: '2026-12-08' });
  [d] = await deals(p);
  assert.equal(d.steps.find((s) => s.step === 'our_offer').on_date, '2026-12-08');
  assert.equal(d.steps.find((s) => s.step === 'our_offer').recorded_by, ADMIN);
  // clearing returns it to "not recorded"
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/our_offer', 'DELETE')).status, 200);
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/our_offer', 'DELETE')).status, 404);
  [d] = await deals(p);
  assert.equal(d.stage, 'supplier_offer');
});

test('wrong input is refused', async () => {
  const p = await folder('مشروع تجريبي ج'), other = await folder('مشروع آخر');
  const sub = await folder('مجلد في مشروع آخر', other);
  assert.equal((await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: ' ' })).body.error, 'title');
  assert.equal((await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'س', folder_id: sub })).body.error, 'folder');
  assert.equal((await call(STAFF, 'projects/' + sub + '/deals', 'POST', { title: 'س' })).status, 404); // not a project
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'الحريق' })).body.id;
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/not_a_step', 'PUT', {})).body.error, 'step');
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/sent', 'PUT', { on_date: '2026-02-30' })).body.error, 'date');
  assert.equal((await call(STAFF, 'deals/' + id, 'PATCH', { follow_up: 'soon' })).body.error, 'date');
  assert.equal((await call(STAFF, 'deals/' + id, 'PATCH', { folder_id: sub })).body.error, 'folder');
  assert.equal((await call(STAFF, 'deals/999999', 'PATCH', { title: 'س' })).status, 404);
  // no workspace header: refused as cross-site
  assert.equal((await call(STAFF, 'deals/' + id, 'PATCH', { title: 'س' }, { 'X-AB-WS': '0' })).status, 403);
  assert.equal((await fetch(w.base + '/api/workspace/projects/' + p + '/deals')).status, 401);
});

test('follow-up date, closing and reopening', async () => {
  const p = await folder('مشروع تجريبي د');
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'المصعد' })).body.id;
  await call(STAFF, 'deals/' + id, 'PATCH', { follow_up: '2027-01-15' });
  assert.equal((await deals(p))[0].follow_up, '2027-01-15');
  await call(STAFF, 'deals/' + id, 'PATCH', { closed: true });
  let [d] = await deals(p);
  assert.ok(d.closed_at);
  assert.equal(d.closed_by, STAFF);
  assert.equal(d.follow_up, null);
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/signed', 'PUT', {})).body.error, 'closed');
  await call(STAFF, 'deals/' + id, 'PATCH', { closed: false });
  [d] = await deals(p);
  assert.equal(d.closed_at, null);
  assert.equal((await call(STAFF, 'deals/' + id + '/steps/signed', 'PUT', {})).status, 200);
});

test('only the administrator deletes a transaction, and a project with transactions stays', async () => {
  const p = await folder('مشروع تجريبي هـ');
  const id = (await call(STAFF, 'projects/' + p + '/deals', 'POST', { title: 'المصعد' })).body.id;
  await call(STAFF, 'deals/' + id + '/steps/request', 'PUT', {});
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
  await call(STAFF, 'deals/' + id + '/steps/request', 'PUT', { on_date: '2026-12-01' });
  assert.equal((await call(STAFF, 'folders/' + sub, 'DELETE')).status, 200);
  const [d] = await deals(p);
  assert.equal(d.folder_id, null);
  const r = await fetch(w.base + '/api/workspace/export', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }) } });
  const m = await r.json();
  assert.ok(m.deals.some((x) => x.id === id));
  assert.ok(m.deal_steps.some((x) => x.deal_id === id && x.step === 'request'));
});

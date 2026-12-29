// The supplier register («الموردون») against a local Worker. Invented data only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w;
before(async () => { w = await startWorker(); });
after(() => w && w.stop());

const call = async (email, path, method = 'GET', body) => {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': token({ email, aud: WS_AUD }), 'X-AB-WS': '1', 'Content-Type': 'application/json' },
  });
  return { status: r.status, body: await r.json() };
};
const folder = async (name, parent_id = null) => (await call(ADMIN, 'folders', 'POST', { name, parent_id })).body.id;

test('the lists come with /me', async () => {
  const { body } = await call(STAFF, 'me');
  assert.ok(body.suppliers.kinds.some((k) => k.key === 'offer'));
  assert.ok(body.suppliers.marks.length && body.suppliers.states.length);
});

test('staff add and edit a supplier; names are unique; only the administrator deletes', async () => {
  const made = await call(STAFF, 'suppliers', 'POST', { name: 'شركة المراوح التجريبية', supplies: 'مراوح ودكت', tags: 'تكييف تركيا', country: 'تركيا', mark: 'new' });
  assert.equal(made.status, 201);
  const id = made.body.id;
  assert.equal((await call(STAFF, 'suppliers', 'POST', { name: 'شركة المراوح التجريبية' })).status, 409);
  assert.equal((await call(STAFF, 'suppliers', 'POST', { supplies: 'x' })).status, 400);
  assert.equal((await call(STAFF, 'suppliers/' + id, 'PATCH', { city: 'إسطنبول', mark: 'good' })).status, 200);
  assert.equal((await call(STAFF, 'suppliers/' + id, 'PATCH', { mark: 'zzz' })).status, 400);
  const { supplier, log } = (await call(STAFF, 'suppliers/' + id)).body;
  assert.deepEqual([supplier.city, supplier.mark, supplier.tags, supplier.state, log.length], ['إسطنبول', 'good', '#تكييف #تركيا', 'none', 0]);
  assert.equal((await call(STAFF, 'suppliers/' + id, 'DELETE')).status, 403);
  assert.equal((await call(STAFF, 'suppliers/999999')).status, 404);
});

test('the log shows who was asked for what, and the state follows it', async () => {
  const p = await folder('مشروع موردين تجريبي');
  const sub = await folder('فرعي', p);
  const id = (await call(STAFF, 'suppliers', 'POST', { name: 'مورد السجل التجريبي' })).body.id;
  const rfq = { kind: 'rfq', subject: 'مراوح الدكت', on_date: '2026-01-10', project_id: p, note: 'أُرسل بالبريد' };
  assert.equal((await call(STAFF, 'suppliers/' + id + '/log', 'POST', rfq)).status, 201);
  assert.equal((await call(STAFF, 'suppliers/' + id + '/log', 'POST', { ...rfq, project_id: sub })).status, 400);
  assert.equal((await call(STAFF, 'suppliers/' + id + '/log', 'POST', { ...rfq, on_date: 'x' })).status, 400);
  let row = (await call(STAFF, 'suppliers')).body.suppliers.find((s) => s.id === id);
  assert.deepEqual([row.state, row.waiting, row.projects, row.requests, row.last], ['waiting', ['مراوح الدكت'], [p], 1, '2026-01-10']);
  const offer = await call(STAFF, 'suppliers/' + id + '/log', 'POST', { kind: 'offer', subject: 'مراوح الدكت', on_date: '2026-01-14', project_id: p });
  assert.equal(offer.status, 201);
  const one = (await call(STAFF, 'suppliers/' + id)).body;
  assert.equal(one.supplier.state, 'offered');
  assert.deepEqual(one.log.map((e) => [e.kind, e.project_name]), [['offer', 'مشروع موردين تجريبي'], ['rfq', 'مشروع موردين تجريبي']]);
  // removing an entry is the administrator's; the state goes back
  assert.equal((await call(STAFF, 'suppliers/' + id + '/log/' + offer.body.id, 'DELETE')).status, 403);
  assert.equal((await call(ADMIN, 'suppliers/' + id + '/log/' + offer.body.id, 'DELETE')).status, 200);
  assert.equal((await call(STAFF, 'suppliers/' + id)).body.supplier.state, 'waiting');
});

test('deleting a project keeps the log entry without the project; deleting a supplier removes its log; the export carries both', async () => {
  const p = await folder('مشروع يُحذف تجريبي');
  const id = (await call(STAFF, 'suppliers', 'POST', { name: 'مورد يبقى التجريبي' })).body.id;
  await call(STAFF, 'suppliers/' + id + '/log', 'POST', { kind: 'rfq', subject: 'دكت', on_date: '2026-01-10', project_id: p });
  assert.equal((await call(ADMIN, 'folders/' + p, 'DELETE')).status, 200);
  const one = (await call(STAFF, 'suppliers/' + id)).body;
  assert.deepEqual([one.log.length, one.log[0].project_id, one.supplier.state], [1, null, 'waiting']);
  const r = await fetch(w.base + '/api/workspace/export', { headers: { 'Cf-Access-Jwt-Assertion': token({ email: ADMIN, aud: WS_AUD }), 'X-AB-WS': '1' } });
  const ex = await r.json();
  assert.ok(ex.suppliers.some((s) => s.id === id) && ex.supplier_log.some((e) => e.supplier_id === id));
  assert.equal((await call(ADMIN, 'suppliers/' + id, 'DELETE')).status, 200);
  assert.equal((await call(STAFF, 'suppliers/' + id)).status, 404);
});

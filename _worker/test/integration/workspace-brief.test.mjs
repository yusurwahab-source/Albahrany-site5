// A project's summary («ملخص المشروع») against a local Worker. Invented data only.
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

test('the stage list comes with /me', async () => {
  const { body } = await call(STAFF, 'me');
  assert.ok(body.brief_stages.some((s) => s.key === 'pricing' && s.label));
});

test('a project has no summary until one is written; staff read, only the administrator writes', async () => {
  const p = await folder('مشروع ملخص تجريبي');
  assert.equal((await call(STAFF, 'projects/' + p + '/brief')).body.brief, null);
  const text = { stage: 'offer', body: '## الموجود\n- عرض تجريبي واحد\n\n## الناقص\n- لا عقد' };
  assert.equal((await call(STAFF, 'projects/' + p + '/brief', 'PUT', text)).status, 403);
  assert.equal((await call(ADMIN, 'projects/' + p + '/brief', 'PUT', { stage: 'x', body: 'y' })).status, 400);
  assert.equal((await call(ADMIN, 'projects/' + p + '/brief', 'PUT', text)).status, 200);
  const { brief } = (await call(STAFF, 'projects/' + p + '/brief')).body;
  assert.equal(brief.stage, 'offer');
  assert.equal(brief.body, text.body);
  assert.ok(brief.updated_at);
  // replaced, not added
  assert.equal((await call(ADMIN, 'projects/' + p + '/brief', 'PUT', { stage: 'contract', body: 'سطر واحد' })).status, 200);
  assert.equal((await call(STAFF, 'projects/' + p + '/brief')).body.brief.stage, 'contract');
  assert.equal((await call(STAFF, 'projects/' + p + '/brief', 'DELETE')).status, 403);
});

test('only a project has a summary, and it goes with the project', async () => {
  const p = await folder('مشروع ملخص تجريبي ٢');
  const sub = await folder('فرعي', p);
  assert.equal((await call(STAFF, 'projects/' + sub + '/brief')).status, 404);
  assert.equal((await call(ADMIN, 'projects/' + p + '/brief', 'PUT', { stage: 'pricing', body: 'نص' })).status, 200);
  assert.equal((await call(ADMIN, 'folders/' + sub, 'DELETE')).status, 200);
  assert.equal((await call(ADMIN, 'folders/' + p, 'DELETE')).status, 200);
  assert.equal((await call(STAFF, 'projects/' + p + '/brief')).status, 404);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, seedUsers } from '../helpers.mjs';
import { listRoles, setRoleEnabled, startRole, finishRole, rolesActivity } from '../../src/lib/roles.js';

test('the digital employees exist as data, in six departments', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  const roles = await listRoles(db, u.staff);
  assert.equal(roles.length, 35);
  assert.equal(new Set(roles.map((r) => r.department)).size, 6);
  assert.ok(roles.every((r) => r.definition.title_ar && r.definition.mission));
});

test('T18: a disabled role cannot be started, and only the owner can switch roles', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  await assert.rejects(() => setRoleEnabled(db, u.partner, 'marketing_agent', false), /not allowed/);
  await setRoleEnabled(db, u.owner, 'marketing_agent', false);
  await assert.rejects(() => startRole(db, 'marketing_agent'), /switched off/);
  await setRoleEnabled(db, u.owner, 'marketing_agent', true);
  assert.equal((await startRole(db, 'marketing_agent')).name, 'marketing_agent');
  await assert.rejects(() => startRole(db, 'nobody'), /unknown role/);
});

test('role activity shown to people comes only from real events', async () => {
  const db = makeDb(); const u = await seedUsers(db);
  const idle = await rolesActivity(db, u.owner);
  assert.ok(idle.every((r) => !r.working && r.lastEvent === null));
  await startRole(db, 'quotation_specialist', { taskRef: 'tsk_9', summary: 'draft' });
  let q = (await rolesActivity(db, u.owner)).find((r) => r.name === 'quotation_specialist');
  assert.equal(q.working, true); assert.equal(q.status, 'active'); assert.equal(q.lastEvent.taskRef, 'tsk_9');
  await new Promise((r) => setTimeout(r, 5));
  await finishRole(db, 'quotation_specialist', { taskRef: 'tsk_9' });
  q = (await rolesActivity(db, u.owner)).find((r) => r.name === 'quotation_specialist');
  assert.equal(q.working, false); assert.equal(q.lastEvent.type, 'role.finished');
});

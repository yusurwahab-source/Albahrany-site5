// Integration tests for Workspace V2 Phase 3 (brief D3, owner decision 2), against the real worker
// running locally: agenda events (create, edit, cancel, restore, ranges, Baghdad dates), reminders
// on Home, the project-deletion guard, and phone notifications. A small local server stands in for
// a push service (PUSH_TEST_ORIGIN, honoured only when ENVIRONMENT=test) and checks each push's
// VAPID signature against the public key the worker hands out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { startWorker, token, ADMIN, STAFF, WS_AUD } from '../helpers.mjs';

let w, push;
const pushes = [];
let pushStatus = 201;
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = privateKey.export({ format: 'jwk' });

before(async () => {
  push = createServer((req, res) => {
    pushes.push({ path: req.url, auth: req.headers.authorization || '', ttl: req.headers.ttl });
    req.resume();
    req.on('end', () => { res.writeHead(pushStatus); res.end(); });
  });
  await new Promise((r) => push.listen(0, '127.0.0.1', r));
  w = await startWorker({ scheduled: true, extraEnv: ["VAPID_PRIVATE_JWK='" + JSON.stringify(jwk) + "'", 'PUSH_TEST_ORIGIN=http://127.0.0.1:' + push.address().port] });
});
after(() => { if (w) w.stop(); if (push) push.close(); });

const tok = (email) => token({ email, aud: WS_AUD });
const call = async (path, method = 'GET', body, { email = STAFF, now } = {}) => {
  const r = await fetch(w.base + '/api/workspace/' + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Cf-Access-Jwt-Assertion': tok(email), 'X-AB-WS': '1', 'Content-Type': 'application/json', ...(now ? { 'X-Test-Now': now } : {}) },
  });
  return { status: r.status, body: await r.json() };
};
const folder = async (name) => (await call('folders', 'POST', { name, parent_id: null }, { email: ADMIN })).body.id;
/** Runs the five-minute reminder run as if at `iso` (a test-only route: the local scheduler ignores
 *  a given time). The real schedule's wiring is checked once below. */
const cron = async (iso) => {
  const r = await call('agenda/run-reminders', 'POST', {}, { now: iso });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

test('a timed event: stored in UTC, listed by range, edited, cancelled and restored, all audited', async () => {
  const me = (await call('me')).body;
  assert.equal(me.event_categories.length, 9);
  // 10:00 Baghdad = 07:00 UTC
  const r = await call('agenda', 'POST', { title: 'اجتماع مع المورّد', category: 'meeting', start_at: '2027-01-10T10:00:00+03:00', end_at: '2027-01-10T11:30:00+03:00', location: 'المكتب', remind_minutes: 30 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const e = r.body.event;
  assert.equal(e.start_at, '2027-01-10T07:00:00.000Z');
  assert.equal(e.remind_at, '2027-01-10T06:30:00.000Z');
  assert.equal(e.status, 'active');
  const list = await call('agenda?from=2027-01-09T21:00:00Z&to=2027-01-10T21:00:00Z');
  assert.ok(list.body.events.some((x) => x.id === e.id));
  assert.ok(!(await call('agenda?from=2027-01-11T00:00:00Z&to=2027-01-12T00:00:00Z')).body.events.some((x) => x.id === e.id));
  // edit: someone else saved first → refused
  assert.equal((await call('agenda/' + e.id, 'PATCH', { title: 'قديم', if_updated: '2000-01-01T00:00:00Z' })).status, 409);
  const ed = await call('agenda/' + e.id, 'PATCH', { title: 'اجتماع مع المورّد (معدّل)', start_at: '2027-01-10T12:00:00+03:00', end_at: null, if_updated: e.updated_at }, { email: ADMIN });
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  assert.equal(ed.body.event.span_end, '2027-01-10T10:00:00.000Z'); // no end: one hour
  assert.equal(ed.body.event.updated_by, ADMIN);
  const c = await call('agenda/' + e.id + '/cancel', 'POST', {});
  assert.equal(c.body.event.status, 'cancelled');
  assert.equal(c.body.event.cancelled_by, STAFF);
  assert.ok(!(await call('agenda/upcoming', 'GET', undefined, { now: '2027-01-01T00:00:00Z' })).body.events.some((x) => x.id === e.id));
  assert.equal((await call('agenda/' + e.id + '/restore', 'POST', {})).body.event.status, 'active');
  const log = JSON.parse(w.sql("SELECT action FROM audit_log WHERE target = 'event:" + e.id + "' ORDER BY id"))[0].results.map((x) => x.action);
  assert.deepEqual(log, ['ws:event-add', 'ws:event-edit', 'ws:event-cancel', 'ws:event-restore']);
});

test('all-day events use Baghdad dates with an exclusive end; bad input is refused', async () => {
  const r = await call('agenda', 'POST', { title: 'تسليم عرض سعر', category: 'quotation', all_day: true, start_date: '2027-02-01', end_date: '2027-02-03', remind_minutes: 1440 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const e = r.body.event;
  assert.equal(e.span_start, '2027-01-31T21:00:00.000Z'); // 00:00 Baghdad
  assert.equal(e.span_end, '2027-02-02T21:00:00.000Z');
  assert.equal(e.remind_at, '2027-01-30T21:00:00.000Z'); // from 00:00 Baghdad the day before
  // a one-day event needs no end date
  assert.equal((await call('agenda', 'POST', { title: 'يوم واحد', all_day: true, start_date: '2027-02-05' })).body.event.end_date, '2027-02-06');
  for (const [b, err] of [
    [{ title: '', start_at: '2027-01-01T10:00:00Z' }, 'title'],
    [{ title: 'x', category: 'party', start_at: '2027-01-01T10:00:00Z' }, 'category'],
    [{ title: 'x', start_at: 'tomorrow' }, 'date'],
    [{ title: 'x', start_at: '2027-01-01T10:00:00Z', end_at: '2027-01-01T09:00:00Z' }, 'range'],
    [{ title: 'x', all_day: true, start_date: '2027-02-30' }, 'date'],
    [{ title: 'x', all_day: true, start_date: '2027-02-01', remind_minutes: 30 }, 'remind'],
    [{ title: 'x', start_at: '2027-01-01T10:00:00Z', project_id: 999999 }, 'project'],
    [{ title: 'x', start_at: '2027-01-01T10:00:00Z', description: 'و'.repeat(1001) }, 'too_long'],
  ]) assert.equal((await call('agenda', 'POST', b)).body.error, err, JSON.stringify(b));
  assert.equal((await call('agenda?from=2027-01-01T00:00:00Z&to=2027-06-01T00:00:00Z')).body.error, 'range'); // more than 62 days
});

test('Home shows today\'s events and open reminders; a project with active events cannot be deleted', async () => {
  const p = await folder('مشروع الأجندة');
  const ev = (await call('agenda', 'POST', { title: 'زيارة موقع البرج', category: 'site_visit', project_id: p, start_at: '2027-03-01T09:00:00+03:00', remind_minutes: 60 })).body.event;
  assert.equal(ev.project, 'مشروع الأجندة');
  const before = (await call('overview', 'GET', undefined, { now: '2027-03-01T05:30:00Z' })).body; // 08:30 Baghdad
  assert.ok(before.agenda.today.some((x) => x.id === ev.id));
  assert.ok(before.agenda.reminders.some((x) => x.id === ev.id), 'the reminder opened at 08:00');
  const early = (await call('overview', 'GET', undefined, { now: '2027-03-01T04:30:00Z' })).body;
  assert.ok(!early.agenda.reminders.some((x) => x.id === ev.id), 'not before 08:00');
  const after = (await call('overview', 'GET', undefined, { now: '2027-03-01T07:30:00Z' })).body; // past its one hour
  assert.ok(!after.agenda.reminders.some((x) => x.id === ev.id));
  assert.equal((await call('folders/' + p, 'DELETE', undefined, { email: ADMIN })).body.error, 'has_events');
  await call('agenda/' + ev.id + '/cancel', 'POST', {});
  // only active events hold the project; a cancelled one stays in the agenda without it
  assert.equal((await call('folders/' + p, 'DELETE', undefined, { email: ADMIN })).status, 200);
  const kept = (await call('agenda/' + ev.id)).body.event;
  assert.equal(kept.status, 'cancelled');
  assert.equal(kept.project_id, null);
});

test('phone notifications: subscribe, the schedule pushes once per reminder with a valid VAPID signature, gone devices are dropped', async () => {
  const key = (await call('push/key')).body.key;
  assert.match(key, /^[A-Za-z0-9_-]{87}$/);
  assert.equal((await call('push/subscribe', 'POST', { endpoint: 'https://fcm.googleapis.com:8443/fcm/send/x' })).body.error, 'endpoint');
  const origin = 'http://127.0.0.1:' + push.address().port;
  assert.equal((await call('push/subscribe', 'POST', { endpoint: 'https://evil.example.com/push/1' })).body.error, 'endpoint');
  assert.equal((await call('push/subscribe', 'POST', { endpoint: origin + '/push/staff' })).status, 200);
  assert.equal((await call('push/subscribe', 'POST', { endpoint: origin + '/push/owner' }, { email: ADMIN })).status, 200);
  const ev = (await call('agenda', 'POST', { title: 'دفعة المورّد', category: 'payment', start_at: '2027-04-01T12:00:00+03:00', remind_minutes: 10 })).body.event;
  pushes.length = 0;
  await cron('2027-04-01T08:40:00Z'); // 11:40 Baghdad: not yet
  assert.equal(pushes.length, 0);
  assert.deepEqual(await cron('2027-04-01T08:51:00Z'), { ok: true, reminders: 1, pushed: 2 }); // 11:51: open
  assert.deepEqual(pushes.map((p) => p.path).sort(), ['/push/owner', '/push/staff']);
  // the signature verifies against the public key the page uses
  const m = pushes[0].auth.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m, pushes[0].auth);
  assert.equal(m[4], key);
  const raw = Buffer.from(key, 'base64url');
  const pub = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
  const claims = JSON.parse(Buffer.from(m[2], 'base64url'));
  assert.equal(claims.aud, origin);
  assert.equal(claims.sub, 'https://albahranygroup.com');
  // once only
  pushes.length = 0;
  await cron('2027-04-01T08:56:00Z');
  assert.equal(pushes.length, 0);
  // the service worker's fetch gets the text, and which reminders this push was for
  const due = (await call('agenda/reminders', 'POST', { endpoint: origin + '/push/staff' }, { now: '2027-04-01T08:57:00Z' })).body;
  assert.ok(due.reminders.some((x) => x.id === ev.id));
  assert.deepEqual(due.fresh, [ev.id]);
  assert.equal(due.test, false);
  assert.deepEqual((await call('agenda/reminders', 'POST', { endpoint: origin + '/push/staff' }, { now: '2027-04-01T09:20:00Z' })).body.fresh, [], 'not fresh a quarter hour later');
  // a new reminder time pushes again; a device the service says is gone is removed
  await call('agenda/' + ev.id, 'PATCH', { start_at: '2027-04-01T13:00:00+03:00' });
  pushStatus = 410;
  await cron('2027-04-01T09:51:00Z');
  pushStatus = 201;
  assert.equal(pushes.length, 2);
  assert.equal(JSON.parse(w.sql('SELECT COUNT(*) n FROM ws_push_subs'))[0].results[0].n, 0);
});

test('all-day reminders buzz phones at 08:00 the day before; a fifth device replaces the oldest', async () => {
  const origin = 'http://127.0.0.1:' + push.address().port;
  const e = (await call('agenda', 'POST', { title: 'توريد المضخات', category: 'delivery', all_day: true, start_date: '2027-05-10', remind_minutes: 1440 })).body.event;
  assert.equal(e.remind_at, '2027-05-08T21:00:00.000Z'); // inside the workspace: from 00:00 the day before
  assert.equal(e.push_at, '2027-05-09T05:00:00.000Z'); // phones: 08:00 the day before
  for (let i = 1; i <= 5; i++) await call('push/subscribe', 'POST', { endpoint: origin + '/push/dev' + i }, { email: 'many@example.com' });
  const devs = JSON.parse(w.sql("SELECT endpoint FROM ws_push_subs WHERE email = 'many@example.com' ORDER BY id"))[0].results.map((x) => x.endpoint.split('/').pop());
  assert.equal(devs.length, 4);
  assert.ok(devs.includes('dev5'));
  pushes.length = 0;
  assert.equal((await cron('2027-05-08T21:01:00Z')).reminders, 0, 'not at midnight');
  assert.equal((await cron('2027-05-09T05:01:00Z')).reminders, 1);
  assert.equal((await cron('2027-05-09T05:06:00Z')).reminders, 0, 'once');
  w.sql("DELETE FROM ws_push_subs WHERE email = 'many@example.com'");
});

test('the five-minute schedule runs the reminder run (nothing due now)', async () => {
  const r = await fetch(w.base + '/__scheduled?cron=' + encodeURIComponent('*/5 * * * *'));
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 800));
  assert.ok(!/reminders.*Error/.test(w.log()), w.log().slice(-800));
});

test('a test notification goes to the asker\'s own devices only, once a minute', async () => {
  const origin = 'http://127.0.0.1:' + push.address().port;
  assert.equal((await call('push/test', 'POST', {})).body.error, 'no_device');
  await call('push/subscribe', 'POST', { endpoint: origin + '/push/staff2' });
  await call('push/subscribe', 'POST', { endpoint: origin + '/push/owner2' }, { email: ADMIN });
  pushes.length = 0;
  const r = await call('push/test', 'POST', {});
  assert.equal(r.body.sent, 1, JSON.stringify(r.body));
  assert.deepEqual(pushes.map((p) => p.path), ['/push/staff2']);
  assert.equal((await call('push/test', 'POST', {})).status, 429);
  assert.equal((await call('agenda/reminders', 'POST', { endpoint: origin + '/push/other-device' })).body.test, false, 'another device of the same person');
  assert.equal((await call('agenda/reminders', 'POST', { endpoint: origin + '/push/staff2' })).body.test, true);
  assert.equal((await call('agenda/reminders', 'POST', { endpoint: origin + '/push/staff2' })).body.test, false, 'shown once');
  // unsubscribe removes only this person's device
  assert.equal((await call('push/unsubscribe', 'POST', { endpoint: origin + '/push/owner2' })).body.removed, 0);
  assert.equal((await call('push/unsubscribe', 'POST', { endpoint: origin + '/push/staff2' })).body.removed, 1);
});

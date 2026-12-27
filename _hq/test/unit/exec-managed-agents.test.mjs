// The Claude Managed Agents runtime against a fake API. No network, no key, no real call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createManagedAgents } from '../../src/lib/exec/managed-agents.js';

const enc = (s) => new TextEncoder().encode(s);
const pages = (list) => ({ async *[Symbol.asyncIterator]() { yield* list; } });
const notFound = () => Object.assign(new Error('gone'), { status: 404 });

/** An in-memory stand-in that records every request and serves the events and files a test puts in. */
function fakeApi() {
  const api = { calls: [], events: [], session: { id: 'sesn_1', status: 'running', usage: {} }, outputs: [], failOn: null };
  const rec = (name, result) => async (...args) => {
    api.calls.push([name, ...args]);
    if (api.failOn === name) throw new Error(name + ' failed');
    return typeof result === 'function' ? result(...args) : result;
  };
  let n = 0;
  api.client = { beta: {
    agents: { create: rec('agents.create', () => ({ id: 'agent_' + ++n })) },
    environments: { create: rec('environments.create', () => ({ id: 'env_' + ++n })) },
    files: {
      upload: rec('files.upload', () => ({ id: 'file_' + ++n })), delete: rec('files.delete', {}),
      list: (p) => { api.calls.push(['files.list', p]); return pages(api.outputs); },
      download: rec('files.download', { arrayBuffer: async () => enc('data').buffer }),
    },
    sessions: {
      create: rec('sessions.create', () => api.session), retrieve: rec('sessions.retrieve', () => api.session), delete: rec('sessions.delete', {}),
      events: {
        send: rec('events.send', {}),
        list: (id, p = {}) => {
          api.calls.push(['events.list', id, p]);
          let l = api.events.filter((e) => (!p.types || p.types.includes(e.type)) && (!p['created_at[gte]'] || e.processed_at >= p['created_at[gte]']));
          if (p.order === 'desc') l = l.reverse();
          return pages(l);
        },
      },
    },
  } };
  api.of = (name) => api.calls.filter((c) => c[0] === name);
  return api;
}
function setup() {
  const api = fakeApi();
  const refs = new Map();
  const ctx = { secrets: { ANTHROPIC_API_KEY: 'sk-test' }, refs: { get: async (k) => refs.get(k) || null, set: async (k, v) => { refs.set(k, v); } } };
  const runtime = createManagedAgents({ makeClient: async () => api.client, sleep: async () => {} });
  const job = (extra = {}) => ({ id: 'job_1', goal: 'compare the lists', budgetUsd: 1.239, maxMinutes: 20, network: { mode: 'none' }, model: 'claude-opus-5-6', files: [], ...extra });
  return { api, ctx, runtime, job };
}
const message = (id, at, text) => ({ id, type: 'agent.message', processed_at: at, content: [{ type: 'text', text }] });
const idle = (id, at, stop_reason) => ({ id, type: 'session.status_idle', processed_at: at, stop_reason });

test('start creates the agent and the environment once, closes the network and web tools, and caps the money', async () => {
  const { api, ctx, runtime, job } = setup();
  const ref = await runtime.start(job({ files: [{ name: 'قائمة 1.XLSX', mime: 'application/x', bytes: 4, read: async () => enc('data') }] }), ctx);
  assert.equal(ref.session, 'sesn_1'); assert.equal(ref.inputs.length, 1);
  assert.deepEqual(api.of('environments.create')[0][1].config.networking, { type: 'limited', allowed_hosts: [], allow_package_managers: false, allow_mcp_servers: false });
  const s = api.of('sessions.create')[0][1];
  assert.deepEqual(s.budget, { type: 'limit', max_list_cost: { amount: '123', currency: 'USD' } });      // never rounded up
  assert.equal(s.agent.model.id, 'claude-opus-5-6');
  assert.deepEqual(s.agent.tools[0].configs, [{ name: 'web_fetch', enabled: false }, { name: 'web_search', enabled: false }]);
  assert.equal(s.resources[0].mount_path, '/input-01.xlsx');
  const text = s.initial_events[0].content[0].text;
  assert.match(text, /compare the lists/); assert.match(text, /\/mnt\/session\/uploads\/input-01\.xlsx: "قائمة 1\.XLSX"/);
  assert.ok(!JSON.stringify(api.calls).includes('sk-test'));                                              // the key never enters a payload
  assert.ok(api.of('files.upload')[0][1].expires_in_seconds > 0);
  await runtime.start(job(), ctx);
  assert.equal(api.of('agents.create').length, 1); assert.equal(api.of('environments.create').length, 1);
});

test('each network rule gets its own environment', async () => {
  const { api, ctx, runtime, job } = setup();
  await runtime.start(job({ network: { mode: 'hosts', hosts: ['example.com'] } }), ctx);
  await runtime.start(job({ network: { mode: 'open' } }), ctx);
  const nets = api.of('environments.create').map((c) => c[1].config.networking);
  assert.deepEqual(nets[0].allowed_hosts, ['example.com']); assert.equal(nets[1].type, 'unrestricted');
  assert.equal(api.of('sessions.create')[0][1].agent.tools[0].configs[0].enabled, true);
});

test('a failed start removes the files it uploaded', async () => {
  const { api, ctx, runtime, job } = setup();
  api.failOn = 'sessions.create';
  await assert.rejects(() => runtime.start(job({ files: [{ name: 'a.txt', mime: 'text/plain', bytes: 1, read: async () => enc('a') }] }), ctx), /sessions.create failed/);
  assert.equal(api.of('files.delete').length, 1);
});

test('poll returns each message once, the running cost, and the end', async () => {
  const { api, ctx, runtime } = setup();
  const ref = { session: 'sesn_1', inputs: [] };
  api.events = [message('e1', '2026-01-01T00:00:01Z', 'one')];
  api.session.usage = { list_cost: { amount: '37', currency: 'USD' } };
  const a = await runtime.poll(ref, null, ctx);
  assert.deepEqual([a.state, a.usd, a.progress], ['running', 0.37, ['one']]);
  api.events.push(message('e2', '2026-01-01T00:00:01Z', 'two'), idle('e3', '2026-01-01T00:00:02Z', { type: 'end_turn' }));   // same timestamp as e1
  api.session.status = 'idle';
  const b = await runtime.poll(ref, a.cursor, ctx);
  assert.deepEqual([b.state, b.progress, b.summary], ['ended', ['two'], 'two']);
  const c = await runtime.poll(ref, b.cursor, ctx);
  assert.deepEqual([c.state, c.progress, c.summary], ['ended', [], 'two']);
});

test('a missing cost figure is unknown, not zero', async () => {
  const { runtime, ctx } = setup();
  assert.equal((await runtime.poll({ session: 'sesn_1', inputs: [] }, null, ctx)).usd, null);
});

test('stop reasons: budget, failure, and a tool that asks for approval is denied', async () => {
  const { api, ctx, runtime } = setup();
  const ref = { session: 'sesn_1', inputs: [] };
  api.session.status = 'idle';
  const at = '2026-01-01T00:00:0';
  api.events = [idle('i1', at + '1Z', { type: 'budget_reached' })];
  assert.deepEqual(await runtime.poll(ref, null, ctx).then((s) => [s.state, s.outcome]), ['ended', 'budget']);
  for (const type of ['retries_exhausted', 'refusal', 'something_new']) {
    api.events = [idle('i2', at + '2Z', { type })];
    const s = await runtime.poll(ref, null, ctx);
    assert.equal(s.state, 'failed'); assert.match(s.error, new RegExp(type));
  }
  api.events = [idle('i3', at + '3Z', { type: 'requires_action', event_ids: ['t1', 't2'] })];
  assert.equal((await runtime.poll(ref, null, ctx)).state, 'running');
  assert.deepEqual(api.of('events.send')[0][2].events.map((e) => [e.tool_use_id, e.result]), [['t1', 'deny'], ['t2', 'deny']]);
  api.events = [{ id: 'x', type: 'session.error', processed_at: at + '4Z', error: { message: 'boom' } }];
  api.session.status = 'terminated';
  const t = await runtime.poll(ref, null, ctx);
  assert.equal(t.state, 'failed'); assert.match(t.error, /boom/);
});

test('files: only what the agent wrote, and closing deletes every copy and tolerates what is already gone', async () => {
  const { api, ctx, runtime } = setup();
  const ref = { session: 'sesn_1', inputs: ['file_in'] };
  api.outputs = [{ id: 'file_in', filename: 'input-01.txt', downloadable: false, size_bytes: 1 }, { id: 'file_out', filename: 'report.docx', mime_type: 'm', downloadable: true, size_bytes: 4 }];
  const list = await runtime.artifacts(ref, ctx);
  assert.deepEqual(list.map((a) => [a.remoteId, a.name, a.bytes]), [['file_out', 'report.docx', 4]]);
  assert.equal((await list[0].read()).length, 4);
  api.client.beta.files.delete = async (id) => { api.calls.push(['files.delete', id]); throw notFound(); };
  await runtime.close(ref, ctx);
  assert.deepEqual(api.of('files.delete').map((c) => c[1]).sort(), ['file_in', 'file_out']);
  assert.equal(api.of('sessions.delete').length, 1);
  api.failOn = 'sessions.delete';
  await assert.rejects(() => runtime.close(ref, ctx), /sessions.delete failed/);     // reported, so the scheduler retries
  assert.equal(api.of('events.send').at(-1)[2].events[0].type, 'user.interrupt');
});

test('without a key nothing is attempted', async () => {
  const { job } = setup();
  await assert.rejects(() => createManagedAgents().start(job(), { secrets: {}, refs: {} }), /provider_not_configured/);
});

// The same calls through the real SDK with a fake fetch: proves paths, headers and parsing.
const sdk = await import('@anthropic-ai/sdk').catch(() => null);
test('wire format through the official SDK', { skip: !sdk && 'SDK not installed (npm ci)' }, async () => {
  const seen = [];
  const reply = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init) => {
    const u = new URL(url);
    seen.push({ m: init.method.toUpperCase(), p: u.pathname, q: decodeURIComponent(u.search), beta: new Headers(init.headers).get('anthropic-beta'), body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    if (u.pathname.endsWith('/content')) return new Response('data');
    if (u.pathname.endsWith('/events') && u.search.includes('desc')) return reply({ data: [idle('i', '2026-01-01T00:00:02Z', { type: 'end_turn' })], next_page: null });
    if (u.pathname.endsWith('/events')) return reply({ data: [message('e', '2026-01-01T00:00:01Z', 'hi')], next_page: null });
    if (u.pathname === '/v1/files' && init.method.toUpperCase() === 'GET') return reply({ data: [{ id: 'file_out', filename: 'r.txt', downloadable: true, size_bytes: 4 }], next_page: null });
    return reply({ id: 'id_1', status: 'idle', usage: { list_cost: { amount: '5', currency: 'USD' } } });
  };
  const { ctx, job } = setup();
  const runtime = createManagedAgents({ makeClient: async () => new sdk.default({ apiKey: 'sk-test', fetch, maxRetries: 0 }), sleep: async () => {} });
  const ref = await runtime.start(job({ files: [{ name: 'a.txt', mime: 'text/plain', bytes: 1, read: async () => enc('a') }] }), ctx);
  const s = await runtime.poll(ref, { at: '2026-01-01T00:00:00Z', ids: [] }, ctx);
  assert.equal(s.state, 'ended'); assert.equal(s.usd, 0.05); assert.deepEqual(s.progress, ['hi']);
  const [out] = await runtime.artifacts(ref, ctx);
  assert.equal(new TextDecoder().decode(await out.read()), 'data');
  await runtime.close(ref, ctx);
  const line = (r) => `${r.m} ${r.p}`;
  for (const want of ['POST /v1/agents', 'POST /v1/environments', 'POST /v1/files', 'POST /v1/sessions', 'GET /v1/sessions/id_1', 'GET /v1/sessions/id_1/events', 'GET /v1/files/file_out/content', 'DELETE /v1/files/file_out', 'DELETE /v1/sessions/id_1'])
    assert.ok(seen.some((r) => line(r) === want), want);
  assert.ok(seen.filter((r) => /sessions|agents|environments/.test(r.p) || (r.p === '/v1/files' && r.m === 'GET')).every((r) => /managed-agents-2026-04-01/.test(r.beta || '')));
  assert.ok(seen.some((r) => r.q.includes('created_at[gte]=2026-01-01')));
  assert.ok(seen.some((r) => r.q.includes('scope_id=id_1')));
});

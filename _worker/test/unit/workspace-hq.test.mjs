// The workspace's door to the company brain: dictation is off unless the site turns it on (D-049).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleHq } from '../../src/api/workspace-hq.js';

const HQ = { fetch: async () => Response.json({ id: 'usr_1', name: 'نور', role: 'owner' }) };
const ask = (method, sub, env) => handleHq(new Request('https://x.test/api/workspace/' + sub, { method, body: method === 'POST' ? 'x' : undefined }), { HQ, ...env }, { email: 'a@example.com' }, sub);

test('dictation is off by default: not offered, and refused before any audio is read', async () => {
  assert.equal((await (await ask('GET', 'hq/me', {})).json()).dictation, false);
  const r = await ask('POST', 'hq/voice', {});
  assert.deepEqual([r.status, (await r.json()).error], [404, 'stt_off']);
});

test('dictation can be turned on for a site', async () => {
  assert.equal((await (await ask('GET', 'hq/me', { HQ_DICTATION: '1' })).json()).dictation, true);
  assert.equal((await (await ask('POST', 'hq/voice', { HQ_DICTATION: '1' })).json()).error, 'voice_format');
});

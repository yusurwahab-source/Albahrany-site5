// A saved website request handed to the company brain: with the binding, without it, and when the brain fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sendToHq } from '../../src/lib/hq-intake.js';

const REQUEST = { ref: 'AB-2026-0001', type: 'quote', services: ['hvac'], name: 'زائر تجريبي', phone: '+9647000000000', email: 'visitor@example.com', location: '', title: 'مبنى تجريبي', details: 'تفاصيل الطلب التجريبي' };
const brain = (...answers) => { const calls = []; return { calls, HQ_INTAKE: { fetch: async (url, init) => { calls.push({ url, ...JSON.parse(init.body) }); const a = answers[calls.length - 1]; if (a === 'throw') throw new Error('down'); return new Response('{}', { status: a }); } } }; };
const quiet = async (fn) => { const was = console.error, lines = []; console.error = (...a) => lines.push(a.join(' ')); try { await fn(); } finally { console.error = was; } return lines; };

test('binding present: one call with the contract\'s five fields', async () => {
  const b = brain(201);
  assert.deepEqual(await quiet(() => sendToHq({ ENVIRONMENT: 'staging', ...b }, REQUEST)), []);
  assert.deepEqual(b.calls, [{ url: 'https://hq.internal/requests', id: 'AB-2026-0001', services: ['hvac'], name: 'زائر تجريبي', contact: '+9647000000000 · visitor@example.com', text: 'نوع الطلب: طلب عرض سعر\nالعنوان: مبنى تجريبي\nتفاصيل الطلب التجريبي' }]);
});

test('binding absent: nothing is called, also when a test address is set outside the tests', async () => {
  const was = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('must not be called'); };
  try { assert.deepEqual(await quiet(() => sendToHq({ ENVIRONMENT: 'production', HQ_TEST_URL: 'http://127.0.0.1:1' }, REQUEST)), []); } finally { globalThis.fetch = was; }
});

test('a brain that fails is tried once more, a refusal is not; the log holds no visitor data', async () => {
  for (const [answers, calls] of [[['throw', 201], 2], [[503, 503], 2], [[400], 1]]) {
    const b = brain(...answers);
    const log = (await quiet(() => sendToHq(b, REQUEST))).join('\n');
    assert.equal(b.calls.length, calls);
    assert.match(log, /AB-2026-0001/);
    assert.doesNotMatch(log, /9647|visitor@|زائر/);
  }
});

test('each environment is bound to its own brain, never the other one', () => {
  const [production, staging] = readFileSync(new URL('../../../wrangler.jsonc', import.meta.url), 'utf8').split('"env": {');
  for (const [part, name] of [[production, 'albahrany-hq'], [staging, 'albahrany-hq-staging']]) {
    assert.deepEqual([...part.matchAll(/"service": "([^"]+)"/g)].map((m) => m[1]), [name, name]);
    assert.match(part, new RegExp(`"binding": "HQ_INTAKE", "service": "${name}", "entrypoint": "websiteIntake"`));
  }
});

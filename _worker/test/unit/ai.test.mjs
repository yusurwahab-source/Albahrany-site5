// Unit tests for the assistant's cost, budget and alert rules (no network, no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costMicros, aiConfig, assertCanCall, baghdadDay, estimateMicros } from '../../src/lib/ai.js';
import { alertsFor } from '../../src/api/workspace-ai.js';

test('cost follows the published prices (Haiku 5.5: $0.10 in, $0.50 out per million tokens)', () => {
  assert.equal(costMicros('claude-haiku-5-5', { input_tokens: 50000, output_tokens: 0 }), 5000);
  assert.equal(costMicros('claude-haiku-5-5', { input_tokens: 0, output_tokens: 1e6 }), 500000);
  assert.equal(costMicros('claude-haiku-5-5', { input_tokens: 20000, output_tokens: 2000 }), 3000); // $0.003
  // over 100,000 prompt tokens the higher price applies
  assert.equal(costMicros('claude-haiku-5-5', { input_tokens: 200000, output_tokens: 0 }), 100000);
  // an unknown model is counted at the highest price we know, never lower
  assert.ok(costMicros('claude-future-1', { input_tokens: 1000, output_tokens: 1000 }) >= costMicros('claude-opus-5-5', { input_tokens: 1000, output_tokens: 1000 }));
  assert.ok(estimateMicros('claude-haiku-5-5', 30000, 4000) < 10000, 'a daily report is estimated under one cent');
});

test('settings: defaults, switch-off and missing key fail before any call', async () => {
  const c = aiConfig({});
  assert.equal(c.model, 'claude-haiku-5-5');
  assert.equal(c.budgetMicros, 10e6);
  assert.equal(aiConfig({ AI_MONTHLY_BUDGET_USD: '2.5' }).budgetMicros, 2.5e6);
  await assert.rejects(assertCanCall({ AI_ENABLED: '0', ANTHROPIC_API_KEY: 'k' }, { actor: 'a' }), { code: 'ai_off' });
  await assert.rejects(assertCanCall({}, { actor: 'a' }), { code: 'ai_not_configured' });
});

test('Baghdad day is UTC+3', () => {
  assert.equal(baghdadDay(new Date('2026-12-12T20:59:00Z')), '2026-12-12');
  assert.equal(baghdadDay(new Date('2026-12-12T21:00:00Z')), '2026-12-13');
});

test('alert rules', () => {
  const t = '2026-12-20T09:00:00.000Z';
  const item = (text, updated) => ({ text, updated_at: updated, created_at: updated });
  const p = (o) => ({ id: 1, name: 'P', last: t, open: [], done: [], saved: [], files: { n: 1 }, ...o });
  assert.deepEqual(alertsFor([p({ open: [item('x', t)] })], t).map((a) => a.type), ['open']);
  const quiet = alertsFor([p({ last: '2026-12-10T09:00:00.000Z', done: [item('y', t)] })], t);
  assert.equal(quiet[0].type, 'quiet');
  assert.equal(quiet[0].days, 10);
  const old = alertsFor([p({ open: [item('a', '2026-12-01T00:00:00.000Z')] })], t).find((a) => a.type === 'open_long');
  assert.equal(old.count, 1);
  const waiting = alertsFor([p({ open: [item('بانتظار موافقة المالك', t)], saved: [{ text: 'هل وصلت العينات؟' }] })], t).find((a) => a.type === 'waiting');
  assert.equal(waiting.count, 2);
  assert.deepEqual(alertsFor([p({ files: { n: 0 } })], t).map((a) => a.type).sort(), ['no_checklist', 'no_files']);
  // agenda: a deadline (or quotation, delivery, payment) whose date passed; a past meeting is not an alert
  const ev = (category, end) => ({ title: category, category, span_end: end });
  const passed = alertsFor([p({ done: [item('y', t)], events: [ev('deadline', '2026-12-18T21:00:00.000Z'), ev('meeting', '2026-12-18T21:00:00.000Z'), ev('payment', '2026-12-25T21:00:00.000Z')] })], t);
  assert.deepEqual(passed.map((a) => a.type), ['deadline_passed']);
  assert.deepEqual(passed[0].items, ['deadline']);
});

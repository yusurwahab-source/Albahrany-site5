// Unit tests for what is left of the shared AI settings (transcription budget) and for the alert rules
// (no network, no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiConfig, baghdadDay } from '../../src/lib/ai.js';
import { alertsFor } from '../../src/api/workspace-alerts.js';

test('settings: the monthly budget has a default and can be set', () => {
  assert.equal(aiConfig({}).budgetMicros, 10e6);
  assert.equal(aiConfig({ AI_MONTHLY_BUDGET_USD: '2.5' }).budgetMicros, 2.5e6);
});

test('Baghdad day is UTC+3', () => {
  assert.equal(baghdadDay(new Date('2026-12-12T20:59:00Z')), '2026-12-12');
  assert.equal(baghdadDay(new Date('2026-12-12T21:00:00Z')), '2026-12-13');
});

test('alert rules', () => {
  const t = '2026-12-20T09:00:00.000Z';
  const item = (text, updated) => ({ text, updated_at: updated });
  const p = (o) => ({ id: 1, name: 'P', last: t, open: [], saved: [], events: [], ...o });
  assert.deepEqual(alertsFor([p({ open: [item('x', t)] })], t), [], 'an ordinary open task is not an alert');
  const quiet = alertsFor([p({ last: '2026-12-10T09:00:00.000Z' })], t);
  assert.deepEqual([quiet[0].type, quiet[0].days], ['quiet', 10]);
  const old = alertsFor([p({ open: [item('a', '2026-12-01T00:00:00.000Z')] })], t);
  assert.deepEqual(old.map((a) => [a.type, a.count]), [['open_long', 1]]);
  const waiting = alertsFor([p({ open: [item('بانتظار موافقة المالك', t)], saved: ['هل وصلت العينات؟'] })], t);
  assert.deepEqual(waiting.map((a) => [a.type, a.count]), [['waiting', 2]]);
  // agenda: a deadline (or quotation, delivery, payment) whose date passed; a past meeting is not an alert
  const ev = (category, end) => ({ title: category, category, span_end: end });
  const passed = alertsFor([p({ events: [ev('deadline', '2026-12-18T21:00:00.000Z'), ev('meeting', '2026-12-18T21:00:00.000Z'), ev('payment', '2026-12-25T21:00:00.000Z')] })], t);
  assert.deepEqual(passed.map((a) => a.type), ['deadline_passed']);
  assert.deepEqual(passed[0].items, ['deadline']);
});

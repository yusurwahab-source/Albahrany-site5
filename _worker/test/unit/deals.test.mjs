// Unit tests for the transaction rules (src/lib/deals.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, isStep, cleanDate, stageOf, readDeal, readStep } from '../../src/lib/deals.js';

test('step keys are unique and each has both labels', () => {
  assert.equal(new Set(STEPS.map((s) => s.key)).size, STEPS.length);
  for (const s of STEPS) assert.ok(/^[a-z_]{1,30}$/.test(s.key) && s.label && s.short, s.key);
  assert.ok(isStep('our_offer'));
  const keys = STEPS.map((x) => x.key);
  assert.ok(keys.indexOf('request') < keys.indexOf('study') && keys.indexOf('study') < keys.indexOf('supplier_offer'));
  assert.ok(keys.indexOf('signed') < keys.indexOf('purchase') && keys.indexOf('purchase') < keys.indexOf('delivery'));
  assert.ok(!isStep('toString'));
});

test('cleanDate accepts only real calendar dates', () => {
  assert.equal(cleanDate('2026-12-07'), '2026-12-07');
  for (const v of ['2026-02-30', '2026-13-01', '07/12/2026', '2026-12-7', '', null, 20261207]) assert.equal(cleanDate(v), null, String(v));
});

test('the stage is the furthest recorded step, whatever the order of recording', () => {
  assert.equal(stageOf([]), null);
  assert.equal(stageOf([{ step: 'contract_draft' }, { step: 'supplier_offer' }]), 'contract_draft');
  assert.equal(stageOf([{ step: 'request' }, { step: 'unknown_step' }]), 'request');
});

test('readDeal needs a title on creation and keeps what is absent on edit', () => {
  assert.deepEqual(readDeal({ title: '  المصعد \n', ref: ' 378 ' }, false), { title: 'المصعد', ref: '378' });
  assert.deepEqual(readDeal({ ref: '' }, true), { ref: '' });
  assert.equal(readDeal({ title: '  ' }, true).error, 'title');
  assert.equal(readDeal({}, false).error, 'title');
  assert.equal(readDeal([], false).error, 'invalid');
});

test('readStep: a missing date is allowed, a wrong one is refused', () => {
  assert.deepEqual(readStep({ by_name: ' سارة ', note: '' }), { on_date: null, by_name: 'سارة', note: '' });
  assert.equal(readStep({ on_date: '2026-12-07' }).on_date, '2026-12-07');
  assert.equal(readStep({ on_date: 'yesterday' }).error, 'date');
  assert.equal(readStep(null).error, 'invalid');
});

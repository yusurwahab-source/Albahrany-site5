// Unit tests for the transaction rules (src/lib/deals.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, cleanDate, stageOf, shortLabel, cleanTags, readItem, readDeal, readStep } from '../../src/lib/deals.js';

test('step keys are unique and each has both labels', () => {
  assert.equal(new Set(STEPS.map((s) => s.key)).size, STEPS.length);
  for (const s of STEPS) assert.ok(/^[a-z_]{1,30}$/.test(s.key) && s.label && s.short, s.key);
  const keys = STEPS.map((x) => x.key);
  assert.ok(keys.indexOf('request') < keys.indexOf('study') && keys.indexOf('study') < keys.indexOf('supplier_offer'));
  assert.ok(keys.indexOf('signed') < keys.indexOf('purchase') && keys.indexOf('purchase') < keys.indexOf('delivery'));
});

test('cleanDate accepts only real calendar dates', () => {
  assert.equal(cleanDate('2026-12-07'), '2026-12-07');
  for (const v of ['2026-02-30', '2026-13-01', '07/12/2026', '2026-12-7', '', null, 20261207]) assert.equal(cleanDate(v), null, String(v));
});

test('the stage is the furthest recorded step of the transaction\'s own list', () => {
  assert.equal(stageOf([]), null);
  assert.equal(stageOf([{ pos: 0 }, { pos: 1 }]), null);
  assert.equal(stageOf([{ pos: 5, recorded_at: 'x', label: 'أ' }, { pos: 2, recorded_at: 'y', label: 'ب' }, { pos: 9, label: 'ج' }]).label, 'أ');
});

test('a suggested step keeps its short name until it is renamed', () => {
  const std = STEPS.find((s) => s.key === 'our_offer');
  assert.equal(shortLabel({ std: 'our_offer', label: std.label }), std.short);
  assert.equal(shortLabel({ std: 'our_offer', label: 'عرضنا المعدّل' }), 'عرضنا المعدّل');
  assert.equal(shortLabel({ std: null, label: 'زيارة الموقع' }), 'زيارة الموقع');
});

test('tags are tidied into one form, at most five', () => {
  assert.equal(cleanTags('#عاجل، مالية  urgent #عاجل'), '#عاجل #مالية #urgent');
  assert.equal(cleanTags(''), '');
  assert.equal(cleanTags('a b c d e f'), false);
  assert.equal(cleanTags('<b>x</b>'), '#bxb');
});

test('readItem needs a name on creation and keeps what is absent on edit', () => {
  assert.deepEqual(readItem({ label: ' زيارة الموقع ', owner: ' سارة ', tags: 'عاجل' }, false), { label: 'زيارة الموقع', owner: 'سارة', tags: '#عاجل' });
  assert.deepEqual(readItem({ owner: '' }, true), { owner: '' });
  assert.equal(readItem({}, false).error, 'label');
  assert.equal(readItem({ label: 'x', tags: '1 2 3 4 5 6' }, false).error, 'tags');
  assert.equal(readItem(null, true).error, 'invalid');
});

test('readDeal needs a title on creation and keeps what is absent on edit', () => {
  assert.deepEqual(readDeal({ title: '  المصعد \n', ref: ' 378 ' }, false), { title: 'المصعد', ref: '378' });
  assert.deepEqual(readDeal({ ref: '' }, true), { ref: '' });
  assert.deepEqual(readDeal({ owner: ' علي ' }, true), { owner: 'علي' });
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

// Supplier register rules. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSupplier, readEntry, stateOf, MARKS, KINDS } from '../../src/lib/suppliers.js';

test('a supplier needs a name; fields are cleaned and limited', () => {
  assert.equal(readSupplier({}, false).error, 'name');
  assert.equal(readSupplier({ name: '  ' }, false).error, 'name');
  const v = readSupplier({ name: ' شركة  تجريبية ', supplies: 'مراوح', tags: 'تكييف، #تركيا', mark: 'good', website: 'example.test/x', note: 'سطر\nثانٍ' }, false);
  assert.deepEqual(v, { name: 'شركة تجريبية', supplies: 'مراوح', website: 'https://example.test/x', tags: '#تكييف #تركيا', mark: 'good', note: 'سطر\nثانٍ' });
  assert.equal(readSupplier({ name: 'x', mark: 'best' }, false).error, 'mark');
  assert.equal(readSupplier({ name: 'x', website: 'javascript:alert(1)' }, false).error, 'website');
  assert.equal(readSupplier({ name: 'x', tags: 'a b c d e f' }, false).error, 'tags');
  assert.deepEqual(readSupplier({ city: 'بغداد' }, true), { city: 'بغداد' });
  assert.equal(readSupplier({ name: '' }, true).error, 'name');
  assert.ok(MARKS.some((m) => m.key === '') && KINDS.some((k) => k.key === 'rfq' && k.dir === 'out'));
});

test('a log entry needs a kind, a subject and a real date', () => {
  assert.equal(readEntry({ kind: 'x', subject: 'a', on_date: '2026-01-05' }).error, 'kind');
  assert.equal(readEntry({ kind: 'rfq', subject: ' ', on_date: '2026-01-05' }).error, 'subject');
  assert.equal(readEntry({ kind: 'rfq', subject: 'a', on_date: '2026-02-30' }).error, 'date');
  assert.equal(readEntry({ kind: 'rfq', subject: 'a', on_date: '2026-01-05', project_id: 'x' }).error, 'project');
  assert.deepEqual(readEntry({ kind: 'rfq', subject: ' مراوح ', on_date: '2026-01-05', project_id: '7' }),
    { kind: 'rfq', subject: 'مراوح', on_date: '2026-01-05', note: '', project_id: 7 });
});

test('the state comes only from the logged entries, per subject', () => {
  const e = (id, kind, subject, on_date, project_id = null) => ({ id, kind, subject, on_date, project_id });
  assert.equal(stateOf([]).state, 'none');
  assert.equal(stateOf([e(1, 'note', 'زيارة', '2026-01-01')]).state, 'none');
  const waiting = stateOf([e(1, 'rfq', 'مراوح', '2026-01-02'), e(2, 'followup', 'مراوح', '2026-01-04')]);
  assert.deepEqual([waiting.state, waiting.waiting, waiting.requests, waiting.last], ['waiting', ['مراوح'], 1, '2026-01-04']);
  assert.equal(stateOf([e(1, 'rfq', 'مراوح', '2026-01-02'), e(2, 'offer', 'مراوح', '2026-01-05')]).state, 'offered');
  // an offer on one subject does not close the request on another, nor the same subject in another project
  assert.deepEqual(stateOf([e(1, 'rfq', 'مراوح', '2026-01-02'), e(2, 'rfq', 'دكت', '2026-01-02'), e(3, 'offer', 'مراوح', '2026-01-05')]).waiting, ['دكت']);
  assert.equal(stateOf([e(1, 'rfq', 'مراوح', '2026-01-02', 3), e(2, 'offer', 'مراوح', '2026-01-05', 4)]).state, 'waiting');
  assert.equal(stateOf([e(1, 'rfq', 'مراوح', '2026-01-02'), e(2, 'declined', 'مراوح', '2026-01-03')]).state, 'declined');
  assert.equal(stateOf([e(1, 'rfq', 'مراوح', '2026-01-02'), e(2, 'reply', 'مراوح', '2026-01-03')]).state, 'replied');
  assert.equal(stateOf([e(1, 'rfq', 'مراوح', '2026-01-02'), e(2, 'bounced', 'مراوح', '2026-01-02')]).state, 'bounced');
  // order of the rows does not matter; a new request after an offer waits again
  assert.equal(stateOf([e(3, 'rfq', 'مراوح', '2026-01-09'), e(2, 'offer', 'مراوح', '2026-01-05'), e(1, 'rfq', 'مراوح', '2026-01-02')]).state, 'waiting');
});

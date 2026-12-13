// Unit tests for Maha's question selection (lib/retrieve.js), references and suggestion checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryTerms, stem, periodOf } from '../../src/lib/retrieve.js';
import { citedRefs } from '../../src/api/workspace-ai.js';
import { checkItem, DATE_RE, DECISION_RE } from '../../src/api/workspace-suggest.js';

test('search terms: fillers dropped, Arabic forms reduced to a common stem', () => {
  assert.deepEqual(queryTerms('ما المواصفة المعتمدة لمضخات المياه المبردة في المشروع؟'), ['مواصف', 'معتمد', 'مضخ', 'ميا', 'مبرد']);
  assert.deepEqual(queryTerms('المضخات'), queryTerms('مضخة'));
  assert.equal(stem('وبالتوريد'), 'توريد');
  assert.deepEqual(queryTerms('شنو اكو؟ هل لدينا'), [], 'a question of fillers only searches nothing');
  assert.ok(queryTerms('BMS و IE3').includes('bms'), 'Latin terms in lower case');
});

test('the period a question names, in Baghdad days', () => {
  const t = '2026-12-13T09:00:00Z'; // 12:00 in Baghdad
  const day = (ms) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
  let p = periodOf('ما المواعيد غدًا؟', t);
  assert.deepEqual([day(p.from), day(p.to)], ['2026-12-14', '2026-12-15']);
  p = periodOf('شنو عدنا الأسبوع الجاي', t);
  assert.deepEqual([day(p.from), day(p.to)], ['2026-12-20', '2026-12-27']);
  p = periodOf('ما المواعيد المهمة هذا الأسبوع؟', t);
  assert.deepEqual([day(p.from), day(p.to)], ['2026-12-13', '2026-12-20']);
  p = periodOf('الشهر القادم', t);
  assert.deepEqual([day(p.from), day(p.to)], ['2027-01-01', '2027-02-01'], 'the next calendar month');
  // words that only contain a period word are not periods
  for (const q of ['ما وضع مشروع بغداد؟', 'هل انتهى الطابق الخامس؟', 'متى الانتهاء؟', 'التقارير اليومية', 'منذ اشهر']) {
    p = periodOf(q, t);
    assert.deepEqual([day(p.from), day(p.to)], ['2026-12-06', '2026-12-27'], q);
  }
  p = periodOf('وباجر شنو عدنا؟', t);
  assert.deepEqual([day(p.from), day(p.to)], ['2026-12-14', '2026-12-15'], 'with و before it');
  p = periodOf('أين وصل المشروع؟', t);
  assert.deepEqual([day(p.from), day(p.to)], ['2026-12-06', '2026-12-27'], 'default: a week back, two weeks ahead');
});

test('references: only what was sent becomes a reference; anything else is removed', () => {
  const records = [{ uid: '01ABCDEFGHJKMNPQRSTVWXYZ01', title: 'سياسة', status: 'active' }];
  const files = [{ id: 7, name: 'عرض.pdf', folder_id: 3 }];
  const { answer, refs } = citedRefs('الضمان سنتان [سجل:01ABCDEFGHJKMNPQRSTVWXYZ01] والعرض [ملف: 7] وغيره [ملف:8] [سجل:01ZZZZZZZZZZZZZZZZZZZZZZZZ].', records, files);
  assert.equal(answer, 'الضمان سنتان [سجل:01ABCDEFGHJKMNPQRSTVWXYZ01] والعرض [ملف:7] وغيره.');
  assert.deepEqual(refs, { records: [{ uid: records[0].uid, title: 'سياسة', status: 'active' }], files: [{ id: 7, name: 'عرض.pdf', folder_id: 3 }] });
});

test('suggestion patterns: a date or a decision; not words that merely contain one', () => {
  assert.ok(DATE_RE.test('الاجتماع يوم الخميس'));
  assert.ok(DATE_RE.test('التسليم 15/12'));
  assert.ok(DATE_RE.test('باجر الساعة 9'));
  assert.ok(!DATE_RE.test('وصلنا بغداد بالسلامة'), '«غدا» inside «بغداد» is not a date');
  assert.ok(DECISION_RE.test('تم الاتفاق على السعر'));
  assert.ok(!DATE_RE.test('شكرًا') && !DECISION_RE.test('شكرًا'));
});

test('proposed items are checked against the batch', () => {
  const byId = new Map([[5, { id: 5, project_id: 2, created_at: '2026-12-10T08:00:00Z' }]]);
  assert.deepEqual(checkItem('event', { message_id: 5, title: 'اجتماع', category: 'meeting', date: '2026-12-11', time: '10:00' }, byId),
    { title: 'اجتماع', category: 'meeting', date: '2026-12-11', time: '10:00', project_id: 2 });
  assert.equal(checkItem('event', { message_id: 6, title: 'اجتماع', date: '2026-12-11' }, byId), null, 'a message not in the batch');
  assert.equal(checkItem('event', { message_id: 5, title: 'اجتماع', date: '2026-11-01' }, byId), null, 'before the message');
  assert.equal(checkItem('event', { message_id: 5, title: 'اجتماع', date: '2026-12-11', time: '25:00' }, byId).time, null, 'a bad time means all day');
  assert.equal(checkItem('event', { message_id: 5, title: 'اجتماع', category: 'party', date: '2026-12-11' }, byId).category, 'other');
  assert.equal(checkItem('memory', { message_id: 5, title: 'قرار', type: 'policy', body: 'نص' }, byId), null, 'project types only');
  assert.deepEqual(checkItem('memory', { message_id: 5, title: 'قرار', type: 'decision', body: 'نص القرار' }, byId), { title: 'قرار', type: 'decision', body: 'نص القرار', project_id: 2 });
});

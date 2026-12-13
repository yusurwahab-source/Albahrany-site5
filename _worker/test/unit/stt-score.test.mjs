// Unit tests for the transcription evaluation's scoring (test/stt-eval/score.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalise, wer, cer, termHits, scoreAll } from '../stt-eval/score.mjs';

test('normalisation: letters, digits, separators, «الـ» before English', () => {
  assert.equal(normalise('الـ Chiller الثانيةُ'), 'chiller الثانيه');
  assert.equal(normalise('١٢٠٬٠٠٠ دولار، ٣٠٪'), '120000 دولار 30%');
  assert.equal(normalise('يگولون چا'), 'يكولون جا');
  assert.equal(normalise('120,000 $'), '120000 $');
});

test('error rates', () => {
  assert.equal(wer('اكو ثلاث مضخات', 'اكو ثلاث مضخات'), 0);
  assert.equal(wer('اكو ثلاث مضخات', 'اكو 3 مضخات'), 1 / 3);
  assert.equal(cer('abc', 'abd'), 1 / 3);
});

test('key terms accept digits or words', () => {
  assert.deepEqual(termHits([['اثنعش', '12'], ['صمام', 'صمامات'], ['دولار', '$']], 'ناقصنا 12 صمام موازنه'), [true, true, false]);
});

test('the fixed sentences are well formed, and a perfect transcript scores 1', () => {
  const { sentences } = JSON.parse(readFileSync(new URL('../stt-eval/sentences.json', import.meta.url), 'utf8'));
  assert.equal(sentences.length, 30);
  assert.equal(new Set(sentences.map((s) => s.id)).size, 30);
  for (const s of sentences) {
    assert.ok(s.terms.length >= 2 && s.terms.every((t) => Array.isArray(t) && t.length), s.id);
    assert.ok(termHits(s.terms, s.text).every(Boolean), s.id + ': every term is in its own reference');
  }
  const perfect = scoreAll(sentences, Object.fromEntries(sentences.map((s) => [s.id, { text: s.text, language: 'ar' }])));
  assert.deepEqual([perfect.n, perfect.term_recall, perfect.wer], [30, 1, 0]);
});

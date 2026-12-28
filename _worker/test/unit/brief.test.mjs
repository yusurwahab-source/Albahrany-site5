import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readBrief, STAGES, BODY_MAX } from '../../src/lib/brief.js';

test('a summary needs a known stage and a text', () => {
  assert.deepEqual(readBrief({ stage: 'nope', body: 'x' }), { error: 'stage' });
  assert.deepEqual(readBrief({ stage: 'pricing', body: '  \n ' }), { error: 'body' });
  assert.deepEqual(readBrief({ stage: 'pricing', body: 'x'.repeat(BODY_MAX + 1) }), { error: 'body' });
  assert.deepEqual(readBrief(null), { error: 'stage' });
  assert.ok(STAGES.every((s) => s.key && s.label));
});

test('the text is kept as lines, tidied', () => {
  const v = readBrief({ stage: 'offer', body: '## الموجود  \r\n- عرض واحد\u0007\n\n\n\nفقرة' });
  assert.deepEqual(v, { stage: 'offer', body: '## الموجود\n- عرض واحد\n\nفقرة' });
});

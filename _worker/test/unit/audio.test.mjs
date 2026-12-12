// The voice-message check: format from the file's own bytes, length from the file itself.
// Fixtures: 2 s recordings made by the browser's own MediaRecorder (Edge: WebM/Opus 24 kbit/s and
// fragmented MP4/AAC, as older iPhones send) and a 70 s WebM made by ffmpeg (known-size clusters).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inspectAudio } from '../../src/lib/audio.js';

const fx = (name) => new Uint8Array(readFileSync(new URL('../fixtures/' + name, import.meta.url)));
const near = (ms, want, tol = 150) => assert.ok(Math.abs(ms - want) <= tol, ms + ' ms, expected about ' + want);

test('WebM/Opus from MediaRecorder: type and length', () => {
  const r = inspectAudio(fx('voice-2s.webm'));
  assert.equal(r.type, 'audio/webm');
  assert.equal(r.ext, 'webm');
  near(r.ms, 1900);
});

test('fragmented MP4/AAC from MediaRecorder: type and length from the fragments', () => {
  const r = inspectAudio(fx('voice-2s.m4a'));
  assert.equal(r.type, 'audio/mp4');
  assert.equal(r.ext, 'm4a');
  near(r.ms, 1920);
});

test('a WebM longer than a minute shows its real length', () => {
  near(inspectAudio(fx('voice-70s.webm')).ms, 70000, 300);
});

test('anything else is refused; a cut-off file still parses without throwing', () => {
  assert.equal(inspectAudio(new TextEncoder().encode('%PDF-1.4 not audio at all')), null);
  assert.equal(inspectAudio(new Uint8Array(4)), null);
  assert.equal(inspectAudio('not bytes'), null);
  const cut = fx('voice-2s.webm').slice(0, 300);
  assert.equal(inspectAudio(cut).type, 'audio/webm');
  const junk = new Uint8Array(2000); junk.set([0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal(inspectAudio(junk).ms, null);
});

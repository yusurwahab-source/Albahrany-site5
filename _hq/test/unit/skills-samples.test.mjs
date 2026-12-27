// Every skill builds its whole sample from invented content, with the packed skill, on every run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opts } from './skills.fixtures.mjs';
import { SKILLS } from '../../skills/build.mjs';
import { SAMPLES } from '../../skills/samples/index.mjs';
import { PACKAGES } from '../../src/lib/skills/packages.js';
import { CHECKED } from '../../src/lib/skills/checked.js';

test('every skill has a sample, and the record of its checks is of the package in use (run node skills/check.mjs after a change)', () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), Object.keys(SKILLS).sort());
  for (const skill of Object.keys(SKILLS)) assert.equal(CHECKED[skill]?.sha256, PACKAGES[skill].sha256, skill);
});

for (const [skill, make] of Object.entries(SAMPLES)) test(`${skill}: the sample is built and its checks pass, as recorded`, opts, () => {
  assert.deepEqual(make().checks, CHECKED[skill].checks);
});

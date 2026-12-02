// AT-7 (audit AS-12): Configuration's cohort motions fed no other page (the cohort chips, filters and the New team
// form read the MOTIONS constant), so editing them changed nothing. The dead controls are removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../ConfigurationPage.tsx', import.meta.url), 'utf8');

test('Configuration offers no cohort-motion controls', () => {
  assert.doesNotMatch(src, /Cohort motions/);
  assert.doesNotMatch(src, /updateMotion/);
});

test('Configuration still sets the certification target', () => {
  assert.match(src, /Certification target/);
});

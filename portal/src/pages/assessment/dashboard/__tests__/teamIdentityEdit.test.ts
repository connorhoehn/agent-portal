// Run with:  cd portal && node --test src/pages/assessment/dashboard/__tests__/teamIdentityEdit.test.ts
// Ledger AT-8 (AS-17): a team is renamed and its cohort changed in place on the scorecard header.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { teamIdentityBody } from '../scorecardLive.ts';

const team = { name: 'Northstar Payments', cohort: 'general' as const };

test('a rename or cohort change sends only what changed, with the version it read', () => {
  assert.deepEqual(teamIdentityBody(team, { name: ' Northstar Billing ' }, 'v1'), { name: 'Northstar Billing', expected_updated_at: 'v1' });
  assert.deepEqual(teamIdentityBody(team, { cohort: 'white_glove' }, undefined), { cohort: 'white_glove' });
  assert.equal(teamIdentityBody(team, { name: 'Northstar Payments' }, 'v1'), null);
  assert.equal(teamIdentityBody(team, { name: '   ' }, 'v1'), null);
});

test('the scorecard header wires the in-place edit, not a form', () => {
  const src = fs.readFileSync(new URL('../TeamScorecard.tsx', import.meta.url), 'utf8');
  // S-13: the header is the record frame's title band (`titleBand`), so the edit is passed as a prop object.
  assert.match(src, /onTitleChange: identity\.onTitleChange/);
  assert.match(src, /\{identity\.cohortPill\}/);
});

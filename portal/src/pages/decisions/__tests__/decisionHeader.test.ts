// Ledger W-4 (audit WP-13): once decided, the record's header names who made the
// call, not the decider it was assigned to, and no longer says who it waits on.
// Run with:  cd portal && node --test 'src/pages/decisions/__tests__/decisionHeader.test.ts'

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerFacts } from '../decisionFormat.ts';

const rel = () => '2 hours ago';
const assigned = { name: 'Sienna Garcia', title: 'Director' };

test('a waiting decision names its assigned decider and what it needs', () => {
  const f = headerFacts({ status: 'open', decidedAt: null, decidedBy: null }, assigned, 'org-leader', rel);
  assert.deepEqual(f.map((x) => [x.label, x.value]), [['Decider', 'Sienna Garcia, Director'], ['Needs', 'org-leader']]);
});

test('a decided one names who actually decided, and when, with no "Needs"', () => {
  const f = headerFacts({ status: 'resolved', decidedAt: new Date().toISOString(), decidedBy: { id: 'u-vera', name: 'Vera Green' } }, assigned, 'org-leader', rel);
  assert.deepEqual(f.map((x) => x.label), ['Decided by', 'Decided']);
  assert.equal(f[0]!.value, 'Vera Green');
  assert.ok(!f.some((x) => /Sienna/.test(x.value)));
});

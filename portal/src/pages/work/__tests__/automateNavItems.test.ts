import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automateItems } from '../automateNavItems.ts';

// Ledger W-11, audit WB-13: two pages were called "Changes", and the code review queue had no rail entry.
test('the rail names graph updates and code review apart', () => {
  const labels = automateItems('org-leader').map((i) => i.label);
  assert.ok(labels.includes('Graph updates'));
  assert.ok(labels.includes('Code review'));
  assert.ok(!labels.includes('Changes'));
  assert.equal(automateItems('org-leader').find((i) => i.label === 'Code review')?.path, '/admin/changes');
});

test('code review shows only for the roles its route lets in', () => {
  assert.ok(!automateItems('member').some((i) => i.label === 'Code review'));
  assert.ok(automateItems('sme').some((i) => i.label === 'Code review'));
});

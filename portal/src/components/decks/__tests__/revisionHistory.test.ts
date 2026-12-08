import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restoredLabel, revisionAuthor, revisionDescription } from '../decksModel.ts';

test('a version names who wrote it in words, never by id (AG-35)', () => {
  assert.equal(revisionAuthor('person:u-vera', 'u-vera'), 'you');
  assert.equal(revisionAuthor('operations:u-simone', 'u-vera'), 'a teammate');
  assert.equal(revisionAuthor('agent:orgiq', 'u-vera'), 'Milo');
  assert.equal(revisionAuthor('generated', null), 'Milo');
  assert.equal(revisionAuthor('run-20261130T230917Z-draft-review-deck', null), 'Milo');
  assert.equal(revisionAuthor('template:status', null), 'a template');
  assert.equal(revisionAuthor('something-else', null), null);
});

test('the history line carries label, author and time, and a restore says where it came from', () => {
  assert.equal(revisionDescription({ label: 'Agent proposal, applied', producedBy: 'agent:orgiq', createdAt: '30 Nov, 14:02' }, 'u-vera'), 'Agent proposal, applied · by Milo · 30 Nov, 14:02');
  assert.equal(revisionDescription({ label: 'Edited', producedBy: 'mystery' }, null), 'Edited');
  assert.equal(restoredLabel(1), 'Restored from v1');
});

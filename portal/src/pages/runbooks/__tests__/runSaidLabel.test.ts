// Ledger W-10 (audit WB-36): the run page says, of each runbook a run was given, whether it followed it,
// found it not applicable, or departed from it — in those words, not "did not follow it".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runbookSaid } from '../runbooksModel.ts';

test('what a run said of a runbook, in words a person reads', () => {
  assert.deepEqual(runbookSaid('yes'), { label: 'Followed it', tone: 'success' });
  assert.deepEqual(runbookSaid('partly'), { label: 'Departed from it', tone: 'warning' });
  assert.deepEqual(runbookSaid('no'), { label: 'Not applicable', tone: 'neutral' });
  assert.deepEqual(runbookSaid(null, true), { label: 'Loaded, not reported', tone: 'neutral' });
  assert.deepEqual(runbookSaid(null), { label: 'Not said', tone: 'neutral' });
});

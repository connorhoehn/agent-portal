// W-13 (WB-23): an empty "Your machine" list points at Computers; any other filter keeps "no run matches".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMachineRunsOnly } from '../runsModel.ts';

const none = { executor: '', initiative: '', outcome: '', debrief: '', workItem: '', runbook: '' };

test('only the machine filter set: the machine empty state applies', () => {
  assert.equal(isMachineRunsOnly({ ...none, executor: 'local' }, ''), true);
});

test('another filter, a search or another executor: the ordinary empty message stays', () => {
  assert.equal(isMachineRunsOnly({ ...none, executor: 'local', outcome: 'failed' }, ''), false);
  assert.equal(isMachineRunsOnly({ ...none, executor: 'local' }, 'deploy'), false);
  assert.equal(isMachineRunsOnly({ ...none, executor: 'fleet' }, ''), false);
  assert.equal(isMachineRunsOnly(none, ''), false);
});

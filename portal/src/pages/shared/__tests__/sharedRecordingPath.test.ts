// Ledger S-12: the shared recording's page is its own door, mounted outside the staff app, and its tab never
// says the staff portal's name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSharedRecordingPath, sharedRecordingTitle, sharedRecordingToken } from '../sharedRecordingPath.ts';

test('only /shared/recording, with or without a trailing slash, is the guest page', () => {
  assert.equal(isSharedRecordingPath('/shared/recording'), true);
  assert.equal(isSharedRecordingPath('/shared/recording/'), true);
  assert.equal(isSharedRecordingPath('/shared/recording/x'), false);
  assert.equal(isSharedRecordingPath('/social/recordings'), false);
  assert.equal(isSharedRecordingPath('/shared'), false);
});

test('the token comes from the fragment and must have a minted token\'s shape', () => {
  const token = 'a'.repeat(43);
  assert.equal(sharedRecordingToken(`#${token}`), token);
  assert.equal(sharedRecordingToken(''), null);
  assert.equal(sharedRecordingToken('#short'), null);
  assert.equal(sharedRecordingToken(`#${token}&x=1`), null);
});

test('the tab names the recording, never the portal', () => {
  assert.equal(sharedRecordingTitle(null), 'Shared recording');
  assert.equal(sharedRecordingTitle('Town hall'), 'Town hall · Shared recording');
});

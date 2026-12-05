// Run with:  cd portal && node --test src/hooks/__tests__/channelFiles.test.ts
//
// The Files tab refetches when a message carrying a file is removed (ledger S-2):
// a removal keeps the thread's length, so a key on the length alone left the
// removed file, and the tab's count, in place.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { filesRefetchKey } from '../useChannelFiles.ts';

const withFile = { id: 'm1', metadata: { attachments: [{ id: 'f1', url: '/api/uploads/f1' }] } };
const plain = { id: 'm2', metadata: {} };

test('removing a message that carried a file changes the key, though the thread keeps its length', () => {
  const before = filesRefetchKey([withFile, plain]);
  const after = filesRefetchKey([{ id: 'm1', metadata: { deleted: true }, deletedAt: '2026-12-05T10:00:00Z' }, plain]);
  assert.notEqual(before, after);
});

test('a file in the realtime shape (metadata.attachments) counts, as does the mapped shape', () => {
  assert.notEqual(filesRefetchKey([plain]), filesRefetchKey([{ id: 'm2', metadata: { attachments: [{ id: 'f2' }] } }]));
  assert.notEqual(filesRefetchKey([plain]), filesRefetchKey([{ id: 'm2', attachments: [{ id: 'f2' }] }]));
});

test('nothing changed, the same key: no refetch', () => {
  assert.equal(filesRefetchKey([withFile, plain]), filesRefetchKey([{ ...withFile }, { ...plain }]));
});

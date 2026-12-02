// Run with:  cd portal && node --test 'src/pages/social/__tests__/socialModeration.test.ts'
//
// A moderator's "Remove message" (ledger S-2, audit CM-8, CM-25): who is
// offered it comes from the channel read; the removed row names who removed
// it; the reason shows only when /removals gave it to this reader.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelSlugOf, moderationView, type SocialRemoval } from '../socialModeration.ts';

const removal: SocialRemoval = { messageId: 'm-2', moderatorId: 'u-mira', moderatorName: 'Mira Okafor', reason: 'Off-topic', removedAt: '2026-12-01T10:00:00Z' };
const theirs = { id: 'm-1', userId: 'u-theo', message: 'hello' };
const mine = { id: 'm-3', userId: 'u-lena', message: 'mine' };
const notice = { id: 'm-4', userId: 'u-theo', message: 'renamed', metadata: { channelNotice: true } };
const removed = { id: 'm-2', userId: 'u-theo', message: '', metadata: { deleted: true, moderation: { removedBy: 'u-mira', removedAt: '2026-12-01T10:00:00Z' } } };

test('only a channel, never a DM or team lobby, has a slug to moderate', () => {
  assert.equal(channelSlugOf('social:ch:design-reviews'), 'design-reviews');
  assert.equal(channelSlugOf('social:dm:u-a:u-b'), null);
  assert.equal(channelSlugOf('social:team:t1:general'), null);
});

test('the control is offered on other people\'s messages only when the channel read says this person may remove', () => {
  const may = moderationView({ userId: 'u-lena', mayRemove: true, removals: [] });
  assert.equal(may.canRemoveMessage(theirs), true);
  assert.equal(may.canRemoveMessage(mine), false);
  assert.equal(may.canRemoveMessage(notice), false);
  assert.equal(may.canRemoveMessage({ userId: 'u-theo' }), false);
  const mayNot = moderationView({ userId: 'u-theo', mayRemove: false, removals: [] });
  assert.equal(mayNot.canRemoveMessage({ ...mine, userId: 'u-lena' }), false);
});

test('a removed row is named by the moderator: from /removals, else the directory', () => {
  const author = moderationView({ userId: 'u-theo', mayRemove: false, removals: [removal], messages: [removed] });
  assert.deepEqual(author.moderatorNames, { 'u-mira': 'Mira Okafor' });
  const other = moderationView({ userId: 'u-farah', mayRemove: false, removals: [], messages: [removed], nameOf: (id) => (id === 'u-mira' ? 'Mira O.' : id) });
  assert.deepEqual(other.moderatorNames, { 'u-mira': 'Mira O.' });
});

test('the reason shows only when /removals gave it to this reader', () => {
  const author = moderationView({ userId: 'u-theo', mayRemove: false, removals: [removal] });
  assert.equal(author.moderationReason(removed), 'Reason: Off-topic');
  const other = moderationView({ userId: 'u-farah', mayRemove: false, removals: [] });
  assert.equal(other.moderationReason(removed), null);
});

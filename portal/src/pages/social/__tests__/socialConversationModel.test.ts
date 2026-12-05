// Run with:  cd portal && node --test 'src/pages/social/__tests__/*.test.ts'
//
// A conversation's composer never assumes its reader may post: `/agent` (which
// starts flows as the member) is offered only when the host says so.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelNoticeLine, conversationCommands } from '../socialConversationModel.ts';

const ALL = [{ trigger: '/summarize' }, { trigger: '/agent' }, { trigger: '/deck' }];
const triggers = (list: readonly { trigger: string }[]) => list.map((c) => c.trigger);

test('a host that says nothing, or says no, gets no /agent; only an explicit yes keeps it', () => {
  assert.deepEqual(triggers(conversationCommands(ALL, undefined)), ['/summarize', '/deck']);
  assert.deepEqual(triggers(conversationCommands(ALL, false)), ['/summarize', '/deck']);
  assert.deepEqual(triggers(conversationCommands(ALL, true)), ['/summarize', '/agent', '/deck']);
});

test('a channel notice is one system line naming its actor; any other message is not (ledger S-2)', () => {
  assert.equal(channelNoticeLine({ content: 'renamed the channel to #launch', userId: 'u-1',
    metadata: { displayName: 'Alex Rivera', channelNotice: { kind: 'renamed' } } }), 'Alex Rivera renamed the channel to #launch');
  assert.equal(channelNoticeLine({ content: 'archived the channel: done', displayName: 'Jo Park', metadata: { channelNotice: { kind: 'archived' } } }),
    'Jo Park archived the channel: done');
  // No name anywhere: never the raw user id.
  assert.equal(channelNoticeLine({ content: 'restored the channel', userId: 'u-9', metadata: { channelNotice: { kind: 'restored' } } }), 'Someone restored the channel');
  assert.equal(channelNoticeLine({ content: 'hello', displayName: 'Alex Rivera', metadata: { displayName: 'Alex Rivera' } }), null);
  assert.equal(channelNoticeLine({ content: 'hello' }), null);
});

test('an archived channel says it is read-only once, in the composer, not the generic line (ledger S-2)', async () => {
  const { conversationSubmitReason } = await import('../../../lib/composerSubmitReason.ts');
  const { ARCHIVED_READ_ONLY } = await import('../socialChat.ts');
  assert.equal(conversationSubmitReason({ destinationChosen: true, maySend: false, readOnlyReason: ARCHIVED_READ_ONLY, connected: true, offlineReason: 'x' }), ARCHIVED_READ_ONLY);
});

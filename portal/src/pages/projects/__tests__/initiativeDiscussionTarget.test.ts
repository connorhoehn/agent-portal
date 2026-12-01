// One conversation per initiative: a bound initiative's Discussion pane and
// composer are its channel; an unbound one keeps its own thread.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOT_A_MEMBER_REASON, discussionAccess, initiativeDiscussionTarget, noSocialAccessReason } from '../initiativeDiscussionTarget.ts';

const bound = (joined: boolean) => ({ data: { binding: { channel: 'social:ch:auth-migration', slug: 'auth-migration', name: 'Auth migration' }, joined }, error: null });

test('bound: the channel is the discussion, named by its slug; there is no second thread', () => {
  const t = initiativeDiscussionTarget({ projectId: 'p-auth-migration', socialAvailable: true, binding: bound(true) });
  assert.deepEqual(t, { kind: 'channel', channel: 'social:ch:auth-migration', slug: 'auth-migration', label: '#auth-migration', joined: true });
  assert.deepEqual(discussionAccess(t, { postMessage: true, onInitiative: false }), { maySend: true, reason: null },
    'posting takes Social\'s rule (PostMessage and membership), not the thread\'s writers');
  assert.equal(discussionAccess(t, { postMessage: false, onInitiative: true }).maySend, false);
});

test('bound, not a member: read-only with the channel\'s own reason', () => {
  const t = initiativeDiscussionTarget({ projectId: 'p-auth-migration', socialAvailable: true, binding: bound(false) });
  assert.equal(t.kind, 'channel');
  const access = discussionAccess(t, { postMessage: true, onInitiative: true });
  assert.equal(access.maySend, false);
  assert.equal(access.reason, `You are not a member of #auth-migration. ${NOT_A_MEMBER_REASON}`);
});

test('unbound, no Social grant, or an unreadable binding: the initiative\'s own thread, as before', () => {
  const thread = { kind: 'thread', channel: 'orgiq:initiative:p-x', label: 'Initiative discussion' };
  assert.deepEqual(initiativeDiscussionTarget({ projectId: 'p-x', socialAvailable: true, binding: { data: { binding: null, joined: false }, error: null } }), thread);
  assert.deepEqual(initiativeDiscussionTarget({ projectId: 'p-x', socialAvailable: false, binding: bound(true) }), thread);
  assert.deepEqual(initiativeDiscussionTarget({ projectId: 'p-x', socialAvailable: true, binding: { data: null, error: 'HTTP 500' } }), thread);
  assert.deepEqual(discussionAccess(thread as never, { postMessage: true, onInitiative: false }),
    { maySend: false, reason: 'You can read messages. Only this initiative\'s owner and contributors can post here.' });
});

test('W-5: a contributor posts in the thread whatever their role; someone off the initiative reads it', () => {
  const thread = { kind: 'thread', channel: 'orgiq:initiative:p-x', label: 'Initiative discussion' } as const;
  assert.deepEqual(discussionAccess(thread as never, { postMessage: false, onInitiative: true }), { maySend: true, reason: null });
  assert.equal(discussionAccess(thread as never, { postMessage: true, onInitiative: false }).maySend, false);
});

test('no Social grant, bound: a read-only notice in the pane, never the old thread (leftovers 2)', () => {
  const home = (slug: string | null) => ({ data: { channel: slug ? { slug } : null }, error: null });
  const t = initiativeDiscussionTarget({ projectId: 'p-auth-migration', socialAvailable: false, binding: null, home: home('auth-migration') });
  assert.deepEqual(t, {
    kind: 'elsewhere', slug: 'auth-migration', label: '#auth-migration',
    reason: "This initiative's discussion is in #auth-migration in Social. You don't have Social access.",
  });
  assert.equal(noSocialAccessReason('#auth-migration'), (t as { reason: string }).reason);
  assert.deepEqual(discussionAccess(t, { postMessage: true, onInitiative: true }), { maySend: false, reason: (t as { reason: string }).reason },
    'nothing to post to: the composer offers no initiative thread');
  // Unbound (or a private channel, which reads as unbound): the initiative's own thread, as before.
  assert.equal(initiativeDiscussionTarget({ projectId: 'p-x', socialAvailable: false, binding: null, home: home(null) }).kind, 'thread');
  // While the read is out, nothing is mounted; a failed read keeps the thread.
  assert.deepEqual(initiativeDiscussionTarget({ projectId: 'p-x', socialAvailable: false, binding: null, home: { data: null, error: null } }), { kind: 'loading' });
  assert.equal(initiativeDiscussionTarget({ projectId: 'p-x', socialAvailable: false, binding: null, home: { data: null, error: 'HTTP 500' } }).kind, 'thread');
  // A viewer WITH Social never reads the home: the binding decides, as before.
  assert.equal(initiativeDiscussionTarget({ projectId: 'p-auth-migration', socialAvailable: true, binding: bound(true), home: home('auth-migration') }).kind, 'channel');
});

test('while the binding is read, nothing is mounted (never one conversation, then the other)', () => {
  const t = initiativeDiscussionTarget({ projectId: 'p-auth-migration', socialAvailable: true, binding: { data: null, error: null } });
  assert.deepEqual(t, { kind: 'loading' });
  assert.equal(discussionAccess(t, { postMessage: true, onInitiative: true }).maySend, false);
});

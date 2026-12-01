import { test } from 'node:test';
import assert from 'node:assert/strict';
import { messageLanding } from '../messageLanding.ts';

test('a bell link lands on the message it names (S-1, CM-13)', () => {
  assert.equal(messageLanding(new URLSearchParams('message=3f2a-91')), '3f2a-91');
  assert.equal(messageLanding(new URLSearchParams('view=chat&message=seed-general-4')), 'seed-general-4');
});

test('no message, or something that is not a message id, lands on the conversation', () => {
  assert.equal(messageLanding(new URLSearchParams('')), null);
  assert.equal(messageLanding(new URLSearchParams('message=')), null);
  assert.equal(messageLanding(new URLSearchParams('message=a"]b')), null);
  assert.equal(messageLanding(new URLSearchParams(`message=${'x'.repeat(201)}`)), null);
});

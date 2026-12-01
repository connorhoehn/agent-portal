// Ledger C-30 (CA-11, CM-65): /join/ with a trailing slash is the candidate's page too (it mounted the staff app and its
// "Nothing lives at /join/"), and the candidate's tab names the interview instead of "Work Portal".
import test from 'node:test';
import assert from 'node:assert/strict';
import { guestTitle, isGuestPath } from '../guestPath.ts';

test('the guest page answers /join with or without its trailing slash, and nothing else', () => {
  assert.equal(isGuestPath('/join'), true);
  assert.equal(isGuestPath('/join/'), true);
  for (const p of ['/', '/joined', '/join/x', '/interviews/join', '//join']) assert.equal(isGuestPath(p), false, p);
});

test('the candidate\'s tab names the interview, never the staff portal', () => {
  assert.equal(guestTitle('Senior Backend Engineer'), 'Senior Backend Engineer interview');
  assert.equal(guestTitle(null), 'Your interview');
  assert.doesNotMatch(guestTitle(undefined), /Work|Portal|Candidates/);
});

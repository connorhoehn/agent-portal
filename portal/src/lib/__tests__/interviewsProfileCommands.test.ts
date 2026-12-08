import test from 'node:test';
import assert from 'node:assert/strict';
import { profileCommandPhrases, profileScopeNote, profileTabFor } from '../interviewsProfileCommands.ts';

test('CO-8: the candidate profile composer shows the tabs the reader has, and Activity only for a role that reads it', () => {
  assert.deepEqual(profileCommandPhrases(false), ['show rounds', 'show résumé', 'show resume', 'show recordings']);
  assert.ok(profileCommandPhrases(true).includes('show activity'));
  assert.deepEqual(profileTabFor('Show Résumé', false), { tab: 'resume', label: 'Résumé' });
  assert.deepEqual(profileTabFor('show resume', false), { tab: 'resume', label: 'Résumé' });
  assert.equal(profileTabFor('show activity', false), null);
  assert.deepEqual(profileTabFor('show activity', true), { tab: 'activity', label: 'Activity' });
  assert.equal(profileTabFor('delete candidate', true), null);
  assert.match(profileScopeNote(false), /Nothing typed here changes the candidate/);
  assert.match(profileScopeNote(true), /never done by a typed command/);
});

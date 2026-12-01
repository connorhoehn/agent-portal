// AT-5 / AS-39: the Configuration page asks before a target-level change
// re-grades teams, and says who last changed the configuration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../../../lib/writeJson.ts';
import { configurationChangedLine, targetChangePrompt } from '../configurationGate.ts';

test('a 409 from the target-level gate becomes the confirmation sentence', () => {
  const err = new HttpError(409, 'Changing the target from Level 3 to Level 4 changes the headline of 2 teams. Confirm to save.', {
    gate: 'target-level', confirmFlag: 'confirm_target_change',
  });
  assert.equal(targetChangePrompt(err), 'Changing the target from Level 3 to Level 4 changes the headline of 2 teams. Confirm to save.');
});

test('any other failure is not a confirmation', () => {
  assert.equal(targetChangePrompt(new HttpError(409, 'conflict')), null);
  assert.equal(targetChangePrompt(new HttpError(403, 'nope', { gate: 'target-level' })), null);
  assert.equal(targetChangePrompt(new Error('boom')), null);
});

test('the last-changed line names the person and the time', () => {
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-12-01T12:00:00Z');
  try {
    assert.equal(
      configurationChangedLine({ updated_at: '2026-12-01T11:00:00Z', updated_by_name: 'Priya Raman' }),
      'Last changed by Priya Raman, 1h ago.',
    );
    assert.equal(configurationChangedLine({ updated_at: '2026-12-01T11:00:00Z', updated_by_name: null }), 'Last changed 1h ago.');
    assert.equal(configurationChangedLine({ updated_at: undefined, updated_by_name: undefined }), null);
  } finally {
    Date.now = realNow;
  }
});

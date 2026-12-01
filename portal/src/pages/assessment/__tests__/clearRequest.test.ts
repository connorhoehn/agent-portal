// AT-1 / AS-1: what "Clear selected" removes. The body's shape against the
// route is tested in middleware (routes/__tests__/assessment-clear-contract.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearSubmissionsBody, clearTargetsFor } from '../submissions/clearRequest.ts';

test('a chosen submission is cleared with every revision, so its row leaves the list', () => {
  const targets = clearTargetsFor([
    { teamId: 'TEAM-002', current: { envelope_id: 'r3' }, superseded: [{ envelope_id: 'r2' }, { envelope_id: 'r1' }] },
    { teamId: 'TEAM-003', current: { envelope_id: 'only' }, superseded: [] },
  ]);
  assert.deepEqual(targets, [
    { team_id: 'TEAM-002', envelope_id: 'r3' },
    { team_id: 'TEAM-002', envelope_id: 'r2' },
    { team_id: 'TEAM-002', envelope_id: 'r1' },
    { team_id: 'TEAM-003', envelope_id: 'only' },
  ]);
  assert.deepEqual(clearSubmissionsBody(targets.slice(0, 1)), { targets: [{ team_id: 'TEAM-002', envelope_id: 'r3' }], reset: true });
});

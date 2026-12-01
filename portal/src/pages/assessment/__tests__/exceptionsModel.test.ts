// AT-1: the N/A exceptions dialog (AS-24, AS-34).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXCEPTION_REASON_CLAMP, EXCEPTION_REASON_MIN_WIDTH, EXCEPTION_ROW_HEIGHT, decideException } from '../dashboard/exceptionsModel.ts';

test('AS-24: the Reason cell is clamped to two lines at a readable width, so the actions stay in view', () => {
  assert.equal(EXCEPTION_ROW_HEIGHT, 'content');
  assert.equal(EXCEPTION_REASON_CLAMP, 2);
  assert.equal(EXCEPTION_REASON_MIN_WIDTH, '16rem');
});

test('AS-34: a decision refreshes the dialog and the team behind it', async () => {
  const sent: Array<{ url: string; body: unknown }> = [];
  let list = 0;
  let team = 0;
  await decideException(
    async (url, _method, body) => { sent.push({ url, body }); return {}; },
    'TEAM-001', 'ci/cd', 'approved',
    [() => { list += 1; }, () => { team += 1; }],
  );
  assert.deepEqual(sent, [{ url: '/api/assessment/teams/TEAM-001/exceptions/ci%2Fcd', body: { status: 'approved' } }]);
  assert.equal(list, 1);
  assert.equal(team, 1);
});

test('AS-34: a refused decision refreshes nothing', async () => {
  let refreshed = 0;
  await assert.rejects(decideException(async () => { throw new Error('409'); }, 'TEAM-001', 'd', 'denied', [() => { refreshed += 1; }]));
  assert.equal(refreshed, 0);
});

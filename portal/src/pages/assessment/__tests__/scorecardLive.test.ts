// AT-5 / AS-36: an open scorecard refetches when someone else changes the team
// or a run on it finishes, and a lead change carries the version it was made against.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadSaveBody, scorecardRefetchNotice } from '../dashboard/scorecardLive.ts';

const changed = { type: 'team.changed' as const, team_id: 't1', by: 'u2', by_name: 'Jonas Lindqvist', what: 'assessment_lead', updated_at: '2026-12-01T10:00:00Z', ts: '2026-12-01T10:00:00Z' };

test("someone else's change to this team refetches and names them", () => {
  assert.equal(scorecardRefetchNotice(changed, 't1', 'u1'), 'Jonas Lindqvist changed this team. The scorecard is up to date.');
});

test('my own change, another team, or an unrelated event does not', () => {
  assert.equal(scorecardRefetchNotice(changed, 't1', 'u2'), null);
  assert.equal(scorecardRefetchNotice(changed, 't9', 'u1'), null);
  assert.equal(scorecardRefetchNotice({ type: 'run.started', run_id: 'r', command: 'c', team_id: 't1', ts: '' }, 't1', 'u1'), null);
});

test('a finished run on this team refetches', () => {
  assert.equal(
    scorecardRefetchNotice({ type: 'run.completed', run_id: 'r', command: 'score-team', team_id: 't1', summary: 's', ts: '' }, 't1', 'u1'),
    'A score-team run finished on this team. The scorecard is up to date.',
  );
  assert.equal(scorecardRefetchNotice({ type: 'run.completed', run_id: 'r', command: 'c', team_id: 't2', summary: 's', ts: '' }, 't1', 'u1'), null);
});

test('the lead save carries the version the page was opened at', () => {
  assert.deepEqual(leadSaveBody(' Dana Ko ', '2026-12-01T09:00:00Z'), { assessment_lead: 'Dana Ko', expected_updated_at: '2026-12-01T09:00:00Z' });
  assert.deepEqual(leadSaveBody('Dana Ko', undefined), { assessment_lead: 'Dana Ko' });
});

test('an event replayed from before the page opened is not news', () => {
  assert.equal(scorecardRefetchNotice(changed, 't1', 'u1', '2026-12-01T11:00:00Z'), null);
  assert.ok(scorecardRefetchNotice(changed, 't1', 'u1', '2026-12-01T09:00:00Z'));
});

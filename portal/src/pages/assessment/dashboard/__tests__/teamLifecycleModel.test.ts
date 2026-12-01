// AT-3: the scorecard's lifecycle words — which menu items a role gets, what
// the reset confirmation names, and the "Previous result" line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  lifecycleDate, previousLevels, previousResultCounts, previousResultLine, resetConfirmLines, teamActionKeys,
} from '../teamLifecycleModel.ts';

test('an assessor gets no Reset or Archive; a lead gets both', () => {
  assert.deepEqual(teamActionKeys({ canDeck: true, canScore: true, canLifecycle: false }), ['deck', 'lead']);
  assert.deepEqual(teamActionKeys({ canDeck: true, canScore: true, canLifecycle: true }), ['deck', 'lead', 'reset', 'archive']);
});

test('the reset confirmation names what is kept, what is closed and cleared, and who is told', () => {
  const lines = resetConfirmLines({ openQuestions: 6, lead: 'Jonas Lindqvist' }).join(' ');
  assert.match(lines, /previous result/);
  assert.match(lines, /change history and the evidence stay/);
  assert.match(lines, /6 open follow-up questions/);
  assert.match(lines, /exceptions, approved or pending, are cleared/);
  assert.match(lines, /Jonas Lindqvist, the team's lead, is told/);
  assert.match(resetConfirmLines({ openQuestions: 1, lead: '' }).join(' '), /The 1 open follow-up question and/);
});

test('the previous result reads as counts, a line and per-dimension levels', () => {
  const prev = {
    reset_at: '2026-12-01T10:00:00.000Z', reset_by: 'Jonas Lindqvist',
    dimensions: [
      { dimension_id: '1', level: 3, is_na: false },
      { dimension_id: '2', level: null, is_na: true },
      { dimension_id: '3', level: null, is_na: false },
    ],
  };
  assert.equal(lifecycleDate(prev.reset_at), '1 Dec 2026');
  assert.equal(previousResultCounts(prev), '1 of 3 assessed, 1 N/A');
  assert.equal(previousResultLine(prev), 'Previous result: 1 of 3 assessed, 1 N/A · reset by Jonas Lindqvist, 1 Dec 2026');
  assert.deepEqual(previousLevels(prev).map((d) => d.label), ['L3', 'N/A', '—']);
});

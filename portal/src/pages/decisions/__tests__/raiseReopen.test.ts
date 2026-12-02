import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyOf, showReopenControl } from '../decisionFormat.ts';
import { raiseBody, raiseProblem } from '../raiseDecisionModel.ts';

const base = {
  id: 'd-1', topic: 'Ship on Fridays', summary: null, status: 'open', projectId: 'p-a', decidedAt: null,
  participants: [], options: [], viewerMayDecide: true,
} as never;

test('a reopened decision says who reopened it and why in its history (W-4, WP-13)', () => {
  const d = { ...(base as object), history: [
    { id: '2', kind: 'reopened', at: '2026-12-02T10:00:00Z', by: { id: 'p-1', name: 'Nina Rivera' }, rationale: 'Fridays clash with the freeze' },
    { id: '1', kind: 'recorded', at: '2026-12-01T10:00:00Z', by: { id: 'p-1', name: 'Nina Rivera' }, rationale: '', source: 'manual' },
  ] } as never;
  const h = historyOf(d, null, 'A');
  assert.equal(h[0]!.label, 'Reopened');
  assert.equal(h[0]!.detail, 'Nina Rivera: Fridays clash with the freeze');
});

test('Reopen shows for a settled decision to someone who may decide it', () => {
  const can = () => true;
  assert.equal(showReopenControl({ status: 'resolved', viewerMayDecide: true }, can), true);
  assert.equal(showReopenControl({ status: 'rejected', viewerMayDecide: true }, can), true);
  assert.equal(showReopenControl({ status: 'open', viewerMayDecide: true }, can), false);
  assert.equal(showReopenControl({ status: 'resolved', viewerMayDecide: false }, can), false);
  assert.equal(showReopenControl({ status: 'resolved', viewerMayDecide: true }, () => false), false);
});

test('raising a decision: the body the route takes, and what is missing (WP-8)', () => {
  const form = { title: ' Which judge ', context: ' Rubric ready. ', options: ['Keep', ' ', 'Switch'], deciderId: 'p-013' };
  assert.deepEqual(raiseBody('p-llm', form, 'wi-1'), {
    initiativeId: 'p-llm', statement: 'Which judge', state: 'waiting', source: 'manual',
    context: 'Rubric ready.', options: ['Keep', 'Switch'], deciderId: 'p-013', workItemId: 'wi-1',
  });
  assert.deepEqual(raiseBody('p-llm', { title: 'Q', context: '', options: [], deciderId: '' }, null), {
    initiativeId: 'p-llm', statement: 'Q', state: 'waiting', source: 'manual',
  });
  assert.match(raiseProblem({ title: '', context: '', options: [], deciderId: '' })!, /what needs deciding/);
  assert.match(raiseProblem({ title: 'Q', context: '', options: ['only one'], deciderId: '' })!, /two options/);
  assert.equal(raiseProblem({ title: 'Q', context: '', options: [], deciderId: '' }), null);
});

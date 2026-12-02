import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appliedSummary, proposalCard, restoredTurn, type RecordActionProposal } from '../recordActions.ts';

const proposal = (over: Partial<RecordActionProposal> = {}): RecordActionProposal => ({
  kind: 'proposal', reply: 'Here is the change.', engine: 'offline', chargeRunId: null, dropped: [],
  operations: [
    { n: 1, action: 'work_item.set_status', args: { workItemId: 'wi-1', status: 'in_progress' }, line: 'Move to In progress on bug "Logout"', record: { type: 'work_item', id: 'wi-1', title: 'Logout' } },
    { n: 2, action: 'work_item.set_priority', args: { workItemId: 'wi-1', priority: 'high' }, line: 'Set priority to high on bug "Logout"', record: { type: 'work_item', id: 'wi-1', title: 'Logout' } },
  ],
  ...over,
});

describe('the record-action proposal card (CO-2)', () => {
  it('lists each change as a sentence and offers Apply when the person may make them', () => {
    const card = proposalCard(proposal());
    assert.deepEqual(card.lines, ['Move to In progress on bug "Logout".', 'Set priority to high on bug "Logout".', 'Nothing changes until you click Apply.']);
    assert.deepEqual(card.refusals, []);
    assert.equal(card.nothingToConfirm, false);
    assert.equal(card.applicable.length, 2);
  });

  it('puts what the person cannot do in the card\'s refusals, and says there is nothing to confirm when nothing is left', () => {
    const refusal = 'Only this item\'s assignee, or one of its initiative\'s people who can dispatch work, can change it.';
    const card = proposalCard(proposal({ operations: proposal().operations.map(o => ({ ...o, refusal })) }));
    assert.equal(card.refusals[0], `Move to In progress on bug "Logout": you can't. ${refusal}`);
    assert.equal(card.refusals.length, 2);
    assert.deepEqual(card.applicable, []);
    assert.equal(card.nothingToConfirm, true);
    assert.deepEqual(card.lines, ['Nothing here can be applied by you.']);
  });

  it('a mixed proposal: the applicable change in the detail, the refused one in refusals', () => {
    const ops = proposal().operations;
    const card = proposalCard(proposal({ operations: [ops[0]!, { ...ops[1]!, refusal: 'Only its assignee can change it.' }] }));
    assert.deepEqual(card.lines, ['Move to In progress on bug "Logout".', 'Nothing changes until you click Apply.']);
    assert.deepEqual(card.refusals, ['Set priority to high on bug "Logout": you can\'t. Only its assignee can change it.']);
    assert.equal(card.nothingToConfirm, false);
  });

  it('names what the agent proposed but could not do', () => {
    const card = proposalCard(proposal({ dropped: [{ n: 3, action: 'work_item.delete', reason: 'not something the agent can do here' }] }));
    assert.ok(card.lines.includes('Left out: not something the agent can do here.'));
  });

  it('sums up an Apply: what changed and what was refused', () => {
    assert.deepEqual(appliedSummary([
      { n: 1, action: 'work_item.set_status', line: 'Move to In progress on bug "Logout"', ok: true, said: 'Done.' },
      { n: 2, action: 'work_item.set_priority', line: 'Set priority to high on bug "Logout"', ok: false, said: 'Only its assignee can change it.' },
    ]), { tone: 'warning', lines: ['Done: Move to In progress on bug "Logout".', 'Refused: Set priority to high on bug "Logout". Only its assignee can change it.'] });
  });
});

describe('the palette lists the registry (CO-2, AG-8)', () => {
  it('offers each registry action that has a sentence to finish, and nothing the registry does not list', async () => {
    const { paletteActions } = await import('../recordActions.ts');
    const rows = paletteActions([
      { name: 'work_item.set_status', record: 'work_item', label: 'Set a work item\'s status' },
      { name: 'decision.decide', record: 'decision', label: 'Decide a decision' },
      { name: 'decision.raise', record: 'decision', label: 'Raise a decision' },
    ]);
    assert.deepEqual(rows.map(r => [r.label, r.starter]), [
      ['Set a work item\'s status', 'Move the … story to in review'],
      ['Raise a decision', 'Raise a decision on … with options … or …'],
    ]);
  });
});

describe('a change whose route needs a reason (CO-2 slice 2)', () => {
  const cancel = proposal({ operations: [
    { n: 1, action: 'work_item.set_status', args: { workItemId: 'wi-1', status: 'cancelled' }, line: 'Cancel story "Login"', record: { type: 'work_item', id: 'wi-1', title: 'Login' }, needsReason: { field: 'cancelReason', ask: 'Why is it cancelled?' } },
  ] });
  it('asks for the reason on that operation and holds Apply until it is given', () => {
    const empty = proposalCard(cancel, {});
    assert.deepEqual(empty.askReasons.map(a => [a.n, a.ask]), [[1, 'Why is it cancelled?']]);
    assert.equal(empty.reasonsMissing, true);
    assert.equal(empty.lines[0], 'Cancel story "Login". Say why below.');
    const filled = proposalCard(cancel, { 1: 'It duplicates the SSO story' });
    assert.equal(filled.reasonsMissing, false);
    assert.deepEqual(filled.applicable[0]!.args, { workItemId: 'wi-1', status: 'cancelled', cancelReason: 'It duplicates the SSO story' });
    assert.equal(filled.lines[0], 'Cancel story "Login": It duplicates the SSO story.');
  });
  it('does not ask for a reason on a change the person may not make', () => {
    const card = proposalCard(proposal({ operations: cancel.operations.map(o => ({ ...o, refusal: 'No.' })) }), {});
    assert.deepEqual(card.askReasons, []);
    assert.equal(card.reasonsMissing, false);
  });
});

describe('a kept proposal after a reload (CO-2 slice 2)', () => {
  it('comes back pending with its operations, or as a record of what was applied, by whom and when', () => {
    const pending = restoredTurn({ proposalId: 'prop-1', question: 'Move it', contextLabel: 'Auth Migration', proposal: proposal(), state: 'pending', createdAt: '2026-12-02T10:00:00Z' }, 'sess-1');
    assert.deepEqual([pending.id, pending.state, pending.proposalId, pending.sessionId, pending.proposal.operations.length], ['prop-1', 'waiting', 'prop-1', 'sess-1', 2]);
    const applied = restoredTurn({ proposalId: 'prop-2', question: 'Move it', contextLabel: null, proposal: proposal(), state: 'applied', createdAt: '2026-12-02T10:00:00Z',
      by: 'Vera Green', at: '2026-12-02T10:05:00Z', results: [{ n: 1, action: 'work_item.set_status', line: 'Move', ok: true, said: 'Done.' }, { n: 2, action: 'work_item.set_priority', line: 'Raise', ok: false, said: 'No.' }] }, 'sess-1');
    assert.equal(applied.state, 'applied');
    assert.equal(applied.applied?.length, 2);
    assert.equal(applied.by, 'Vera Green');
    const discarded = restoredTurn({ proposalId: 'prop-3', question: 'Move it', contextLabel: null, proposal: proposal(), state: 'discarded', createdAt: '2026-12-02T10:00:00Z', by: 'Vera Green', at: '2026-12-02T10:05:00Z' }, 'sess-1');
    assert.equal(discarded.state, 'discarded');
  });
});

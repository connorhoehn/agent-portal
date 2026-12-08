// Ledger CO-2: the Approvals input sends decision words to the agent's access actions, and
// nothing is recorded until the person applies the proposal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appliedSentence, decisionResult, looksLikeAccessDecision } from '../accessDecisions.ts';

test('decision words go to the agent; search and open stay table commands', () => {
  for (const t of ['approve Rhea\'s SME request', 'Reject req-0001 because no', 'ask Rhea why she needs it', 'revoke Nora\'s SME grant']) assert.equal(looksLikeAccessDecision(t), true, t);
  for (const t of ['open req-0001', 'search sme', 'refresh', 'ask the team']) assert.equal(looksLikeAccessDecision(t), false, t);
});

test('a proposal is one operation per decision; a refusal is held and a missing reason is asked on its line', async () => {
  const line = 'Approve Rhea Diaz\'s OrgIQ SME request at the manager step';
  const offered = decisionResult({ kind: 'proposal', operations: [{ n: 1, action: 'access.approve', args: { requestId: 'r' }, line }], dropped: [] }, async ops => `applied ${ops.length}`);
  assert.match(offered.message, /Nothing changes until you apply it/);
  assert.equal(offered.confirmation, undefined);
  assert.equal(offered.proposal?.title, 'Apply this decision?');
  assert.deepEqual(offered.proposal?.operations, [{ id: 1, label: line }]);
  assert.equal(await offered.proposal?.apply({}), 'applied 1');

  const mixed = decisionResult({ kind: 'proposal', dropped: [], operations: [
    { n: 1, action: 'access.approve', args: { requestId: 'a' }, line, refusal: 'This request is not waiting on your decision.' },
    { n: 2, action: 'access.reject', args: { requestId: 'b' }, line: 'Reject Y', needsReason: { field: 'reason', ask: 'Why is it rejected? The requester is told' } },
  ] }, async ops => JSON.stringify(ops.map(op => op.args)));
  assert.equal(mixed.proposal?.operations[0]?.held, 'This request is not waiting on your decision.');
  assert.equal(mixed.proposal?.operations[1]?.needsReason?.ask, 'Why is it rejected? The requester is told');
  assert.equal(await mixed.proposal?.apply({ '2': 'Not needed' }), '[{"requestId":"b","reason":"Not needed"}]');

  const refused = decisionResult({ kind: 'proposal', operations: [{ n: 1, action: 'access.approve', args: {}, line, refusal: 'This request is not waiting on your decision.' }], dropped: [] }, async () => '');
  assert.equal(refused.proposal?.title, 'Nothing to apply');
  assert.match(refused.message, /Nothing was changed\./);
  assert.equal(decisionResult({ kind: 'advise', note: 'Nothing is waiting on your decision.' }, async () => '').message, 'Nothing is waiting on your decision. Nothing was changed.');
});

test('applied results read as one sentence', () => {
  assert.equal(appliedSentence([{ n: 1, line: 'Approve X', ok: true, said: 'Done.' }, { n: 2, line: 'Reject Y', ok: false, said: 'Refused.' }]), 'Approve X: done. Reject Y: not applied. Refused.');
});

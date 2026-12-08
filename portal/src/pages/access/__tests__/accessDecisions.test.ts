// Ledger CO-2: the Approvals input sends decision words to the agent's access actions, and
// nothing is recorded until the person applies the proposal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appliedSentence, decisionResult, looksLikeAccessDecision } from '../accessDecisions.ts';

test('decision words go to the agent; search and open stay table commands', () => {
  for (const t of ['approve Rhea\'s SME request', 'Reject req-0001 because no', 'ask Rhea why she needs it', 'revoke Nora\'s SME grant']) assert.equal(looksLikeAccessDecision(t), true, t);
  for (const t of ['open req-0001', 'search sme', 'refresh', 'ask the team']) assert.equal(looksLikeAccessDecision(t), false, t);
});

test('a proposal is offered to apply; a refusal or a missing reason is said and nothing is offered', async () => {
  const line = 'Approve Rhea Diaz\'s OrgIQ SME request at the manager step';
  const offered = decisionResult({ kind: 'proposal', operations: [{ n: 1, action: 'access.approve', args: { requestId: 'r' }, line }], dropped: [] }, async ops => `applied ${ops.length}`);
  assert.match(offered.message, /Nothing changes until you apply it/);
  assert.equal(offered.confirmation?.label, 'Apply');
  assert.equal(await offered.confirmation?.confirm(), 'applied 1');
  const refused = decisionResult({ kind: 'proposal', operations: [{ n: 1, action: 'access.approve', args: {}, line, refusal: 'This request is not waiting on your decision.' }], dropped: [] }, async () => '');
  assert.equal(refused.confirmation, undefined);
  assert.match(refused.message, /not waiting on your decision\. Nothing was changed\./);
  const reasonless = decisionResult({ kind: 'proposal', operations: [{ n: 1, action: 'access.reject', args: {}, line, needsReason: { field: 'reason', ask: 'Why is it rejected? The requester is told' } }], dropped: [] }, async () => '');
  assert.match(reasonless.message, /after "because"/);
  assert.equal(decisionResult({ kind: 'advise', note: 'Nothing is waiting on your decision.' }, async () => '').message, 'Nothing is waiting on your decision. Nothing was changed.');
});

test('applied results read as one sentence', () => {
  assert.equal(appliedSentence([{ n: 1, line: 'Approve X', ok: true, said: 'Done.' }, { n: 2, line: 'Reject Y', ok: false, said: 'Refused.' }]), 'Approve X: done. Reject Y: not applied. Refused.');
});

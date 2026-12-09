// Ledger CO-2 (audit AG-1, AG-3, AG-8): the initiative's typed record actions.
//
//   GET  /api/graph/projects/:id/actions             the registry's actions (the palette and the voice list these),
//                                                    and canChange: whether this person can apply any of them here
//   POST /api/graph/projects/:id/actions/proposal    { instruction, sessionId?, refines? } → a proposal card, a question, or an advise-only line; writes nothing;
//                                                     `refines` names a waiting proposal a follow-up changes (the new card says `replaces`)
//                                                     { operations: [{ action, args }] } → the same check of typed operations (the voice, AG-8)
//   POST /api/graph/projects/:id/actions/apply       { operations: [{ action, args }], proposalId?, sessionId? } → each applied as the person through its own route
//   GET  /api/graph/projects/:id/actions/proposals?sessionId=   the asker's proposals in that conversation, in their latest state
//   POST /api/graph/projects/:id/actions/proposals/:proposalId/discard  { sessionId } → the asker's pending proposal, discarded
//
// A proposal made with a `sessionId` is kept with that conversation's
// transcript (lib/record-actions/proposals.ts), so a reload brings it back; only
// the asker reads it, and one already applied, discarded or refused is refused (409).
//
// Apply is all or nothing: a change that cannot be made (refused, a move the
// board does not allow, a record removed or moved, or a record changed since the
// proposal: stale) stops the whole list before any write, and each line says why;
// a route that refuses midway has the earlier changes put back. Each made change
// carries its `undo`, which the card's Undo sends back here with the value it set
// as `before`, so an Undo after someone else changed the record is stale too.
//
// The gate is reading work (ViewWorkItems). Who may do each change is the
// existing route's call: apply sends every operation into that route as the
// person (lib/record-actions/dispatch.ts), so this router adds no authority.

import { Router } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { requireAction, resolveSession } from '../lib/authz.js';
import { actionCatalogue, MAX_RECORD_OPERATIONS } from '../lib/record-actions/registry.js';
import { applyOperations, checkOperations, type CheckedOperation } from '../lib/record-actions/check.js';
import { MAX_REQUEST_CHARS, proposeRecordActions, proposeTypedOperations } from '../lib/record-actions/propose.js';
import { looksLikeFollowUp } from '../lib/record-actions/mapper.js';
import { findProposal, listProposals, personName, recordOutcome, saveProposal, validSessionId } from '../lib/record-actions/proposals.js';
import { memoryActor } from '../lib/memory-actor.js';
import { stewardsInitiative } from '../lib/initiative-scope.js';
import { ownsOrOrgWide } from '../lib/initiative-manage.js';

/** Proposals being applied right now, so two clicks cannot both get past the already-applied check. */
const applying = new Set<string>();

export const recordActionsRouter = Router();
const readGate = requireAction('ViewWorkItems');

recordActionsRouter.get('/:id/actions', readGate, asyncHandler(async (req, res) => {
  // canChange: whether the agent's proposals here can be applied by this person at all, so the
  // composer can say "ask, or say what to change" or that the agent only advises. It is the
  // registry's widest authority: one of the initiative's people (every work write and the notes),
  // or its owner and the org-wide roles (closing and reopening). Each Apply still checks its own.
  const session = resolveSession(req);
  const initiativeId = String(req.params['id']);
  const canChange = !!session && (await stewardsInitiative(session, initiativeId) || await ownsOrOrgWide(session, initiativeId));
  res.json({ actions: actionCatalogue(), canChange });
}));

recordActionsRouter.post('/:id/actions/proposal', readGate, asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  if (!session) { res.status(401).json({ error: 'Unauthenticated', code: 'SESSION_INVALID' }); return; }
  const { instruction, operations } = (req.body ?? {}) as Record<string, unknown>;
  const initiativeId = String(req.params['id']);
  // Either words to draft from (the pane) or typed operations (the voice, AG-8), never both.
  if (operations !== undefined) {
    if (instruction !== undefined) throw new ValidationError('send an instruction or operations, not both');
    if (!Array.isArray(operations) || !operations.length || operations.length > MAX_RECORD_OPERATIONS) {
      throw new ValidationError(`operations must list 1–${MAX_RECORD_OPERATIONS} changes`);
    }
    const typed = await proposeTypedOperations(session, initiativeId, operations);
    if (!typed) { res.status(404).json({ error: 'Initiative not found' }); return; }
    res.json(typed);
    return;
  }
  if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > MAX_REQUEST_CHARS) {
    throw new ValidationError(`instruction must be 1–${MAX_REQUEST_CHARS} characters`);
  }
  const sessionId = (req.body ?? {})['sessionId'];
  const actorId = memoryActor(session);
  // A follow-up while a proposal waits for Apply refines it ("make it critical instead", "also put it in the
  // next sprint", "drop the second one"): the new card replaces the old, which is kept as discarded.
  const refines = (req.body ?? {})['refines'];
  let prior: Awaited<ReturnType<typeof findProposal>> = null;
  if (typeof refines === 'string' && validSessionId(sessionId) && actorId && looksLikeFollowUp(instruction)) {
    const found = await findProposal(actorId, sessionId, initiativeId, refines);
    if (found?.state === 'pending') prior = found;
  }
  const answer = await proposeRecordActions(session, initiativeId, instruction.trim(),
    prior?.proposal.operations.map((o) => ({ action: o.action, args: o.args })));
  if (!answer) { res.status(404).json({ error: 'Initiative not found' }); return; }
  if (answer.kind !== 'proposal' || !validSessionId(sessionId) || !actorId) { res.json(answer); return; }
  if (prior) {
    answer.replaces = prior.proposalId;
    await recordOutcome({ actorId, sessionId, initiativeId, proposalId: prior.proposalId, state: 'discarded', by: 'your follow-up' });
  }
  const label = (req.body ?? {})['contextLabel'];
  const proposalId = await saveProposal({
    actorId, sessionId, initiativeId, question: instruction.trim(), proposal: answer,
    contextLabel: typeof label === 'string' && label.trim() ? label.trim().slice(0, 200) : null,
  });
  res.json({ ...answer, proposalId, sessionId });
}));

recordActionsRouter.post('/:id/actions/apply', readGate, asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  if (!session) { res.status(401).json({ error: 'Unauthenticated', code: 'SESSION_INVALID' }); return; }
  const operations = (req.body ?? {})['operations'];
  if (!Array.isArray(operations) || !operations.length || operations.length > MAX_RECORD_OPERATIONS) {
    throw new ValidationError(`operations must list 1–${MAX_RECORD_OPERATIONS} changes`);
  }
  const initiativeId = String(req.params['id']);
  const { proposalId, sessionId } = (req.body ?? {}) as Record<string, unknown>;
  const actorId = memoryActor(session);
  let kept: { proposalId: string; sessionId: string } | null = null;
  let stored: Awaited<ReturnType<typeof findProposal>> = null;
  if (proposalId !== undefined) {
    if (typeof proposalId !== 'string' || !validSessionId(sessionId) || !actorId) throw new ValidationError('proposalId goes with the sessionId it was made in');
    stored = await findProposal(actorId, sessionId, initiativeId, proposalId);
    if (!stored) { res.status(404).json({ error: 'No such proposal' }); return; }
    if (stored.state !== 'pending' || applying.has(proposalId)) {
      res.status(409).json({ error: stored.state === 'discarded' ? 'This proposal was discarded; ask again to change something.'
        : stored.state === 'refused' ? 'This proposal could not be applied; ask again for a fresh one.'
          : applying.has(proposalId) ? 'This proposal is being applied.' : 'This proposal was already applied.' });
      return;
    }
    kept = { proposalId, sessionId };
    applying.add(proposalId);
  }
  try {
    // The list is checked again here: the card's copy is the client's, and it is not trusted.
    const checked = await checkOperations(operations, initiativeId);
    // The value each change expects to find (CO-2 edge cases): the kept proposal's own copy when there is one,
    // else what the caller sent as `before` (an Undo sends the value it set). A record changed since is stale.
    const sent = operations as unknown[];
    const expected = (op: CheckedOperation): unknown => {
      if (stored) {
        const match = stored.proposal.operations.find((o) => o.action === op.action && sameArgs(o.args, op.args));
        if (match) return match.before;
      }
      const raw = sent[op.n - 1];
      return raw && typeof raw === 'object' && 'before' in raw ? (raw as Record<string, unknown>)['before'] : undefined;
    };
    const outcome = await applyOperations(req, checked.operations, initiativeId, { dropped: checked.dropped, expected });
    if (kept && actorId) {
      await recordOutcome({ actorId, ...kept, initiativeId, state: outcome.applied ? 'applied' : 'refused', by: await personName(session), results: outcome.results });
    }
    res.json({ ...outcome, dropped: checked.dropped });
  } finally {
    if (kept) applying.delete(kept.proposalId);
  }
}));

/** The proposal's arguments are all in the applied ones (a reason typed on the card is added, nothing else). */
function sameArgs(proposed: Record<string, unknown>, sent: Record<string, unknown>): boolean {
  return Object.entries(proposed).every(([k, v]) => JSON.stringify(sent[k]) === JSON.stringify(v));
}

recordActionsRouter.get('/:id/actions/proposals', readGate, asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  const actorId = memoryActor(session);
  if (!session || !actorId) { res.status(401).json({ error: 'Unauthenticated', code: 'SESSION_INVALID' }); return; }
  const sessionId = req.query['sessionId'];
  if (!validSessionId(sessionId)) throw new ValidationError('sessionId names the conversation');
  res.json({ proposals: await listProposals(actorId, sessionId, String(req.params['id'])) });
}));

recordActionsRouter.post('/:id/actions/proposals/:proposalId/discard', readGate, asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  const actorId = memoryActor(session);
  if (!session || !actorId) { res.status(401).json({ error: 'Unauthenticated', code: 'SESSION_INVALID' }); return; }
  const sessionId = (req.body ?? {})['sessionId'];
  if (!validSessionId(sessionId)) throw new ValidationError('sessionId names the conversation');
  const initiativeId = String(req.params['id']);
  const proposalId = String(req.params['proposalId']);
  const found = await findProposal(actorId, sessionId, initiativeId, proposalId);
  if (!found) { res.status(404).json({ error: 'No such proposal' }); return; }
  if (found.state !== 'pending' || applying.has(proposalId)) { res.status(409).json({ error: `This proposal was already ${found.state === 'pending' ? 'being applied' : found.state}.` }); return; }
  await recordOutcome({ actorId, sessionId, initiativeId, proposalId, state: 'discarded', by: await personName(session) });
  res.json({ ok: true });
}));

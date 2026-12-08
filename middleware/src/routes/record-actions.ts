// Ledger CO-2 (audit AG-1, AG-3, AG-8): the initiative's typed record actions.
//
//   GET  /api/graph/projects/:id/actions             the registry's actions (the palette and the voice list these),
//                                                    and canChange: whether this person can apply any of them here
//   POST /api/graph/projects/:id/actions/proposal    { instruction } → a proposal card, a question, or an advise-only line; writes nothing
//                                                     { operations: [{ action, args }] } → the same check of typed operations (the voice, AG-8)
//   POST /api/graph/projects/:id/actions/apply       { operations: [{ action, args }], proposalId?, sessionId? } → each applied as the person through its own route
//   GET  /api/graph/projects/:id/actions/proposals?sessionId=   the asker's proposals in that conversation, in their latest state
//   POST /api/graph/projects/:id/actions/proposals/:proposalId/discard  { sessionId } → the asker's pending proposal, discarded
//
// A proposal made with a `sessionId` is kept with that conversation's
// transcript (lib/record-actions/proposals.ts), so a reload brings it back; only
// the asker reads it, and one already applied or discarded is refused (409).
//
// The gate is reading work (ViewWorkItems). Who may do each change is the
// existing route's call: apply sends every operation into that route as the
// person (lib/record-actions/dispatch.ts), so this router adds no authority.

import { Router } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { requireAction, resolveSession } from '../lib/authz.js';
import { actionCatalogue, MAX_RECORD_OPERATIONS } from '../lib/record-actions/registry.js';
import { applyOperations, checkOperations } from '../lib/record-actions/check.js';
import { MAX_REQUEST_CHARS, proposeRecordActions, proposeTypedOperations } from '../lib/record-actions/propose.js';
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
  const answer = await proposeRecordActions(session, initiativeId, instruction.trim());
  if (!answer) { res.status(404).json({ error: 'Initiative not found' }); return; }
  const sessionId = (req.body ?? {})['sessionId'];
  const actorId = memoryActor(session);
  if (answer.kind !== 'proposal' || !validSessionId(sessionId) || !actorId) { res.json(answer); return; }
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
  if (proposalId !== undefined) {
    if (typeof proposalId !== 'string' || !validSessionId(sessionId) || !actorId) throw new ValidationError('proposalId goes with the sessionId it was made in');
    const found = await findProposal(actorId, sessionId, initiativeId, proposalId);
    if (!found) { res.status(404).json({ error: 'No such proposal' }); return; }
    if (found.state !== 'pending' || applying.has(proposalId)) {
      res.status(409).json({ error: found.state === 'discarded' ? 'This proposal was discarded; ask again to change something.' : 'This proposal was already applied.' });
      return;
    }
    kept = { proposalId, sessionId };
    applying.add(proposalId);
  }
  try {
    // The list is checked again here: the card's copy is the client's, and it is not trusted.
    const checked = await checkOperations(operations, initiativeId);
    const results = await applyOperations(req, checked.operations, initiativeId);
    if (kept && actorId) await recordOutcome({ actorId, ...kept, initiativeId, state: 'applied', by: await personName(session), results });
    res.json({ results, dropped: checked.dropped });
  } finally {
    if (kept) applying.delete(kept.proposalId);
  }
}));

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

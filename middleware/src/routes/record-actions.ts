// Ledger CO-2 (audit AG-1, AG-3, AG-8): the initiative's typed record actions.
//
//   GET  /api/graph/projects/:id/actions             the registry's actions (the palette and the voice list these)
//   POST /api/graph/projects/:id/actions/proposal    { instruction } → a proposal card, a question, or an advise-only line; writes nothing
//   POST /api/graph/projects/:id/actions/apply       { operations: [{ action, args }] } → each applied as the person through its own route
//
// The gate is reading work (ViewWorkItems). Who may do each change is the
// existing route's call: apply sends every operation into that route as the
// person (lib/record-actions/dispatch.ts), so this router adds no authority.

import { Router } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { requireAction, resolveSession } from '../lib/authz.js';
import { actionCatalogue, MAX_RECORD_OPERATIONS } from '../lib/record-actions/registry.js';
import { applyOperations, checkOperations } from '../lib/record-actions/check.js';
import { MAX_REQUEST_CHARS, proposeRecordActions } from '../lib/record-actions/propose.js';

export const recordActionsRouter = Router();
const readGate = requireAction('ViewWorkItems');

recordActionsRouter.get('/:id/actions', readGate, (_req, res) => {
  res.json({ actions: actionCatalogue() });
});

recordActionsRouter.post('/:id/actions/proposal', readGate, asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  if (!session) { res.status(401).json({ error: 'Unauthenticated', code: 'SESSION_INVALID' }); return; }
  const instruction = (req.body ?? {})['instruction'];
  if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > MAX_REQUEST_CHARS) {
    throw new ValidationError(`instruction must be 1–${MAX_REQUEST_CHARS} characters`);
  }
  const answer = await proposeRecordActions(session, String(req.params['id']), instruction.trim());
  if (!answer) { res.status(404).json({ error: 'Initiative not found' }); return; }
  res.json(answer);
}));

recordActionsRouter.post('/:id/actions/apply', readGate, asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  if (!session) { res.status(401).json({ error: 'Unauthenticated', code: 'SESSION_INVALID' }); return; }
  const operations = (req.body ?? {})['operations'];
  if (!Array.isArray(operations) || !operations.length || operations.length > MAX_RECORD_OPERATIONS) {
    throw new ValidationError(`operations must list 1–${MAX_RECORD_OPERATIONS} changes`);
  }
  const initiativeId = String(req.params['id']);
  // The list is checked again here: the card's copy is the client's, and it is not trusted.
  const checked = await checkOperations(operations, initiativeId);
  const results = await applyOperations(req, checked.operations, initiativeId);
  res.json({ results, dropped: checked.dropped });
}));

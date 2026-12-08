// Ledger CO-2: the Access tenant's decisions through typed actions, the agent
// proposing and the person applying (lib/record-actions/access.ts).
//
//   GET  /api/access/actions            the access actions, and canChange: whether this person can apply any
//   POST /api/access/actions/proposal   { instruction } or { operations } → a card of checked operations, or a line of advice; writes nothing
//   POST /api/access/actions/apply      { operations } → checked again, each applied as the person through its own route
//
// Mounted behind requireTenant('access'). Reading is ViewAccess; every write is
// the existing route's, dispatched as the person, so this router adds no authority.

import { Router } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { requireAction, resolveSession } from '../lib/authz.js';
import { MAX_RECORD_OPERATIONS } from '../lib/record-actions/registry.js';
import { MAX_REQUEST_CHARS } from '../lib/record-actions/propose.js';
import { accessCanChange, accessCatalogue, applyAccessOperations, checkAccessOperations, proposeAccessDecision } from '../lib/record-actions/access.js';

export const accessActionsRouter = Router();
const readGate = requireAction('ViewAccess');

const operationsOf = (body: unknown): unknown[] => {
  const operations = (body as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(operations) || !operations.length || operations.length > MAX_RECORD_OPERATIONS) {
    throw new ValidationError(`operations must list 1–${MAX_RECORD_OPERATIONS} changes`);
  }
  return operations;
};

accessActionsRouter.get('/', readGate, asyncHandler(async (req, res) => {
  res.json({ actions: accessCatalogue(), canChange: await accessCanChange(resolveSession(req)) });
}));

accessActionsRouter.post('/proposal', readGate, asyncHandler(async (req, res) => {
  const { instruction, operations } = (req.body ?? {}) as Record<string, unknown>;
  if (operations !== undefined) {
    if (instruction !== undefined) throw new ValidationError('send an instruction or operations, not both');
    res.json({ kind: 'proposal', ...await checkAccessOperations(req, operationsOf(req.body)) });
    return;
  }
  if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > MAX_REQUEST_CHARS) {
    throw new ValidationError(`instruction must be 1–${MAX_REQUEST_CHARS} characters`);
  }
  res.json(await proposeAccessDecision(req, instruction.trim()));
}));

accessActionsRouter.post('/apply', readGate, asyncHandler(async (req, res) => {
  // The card's copy is the client's and is not trusted: the list is checked again here.
  const checked = await checkAccessOperations(req, operationsOf(req.body));
  res.json({ results: await applyAccessOperations(req, checked.operations), dropped: checked.dropped });
}));

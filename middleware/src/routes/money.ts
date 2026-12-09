// The money plan and the money said in words (lib/money-picture.ts,
// lib/record-actions/money.ts, providers/money-plan.ts).
//
//   GET  /api/money/picture     the period's one picture: total, the bots' floor, the
//                               discretionary remainder, initiatives and people, changes,
//                               requests. The budgets read tier; below it, 403.
//   GET  /api/money/mine        the caller's own budget, its forecast, what drew on it
//                               (with links), and their requests. Every signed-in person.
//   GET  /api/money/fund        what the discretionary remainder can still fund, ranked,
//                               and each initiative's cost so far and remaining estimate.
//   GET  /api/money/requests    this period's requests (all for the budgets tier, else your own)
//   POST /api/money/proposal    { instruction } | { operations } → a card; writes nothing
//   POST /api/money/apply       { operations } → checked again, then applied as the person
//
// Mounted behind requireTenant('orgiq') and a session floor in index.ts.

import { Router } from 'express';
import { AppError, asyncHandler, ValidationError } from '../lib/async-handler.js';
import { resolveSession } from '../lib/authz.js';
import { canReadBudgets } from '../lib/budget-read-tier.js';
import { fundView, moneyPicture, myMoney } from '../lib/money-picture.js';
import { listRequests } from '../providers/money-plan.js';
import { displayNameForSubject } from '../providers/identity.js';
import { applyMoneyOperations, checkMoneyOperations, proposeMoney } from '../lib/record-actions/money.js';

export const moneyRouter = Router();

const MAX_OPS = 10;
const MAX_CHARS = 2000;

function sessionOf(req: Parameters<typeof resolveSession>[0]) {
  const session = resolveSession(req);
  if (!session) throw new AppError(401, 'Unauthenticated');
  return session;
}

moneyRouter.get('/picture', asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  if (!await canReadBudgets(session)) { res.status(403).json({ error: 'The whole picture is for budget holders; your own is on My spend.', gate: 'budgets-read' }); return; }
  res.set('Cache-Control', 'no-store');
  res.json(await moneyPicture());
}));

moneyRouter.get('/mine', asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  res.set('Cache-Control', 'no-store');
  res.json(await myMoney(session.sub));
}));

moneyRouter.get('/fund', asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  if (!await canReadBudgets(session)) { res.status(403).json({ error: 'Only budget holders weigh the remainder.', gate: 'budgets-read' }); return; }
  res.set('Cache-Control', 'no-store');
  res.json(await fundView());
}));

moneyRouter.get('/requests', asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const all = await canReadBudgets(session);
  const rows = await listRequests(all ? {} : { requesterId: session.sub });
  res.set('Cache-Control', 'no-store');
  res.json({ requests: rows.map((r) => ({ ...r, requesterName: displayNameForSubject(r.requesterId), decidedByName: displayNameForSubject(r.decidedBy) })) });
}));

const operationsOf = (body: unknown): unknown[] => {
  const operations = (body as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(operations) || !operations.length || operations.length > MAX_OPS) throw new ValidationError(`operations must list 1–${MAX_OPS} changes`);
  return operations;
};

moneyRouter.post('/proposal', asyncHandler(async (req, res) => {
  sessionOf(req);
  const { instruction, operations } = (req.body ?? {}) as Record<string, unknown>;
  if (operations !== undefined) { res.json({ kind: 'proposal', ...await checkMoneyOperations(req, operationsOf(req.body)) }); return; }
  if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > MAX_CHARS) throw new ValidationError(`instruction must be 1–${MAX_CHARS} characters`);
  res.json(await proposeMoney(req, instruction.trim()));
}));

moneyRouter.post('/apply', asyncHandler(async (req, res) => {
  sessionOf(req);
  // The card's copy is the client's and is not trusted: checked again here.
  const checked = await checkMoneyOperations(req, operationsOf(req.body));
  res.json({ results: await applyMoneyOperations(req, checked.operations), dropped: checked.dropped });
}));

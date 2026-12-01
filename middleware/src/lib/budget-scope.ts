// Where a ManageBudgets holder may allocate (docs/next-steps.md §9 item 8a).
//
// org-leader, hr-admin and admin allocate across the whole program. A
// program-owner holds ManageBudgets too, but only within the initiatives they
// own: an initiative's allocation, its run limits and its sprint envelopes
// (routes/budgets.ts, routes/grants.ts). Reads are unchanged.
//
// Cedar is asked with `ownsInitiative` so the program-owner forbid
// (seeds/roles/orgiq/program-owner.cedar) decides in production; the route
// refuses on its own as well, because the local seed matrix ignores `when`
// clauses. authz.ts is loaded lazily for the reason lib/agent-actions.ts
// gives: it drags config.ts into the graph of every suite that imports this.

import type { Request, Response } from 'express';
import { ownsInitiative } from './initiative-scope.js';

/** The roles scoped to their own initiatives' budgets. */
export const INITIATIVE_SCOPED_BUDGET_ROLES = ['program-owner'];

/**
 * True to go on. Answers the 403 itself: `NOT_INITIATIVE_OWNER` when a
 * program-owner writes the budget of an initiative they do not own.
 */
export async function requireBudgetScope(req: Request, res: Response, initiativeId: string): Promise<boolean> {
  const { resolveSession, isAllowed } = await import('./authz.js');
  const session = resolveSession(req);
  if (!session || !INITIATIVE_SCOPED_BUDGET_ROLES.includes(session.role)) return true;
  const owns = await ownsInitiative(session, initiativeId);
  const allowed = await isAllowed(session, 'ManageBudgets', { ownsInitiative: owns });
  if (owns && allowed) return true;
  res.status(403).json({
    error: 'a program owner allocates budget only on initiatives they own',
    code: 'NOT_INITIATIVE_OWNER', action: 'ManageBudgets', role: session.role, initiativeId,
  });
  return false;
}

/** Roles above a program owner: org-wide, so a program owner never writes their personal budget. */
const ABOVE_PROGRAM_OWNER = ['org-leader', 'hr-admin', 'admin'];

/**
 * True to go on. The personal-budget form of the same rule (ledger P-14): a
 * program owner sets, replaces or removes a personal budget only for a person
 * on an initiative they own, and never for someone holding a higher role in
 * any tenant. Org-wide roles are not narrowed. Any lookup that cannot be
 * answered refuses. Answers the 403 itself.
 */
export async function requireUserBudgetScope(req: Request, res: Response, userId: string): Promise<boolean> {
  const { resolveSession } = await import('./authz.js');
  const session = resolveSession(req);
  if (!session || !INITIATIVE_SCOPED_BUDGET_ROLES.includes(session.role)) return true;
  const refuse = (error: string, code: string): false => {
    res.status(403).json({ error, code, action: 'ManageBudgets', role: session.role, userId });
    return false;
  };
  try {
    const [{ getUser }, { listInitiativeMemberships }] = await Promise.all([
      import('../providers/identity.js'), import('../providers/projects.js'),
    ]);
    const [caller, target] = await Promise.all([getUser(session.sub), getUser(userId, { authoritative: true })]);
    // An unknown target falls through to the route's own 404.
    if (!target) return true;
    if (Object.values(target.grants ?? {}).flat().some((role) => ABOVE_PROGRAM_OWNER.includes(role))) {
      return refuse('a program owner never sets or removes the personal budget of an org leader, program operator or admin', 'HIGHER_ROLE');
    }
    const callerPerson = caller?.personId ?? null;
    const targetPerson = target.personId ?? null;
    if (callerPerson && targetPerson) {
      const [owned, theirs] = await Promise.all([listInitiativeMemberships(callerPerson), listInitiativeMemberships(targetPerson)]);
      const ownedIds = new Set(owned.filter((m) => m.membership === 'owner').map((m) => m.id));
      if (theirs.some((m) => ownedIds.has(m.id))) return true;
    }
  } catch (err) {
    console.warn(`[budget-scope] could not resolve the personal-budget scope for ${userId}:`, (err as Error).message);
  }
  return refuse('a program owner sets personal budgets only for people on an initiative they own', 'NOT_ON_OWNED_INITIATIVE');
}

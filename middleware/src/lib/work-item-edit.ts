// Who may change a work item, and which of its fields (ledger W-5).
//
// Two people may write an item:
// - someone who holds DispatchAgentRun (the board's write authority) and is one
//   of the item's initiative's people (owner, contributor, or an org-wide role):
//   every field, as before;
// - the item's own assignee, whatever their role: the fields of their own work
//   (ASSIGNEE_FIELDS). Points, cost, sprint, parent and who holds it stay with
//   the first group, because they move money (the estimate and the allocation
//   brake read the points) or rearrange the initiative's plan.
//
// Anyone else who can read the item stays read-only on it. The initiative read
// (routes/projects.ts) hands the portal the caller's person and this list, so the
// page enables exactly what this rule allows.

import type { Session } from './session.js';

export const ASSIGNEE_FIELDS = ['status', 'priority', 'title', 'description', 'labels', 'prUrl', 'prStatus'] as const;

type ScopeResponse = { status: (n: number) => { json: (b: unknown) => void } };

async function deps() {
  const [authz, scope, identity] = await Promise.all([
    import('./authz.js'),
    import('./initiative-scope.js'),
    import('../providers/identity.js'),
  ]);
  return { isAllowed: authz.isAllowed, scope, getUser: identity.getUser };
}

/** The caller's linked person, or null (no session, no user, no link, failed read). */
export async function callerPersonId(session: Session | null | undefined): Promise<string | null> {
  if (!session?.sub) return null;
  try {
    const { getUser } = await deps();
    return (await getUser(session.sub))?.personId ?? null;
  } catch {
    return null;
  }
}

/**
 * May this caller write `fields` on `item`? Answers the refusal itself (403);
 * true means go on. A dispatcher off the initiative who is not the assignee gets
 * requireInitiativeScope's own NOT_ON_INITIATIVE answer.
 */
export async function itemEditAllowed(
  req: { session?: Session | null },
  res: ScopeResponse,
  item: { projectId: string; assigneeId: string | null },
  fields: string[],
): Promise<boolean> {
  const { isAllowed, scope } = await deps();
  const session = req.session ?? null;
  const dispatcher = !!session && await isAllowed(session, 'DispatchAgentRun');
  if (dispatcher && await scope.stewardsInitiative(session, item.projectId)) return true;
  const personId = await callerPersonId(session);
  if (personId && item.assigneeId === personId) {
    const outside = fields.filter((f) => !(ASSIGNEE_FIELDS as readonly string[]).includes(f));
    if (outside.length === 0) return true;
    res.status(403).json({
      error: `as this item's assignee you can change its ${ASSIGNEE_FIELDS.join(', ')}; ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} for the initiative's people who dispatch work`,
      code: 'ASSIGNEE_FIELDS_ONLY', fields: outside,
    });
    return false;
  }
  if (dispatcher) return scope.requireInitiativeScope(req, res, item.projectId, { action: 'change work' });
  res.status(403).json({
    error: 'only this item\'s assignee, or one of its initiative\'s people who can dispatch work, can change it',
    code: 'NOT_ASSIGNEE', ...(session?.role ? { role: session.role } : {}),
  });
  return false;
}

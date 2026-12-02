// Ledger W-4 (audit WP-6): who may manage an initiative's own record.
//
// Renaming it and rewriting its summary belong to the people who may dispatch
// work on it: DispatchAgentRun and one of the initiative's people (owner,
// contributor or an org-wide role), the rule every work write uses. Closing and
// reopening it is the stricter call naming its owner already carries: its
// owner or an org-wide role (the demo identity counts as one under
// INSECURE_DEV_MODE). The initiative read returns `manage` from here, so the
// page shows exactly what the server will allow.

import type { Session } from './session.js';
import { isAllowed } from './authz.js';
import { ORG_WIDE_INITIATIVE_ROLES, ownsInitiative, stewardsInitiative } from './initiative-scope.js';
import { DEMO_SUB } from './demo-sub.js';
import { insecureDevMode } from './insecure-dev-mode.js';

export interface InitiativeManage { edit: boolean; close: boolean }

/** Whether the caller is the initiative's owner or holds an org-wide role. */
export async function ownsOrOrgWide(session: Session | null, id: string): Promise<boolean> {
  if (session?.role && ORG_WIDE_INITIATIVE_ROLES.includes(session.role)) return true;
  if (session?.sub === DEMO_SUB && insecureDevMode()) return true;
  return ownsInitiative(session, id);
}

export async function initiativeManageFor(session: Session | null, id: string): Promise<InitiativeManage> {
  if (!session || !await isAllowed(session, 'DispatchAgentRun')) return { edit: false, close: false };
  if (!await stewardsInitiative(session, id)) return { edit: false, close: false };
  return { edit: true, close: await ownsOrOrgWide(session, id) };
}

type Res = { status: (n: number) => { json: (b: unknown) => void } };

/** A closed initiative takes no new work or sprints: answers 409 and returns
    false. A failed read lets the write go on (the initiative's own checks
    still run), so a pre-migration cluster is not locked. */
export async function refuseIfClosed(res: Res, initiativeId: string): Promise<boolean> {
  let closed = false;
  try {
    closed = await (await import('../providers/projects.js')).initiativeClosed(initiativeId);
  } catch { closed = false; }
  if (!closed) return true;
  res.status(409).json({ error: 'This initiative is closed; reopen it to add work', code: 'INITIATIVE_CLOSED', initiativeId });
  return false;
}

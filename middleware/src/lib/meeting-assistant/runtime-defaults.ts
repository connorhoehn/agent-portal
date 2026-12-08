// The runtime's default sides when none is injected: the directory, a person's roles, Cedar and the decide rule.
// Split out of orchestrator.ts (M-7); the runtime itself is the class chain call-lifecycle → call-lines → tool-turns → call-watch.
import { getUser, listUsers } from '../../providers/identity.js';
import type { RosterEntry } from './minutes.js';

/** The org directory by display name, for a named person who never held a seat; empty when it cannot be read. */
export async function defaultDirectory(): Promise<RosterEntry[]> {
  try { return (await listUsers()).map((u) => ({ userId: u.id, name: u.displayName })); } catch { return []; }
}

export async function defaultRolesOf(userId: string, tenant: string): Promise<string[]> {
  try { return (await getUser(userId))?.grants?.[tenant] ?? []; } catch { return []; }
}

export async function defaultActionAllowed(userId: string, role: string, tenant: string, action: string): Promise<boolean> {
  const { isAllowed } = await import('../authz.js');
  return isAllowed({ sub: userId, role, tenant }, action);
}

/** The decide rule asked of the initiative for each of the person's roles; any one that may decide (and Cedar agrees) is enough. */
export async function defaultMayDecide(userId: string, tenant: string, initiativeId: string): Promise<boolean> {
  const [{ mayDecideDecision }, { isAllowed }] = await Promise.all([import('../decision-authority.js'), import('../authz.js')]);
  for (const role of await defaultRolesOf(userId, tenant)) {
    const session = { sub: userId, role, tenant, grants: {}, iat: 0 } as unknown as Parameters<typeof mayDecideDecision>[0];
    const verdict = await mayDecideDecision(session, { projectId: initiativeId, participants: [] });
    if (verdict.ok && await isAllowed({ sub: userId, role, tenant }, 'DecideDecision', { decidesThis: verdict.decidesThis })) return true;
  }
  return false;
}

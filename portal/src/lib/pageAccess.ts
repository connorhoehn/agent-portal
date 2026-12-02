// A page this role may not open (UX walk, 9 November 2026, defect 1).
//
// RequireRole used to fall back to the tenant's front door, so a deep link,
// a bookmark or a voice `open` to a gated page landed on the empty "My
// initiatives" view with no word about why. The route now keeps its URL and
// renders a "no access" page (pages/NoAccessPage.tsx), and the palette and
// the voice `open` refusal name the same next step, decided here (the rail
// lists only what the current role opens):
//
//   1. switch — the session already holds a role that opens the page
//      (`switchable[tenant]`, the G58 pattern: POST /api/session/role);
//   2. request — the Access catalog has an item for a role that opens it, and
//      the viewer has a directory account to grant it to: the in-tenant quick
//      request (POST /api/access-requests/quick) files it;
//   3. ask — nothing to switch to and nothing requestable: ask an org-leader.
//
// Presentation only: the server still gates every read. No React — node:test runs it.

import { TENANT_DISPLAY_NAMES } from './tenants.generated.ts';

/** Least to most privileged within each tenant; the first role in this order that opens a page is the one named. */
export const ROLE_ORDER = [
  'member', 'sme', 'program-owner', 'org-leader', 'hr-admin',
  'assessor', 'lead-assessor', 'program-lead',
  'participant', 'moderator', 'community-admin',
  'author', 'operator', 'pipeline-admin',
  'requester', 'approver', 'access-admin',
  'interviewer', 'hiring-manager', 'recruiter',
  'admin',
] as const;

/**
 * The tenant roles the Access catalog offers as requestable items (`role:<tenant>:<role>`), mirroring
 * middleware/src/mock/access-catalog.ts (a test reads that file and fails on drift). orgiq `hr-admin` and
 * `program-owner` are standing grants an org-leader assigns, never requested. Each workspace's first role is its
 * entry role (ledger AC-2), which anyone signed in may ask for from the workspace's refusal page.
 */
export const REQUESTABLE_ROLES: Readonly<Record<string, readonly string[]>> = {
  orgiq: ['member', 'sme', 'org-leader'],
  assessment: ['assessor', 'lead-assessor'],
  social: ['participant', 'moderator'],
  pipelines: ['author', 'operator'],
};

/** The catalog item a (tenant, role) grant is requested as (middleware lib/access/items.ts roleItemId). */
export const roleItemId = (tenant: string, role: string): string => `role:${tenant}:${role}`;

/** Who to ask when nothing can be switched to or requested. */
const ASK_WHOM: Readonly<Record<string, string>> = {
  orgiq: 'an org-leader', assessment: 'a program lead', social: 'a Social moderator', pipelines: 'a pipeline admin', access: 'an access admin',
  interviews: 'a recruiter',
};
/** The role ASK_WHOM names, per tenant: a reader acting as it is sent to an admin instead. */
const ASK_ROLE: Readonly<Record<string, string>> = {
  orgiq: 'org-leader', assessment: 'program-lead', social: 'moderator', pipelines: 'pipeline-admin', access: 'access-admin',
  interviews: 'recruiter',
};

export interface AccessSession {
  role: string;
  tenant: string;
  switchable?: Readonly<Record<string, readonly string[]>> | null;
}

export type AccessNextStep =
  | { kind: 'switch'; role: string; label: string }
  | { kind: 'request'; role: string; itemId: string; label: string }
  | { kind: 'ask'; label: string };

const rank = (r: string) => { const i = (ROLE_ORDER as readonly string[]).indexOf(r); return i < 0 ? ROLE_ORDER.length : i; };
const byRank = (a: string, b: string) => rank(a) - rank(b);

/** Whether `role` passes a gate that names `roles` (none named: open to every role; `admin` passes every gate). */
export function roleOpens(role: string, roles: readonly string[] | null | undefined): boolean {
  return !roles || roles.length === 0 || role === 'admin' || roles.includes(role);
}

/** "org-leader or hr-admin" — the roles a page needs, least privileged first. */
export function rolesPhrase(roles: readonly string[]): string {
  const list = [...new Set(roles)].filter((r) => r !== 'admin').sort(byRank);
  if (list.length <= 1) return list[0] ?? 'admin';
  return `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`;
}

/**
 * What a viewer can do about a page gated to `roles`, or null when their role already opens it.
 * `canRequest` false (a session with no directory account, such as the cookie-less demo persona)
 * never offers a request: the quick request route would refuse it.
 */
export function accessNextStep(session: AccessSession | null | undefined, roles: readonly string[] | null | undefined, opts: { canRequest?: boolean } = {}): AccessNextStep | null {
  if (!session) return { kind: 'ask', label: 'Sign in to open this page' };
  if (roleOpens(session.role, roles)) return null;
  const gate = roles ?? [];
  const held = session.switchable?.[session.tenant] ?? [];
  const switchTo = held.filter((r) => r !== session.role && roleOpens(r, gate)).sort(byRank)[0];
  if (switchTo) return { kind: 'switch', role: switchTo, label: `Switch to ${switchTo}` };
  const requestable = (REQUESTABLE_ROLES[session.tenant] ?? []).filter((r) => gate.includes(r)).sort(byRank)[0];
  if (requestable && opts.canRequest !== false) {
    return { kind: 'request', role: requestable, itemId: roleItemId(session.tenant, requestable), label: `Request ${requestable} access` };
  }
  // Never send a reader to their own role (ledger W-2: an org leader was told to "ask an org-leader").
  const whom = ASK_ROLE[session.tenant] === session.role ? 'an admin' : ASK_WHOM[session.tenant] ?? 'an admin';
  return { kind: 'ask', label: `Ask ${whom} for ${rolesPhrase(gate)}` };
}

/**
 * The next step for a viewer with no grant at all in another workspace (an initiative's discussion in Social,
 * leftovers 2): request the catalog item that grants it through the quick request when the catalog offers one
 * (`itemId`, e.g. Social's `requestItemId` from /api/social/plane/capabilities) and the viewer can file it,
 * else ask that workspace's steward.
 */
export function grantRequestNextStep(tenant: string, itemId: string | null | undefined, opts: { canRequest?: boolean } = {}): AccessNextStep {
  const name = workspaceName(tenant);
  const role = itemId?.match(/^role:[^:]+:(.+)$/)?.[1] ?? null;
  if (itemId && role && opts.canRequest !== false) return { kind: 'request', role, itemId, label: `Request ${name} access` };
  return { kind: 'ask', label: `Ask ${ASK_WHOM[tenant] ?? 'an admin'} for ${name} access` };
}

/** Whether the ⌘K palette offers a gated page: the viewer opens it, or can switch into a role that does (the rail lists current-role pages only). */
export function offerPage(session: AccessSession | null | undefined, roles: readonly string[] | null | undefined): { offer: boolean; switchTo: string | null } {
  if (!session) return { offer: false, switchTo: null };
  const step = accessNextStep(session, roles);
  if (step == null) return { offer: true, switchTo: null };
  return step.kind === 'switch' ? { offer: true, switchTo: step.role } : { offer: false, switchTo: null };
}

/** The refusal sentence a page gate gives (the no-access page's body and the voice `open` refusal share it). */
export function noAccessReason(label: string, role: string, roles: readonly string[]): string {
  return `${label} opens for ${rolesPhrase(roles)}; you are signed in as ${role}.`;
}

/** A tenant's product name ("Work" for orgiq), or the id when it has none. */
export function workspaceName(tenant: string): string {
  return (TENANT_DISPLAY_NAMES as Readonly<Record<string, string>>)[tenant] ?? tenant;
}

export interface OtherWorkspaceRefusal {
  title: string;
  description: string;
  /** The session holds a grant in the page's workspace: offer "Switch workspace". */
  canSwitch: boolean;
  /**
   * The one next step: switch into the workspace, choose another account (the workspace chooser, where a dev
   * sign-in also picks a person), or sign in. Never a silent jump to another workspace's front door.
   */
  next: 'switch' | 'choose' | 'sign-in';
}

/**
 * A URL that belongs to another workspace (App.tsx `RequireTenant` fallbacks, regression walk
 * 9 November 2026, defect B). It used to redirect silently to the viewer's own front door. The page
 * now says the URL is another workspace's, who the viewer is signed in as (a dropped or replaced
 * cookie lands a person on the demo identity in Work, and the page has to say so), and the next step:
 * the switch when the session holds a grant there (`availableTenants`), else the account chooser, or
 * sign in when there is no session. It names that workspace and nothing else: never the page, never
 * its data, because a viewer with no grant there has no business learning what it holds.
 */
export function otherWorkspaceRefusal(
  session: { tenant: string; name?: string | null; availableTenants?: readonly string[] | null } | null | undefined,
  tenant: string,
): OtherWorkspaceRefusal {
  const name = workspaceName(tenant);
  const title = `This page belongs to the ${name} workspace`;
  if (!session) return { title, description: `You are signed out. Sign in with an account that has ${name} to open it.`, canSwitch: false, next: 'sign-in' };
  const here = workspaceName(session.tenant);
  const canSwitch = session.tenant !== tenant && (session.availableTenants ?? []).includes(tenant);
  const where = session.name ? `You are signed in as ${session.name}, in ${here}. ` : `You are in ${here}. `;
  return canSwitch
    ? { title, description: `${where}Switch to ${name} to open it.`, canSwitch, next: 'switch' }
    : { title, description: `${where}Your account has no access to ${name}. Choose another account, or ask for access to ${name}.`, canSwitch, next: 'choose' };
}

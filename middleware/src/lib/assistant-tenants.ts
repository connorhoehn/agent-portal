// Which tenants' sessions reach the call assistant (Milo) at all (ledger S-6, audit CM-55). One answer for the routes' tenant
// gate (routes/meeting-assistant.ts `staffTenantGate`, `lobbyAgrees`) and for what GET /api/session/me advertises, so a
// tenant is never told about Milo (and never polls for it) when its routes would refuse it.
//
//   orgiq       Work: every call but an interview's (Work huddles, initiative calls, and Social conversations reached from
//               Work's bottom bar).
//   social      Social (since M-6 runs Social's calls on the turn owner under its own policy): Social's own calls only.
//   interviews  while the tenant is on: an interview's call only.
//
// Assessment, Pipelines and Access have no Milo: their sessions are refused and not advertised to.
import { interviewsEnabled } from './interviews/flag.js';

export const INTERVIEWS_TENANT = 'interviews';
export const SOCIAL_TENANT = 'social';

/** Whether a session in `tenant` may reach the assistant's routes (the admin's break-glass works through Work's tenant). */
export function assistantTenant(tenant: string | null | undefined): boolean {
  if (tenant === 'orgiq' || tenant === SOCIAL_TENANT) return true;
  return tenant === INTERVIEWS_TENANT && interviewsEnabled();
}

/** A Social call's lobby (`social:ch:…`, `social:dm:…`, `social:room:…`): the only calls a Social session's Milo reaches. */
export const isSocialLobby = (lobby: string | null | undefined): boolean => typeof lobby === 'string' && lobby.startsWith('social:');

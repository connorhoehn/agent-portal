// The candidate never reads an internal user id (ledger P-28, audit AU-13).
//
// realtime-modules 0.159.0 guest aliasing: every frame the gateway sends to an interview guest's socket names the
// panel by opaque per-seat aliases, and the guest's own frames are translated back before any service reads them
// (lib/realtime-gateway.ts wires the two hooks). The map lives in the gateway's store: Redis when the gateway has
// one (every node mints the same alias), memory otherwise. The room answer (routes/interview-invite.ts) names the
// lead's tile through the same map, so the candidate's page and the call agree on who the lead is.
import { InMemoryGuestAliasStore, createGuestAliasing, type GuestAliasStore, type GuestAliasing } from '@connorhoehn/realtime-modules/server';
import { claimsGuest, guestOfContext } from '../lobby.js';

let store: GuestAliasStore = new InMemoryGuestAliasStore();

/** The gateway sets the shared store at start (Redis when it has one). */
export function setGuestAliasStore(next: GuestAliasStore): void { store = next; }
export function guestAliasStore(): GuestAliasStore { return store; }

/** One alias map per guest seat: an interview and its invite. */
export const guestAliasScope = (interviewId: string, inviteId: string): string => `interviews:${interviewId}:${inviteId}`;

/** The scope a socket's context reads through, or null for anyone who is not a guest. A malformed guest claim is still aliased. */
export function guestScopeOfContext(ctx: Record<string, unknown> | null | undefined): string | null {
  if (!ctx) return null;
  const guest = guestOfContext(ctx);
  if (guest) return guestAliasScope(guest.interviewId, guest.inviteId);
  return claimsGuest(ctx) ? `interviews:unbound:${String(ctx['userId'] ?? '')}` : null;
}

/** The gateway's hooks. Agent seats (Milo) keep their public `agent:` id: the candidate's page hides that tile's name by it. */
export function interviewGuestAliasing(): GuestAliasing {
  return createGuestAliasing({ store: { aliasFor: (s, id) => store.aliasFor(s, id), realFor: (s, a) => store.realFor(s, a), entries: (s) => store.entries(s) },
    scopeOf: (ctx) => guestScopeOfContext(ctx as Record<string, unknown> | null), keep: (id) => id.startsWith('agent:') });
}

/** The alias a guest's call names `userId` by (the room answer's `leadCallId`). */
export function guestAliasFor(guest: { interviewId: string; inviteId: string }, userId: string): Promise<string> {
  return store.aliasFor(guestAliasScope(guest.interviewId, guest.inviteId), userId);
}

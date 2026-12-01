// "This conversation has a live call, with these people" — for anyone who may
// read the conversation, not only for the people in the call (ledger S-4,
// audit CM-51). The call log is per person (lib/work-graph/plane-active.ts), so
// it cannot answer this; the gateway's call service can: its lobby occupancy
// is the same snapshot a client's `watch` gets (realtime-modules 0.136).
//
// Two sources, in order:
//   - the gateway's call service (`setLiveCallSource`, bound in
//     lib/realtime-gateway.ts) — the real, running calls;
//   - on the mock call log only, a seeded live huddle (an answered row with no
//     end, mock/social-platform.ts LIVE_HUDDLE), so a demo shows a live call
//     without a call backend (CM-52). The platform call log is never read here.
//
// Authority is the caller's (routes/page-calls.ts `GET /api/calls/live`): the
// conversation's own read rule, asked fresh per lobby.
import { listUsers } from '../providers/identity.js';
import { socialPlatformBackend } from '../providers/social-platform.js';
import { socialCallLogFixture } from '../mock/social-platform.js';

export interface LiveCall {
  lobbyName: string;
  callId: string;
  participantUserIds: string[];
  /** ISO time the call started, when known. */
  startedAt: string | null;
  /** `gateway` for a running call, `seeded` for the mock's demo huddle. */
  source: 'gateway' | 'seeded';
}

export interface LobbyOccupancy {
  active: boolean;
  callId: string | null;
  participantUserIds: string[];
  startedAt: string | null;
  /** A call nobody was rung for (a page's huddle): one person in it is still a call. */
  pageHuddle?: boolean;
}

/**
 * Whether the lobby's call is running for everyone else: a page huddle while
 * anyone is in it; a call that rang people while two or more are in it. The
 * client ends a rung call when its last other person leaves ("a call with only
 * you on it is over", realtime-modules useConversationCall `peer-left`) without
 * telling the gateway, which keeps that person seated until their socket goes;
 * without this rule that seat reads as a live call and blocks the next one.
 */
export function occupancyRunning(occ: LobbyOccupancy | null | undefined): occ is LobbyOccupancy & { callId: string } {
  if (!occ?.active || !occ.callId) return false;
  const people = new Set(occ.participantUserIds).size;
  return occ.pageHuddle ? people > 0 : people > 1;
}

type Source = (lobbyName: string) => Promise<LobbyOccupancy | null>;
let gatewaySource: Source | null = null;
let gatewayLobbies: (() => string[]) | null = null;

/** Bound by the gateway once its call service exists; null when it stops. `lobbies` lists the lobbies with a call on this node. */
export function setLiveCallSource(source: Source | null, lobbies: (() => string[]) | null = null): void { gatewaySource = source; gatewayLobbies = lobbies; }

/** Lobbies that may hold a live call (each is still read with `liveCallIn` and asked for authority by the caller). */
export function candidateLiveLobbies(): string[] {
  let gateway: string[] = [];
  try { gateway = gatewayLobbies?.() ?? []; } catch { gateway = []; }
  return [...new Set([...gateway, ...seededLiveLobbies()])];
}

/** The seeded live huddles on the mock call log, by lobby. */
function seededLive(lobbyName: string): LiveCall | null {
  if (socialPlatformBackend() !== 'mock') return null;
  const rows = socialCallLogFixture.rows().filter((r) => r.lobbyName === lobbyName && r.outcome === 'answered' && !r.endedAt);
  if (rows.length === 0) return null;
  const first = rows[0]!;
  const people = [...new Set(rows.filter((r) => r.callId === first.callId).map((r) => r.userId))];
  return { lobbyName, callId: first.callId, participantUserIds: people, startedAt: first.answeredAt ?? first.startedAt ?? null, source: 'seeded' };
}

/** The lobby's live call, or null. Never throws: an unreadable call service reads as "no call known". */
export async function liveCallIn(lobbyName: string): Promise<LiveCall | null> {
  if (gatewaySource) {
    try {
      const occ = await gatewaySource(lobbyName);
      if (occupancyRunning(occ)) {
        return { lobbyName, callId: occ.callId, participantUserIds: [...new Set(occ.participantUserIds)], startedAt: occ.startedAt, source: 'gateway' };
      }
    } catch { /* fall through to the seed */ }
  }
  return seededLive(lobbyName);
}

/** Every lobby with a seeded live huddle (the mock's), for a list that has no lobby to ask about. */
export function seededLiveLobbies(): string[] {
  if (socialPlatformBackend() !== 'mock') return [];
  return [...new Set(socialCallLogFixture.rows().filter((r) => r.outcome === 'answered' && !r.endedAt).map((r) => r.lobbyName))];
}

/** Display names for the people in a call (best effort: the id when the directory has no row). */
export async function namesFor(ids: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try {
    const wanted = new Set(ids);
    for (const u of await listUsers()) if (wanted.has(u.id)) out[u.id] = u.displayName;
  } catch { /* names are optional */ }
  for (const id of ids) out[id] ??= id;
  return out;
}

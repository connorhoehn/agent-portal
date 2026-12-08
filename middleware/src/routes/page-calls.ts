// Call history for the non-Social tenants' page huddles, read from the SAME
// rows Social's Calls pane reads (platform-api's per-person call log through
// providers/social-platform.ts `listCallRows`) — no store of its own.
//
//   GET /api/calls?lobby=<lobby>   the caller's calls in one page lobby
//                                  (`orgiq:initiative:<id>`, `assessment:team:<TEAM-id>`,
//                                  `assessment:doc:<id>`, `pipelines:run:<id>`)
//   GET /api/calls/tenant          the caller's calls across the ACTIVE tenant's
//                                  page lobbies, with the missed count
//
// Authority is the lobby's own, asked fresh (live-principal.ts
// `admitLobbyRead`: the family's read action, the page existing now,
// the partition rule): a lobby in another tenant is a 404, a reader without the
// family's action is a 403, a page that no longer exists is a 404. The tenant
// list asks the tenant's own read action, the one that gates its pages.
import { Router, type Request } from 'express';
import { AppError, asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { withCallAvatars } from '../lib/call-log-avatars.js';
import { isAllowed, requireSession, resolveSession } from '../lib/authz.js';
import { sessionGatewayContext } from '../lib/live-principal.js';
import { admitLobbyRead, admitSocialConversation } from '../lib/gateway/authority.js';
import { ADMIN_ROLE, type Session } from '../lib/session.js';
import { tenantChannelFamily, TENANT_PARTITIONS } from '../lib/tenant-channels.js';
import { listCallRows, socialPlatformBackend, type SocialCallLogRow } from '../providers/social-platform.js';
import { candidateLiveLobbies, liveCallIn, namesFor, type LiveCall } from '../lib/live-calls.js';
import type { LiveGatewayAuth } from '../lib/live-principal.js';
import { assistantStore, meetingAssistantEnabled } from '../lib/meeting-assistant/index.js';

export const pageCallsRouter = Router();

/** The action that gates each tenant's pages (null: every signed-in orgiq role reads them). */
export const TENANT_CALLS_ACTION: Readonly<Record<string, string | null>> = { orgiq: null, assessment: 'ViewAssessment', pipelines: 'ViewPipelines' };

function sessionOf(req: Request): Session {
  const session = resolveSession(req);
  if (!session) throw new AppError(401, 'Unauthenticated');
  return session;
}

const missedFor = (rows: readonly SocialCallLogRow[]) => rows.filter((r) => r.outcome === 'missed' && r.direction === 'incoming').length;
const source = () => (socialPlatformBackend() === 'platform' ? 'platform-api' : 'mock');

pageCallsRouter.get('/', requireSession('ReadPageCalls'), asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const lobby = typeof req.query['lobby'] === 'string' ? req.query['lobby'] : '';
  if (!lobby || lobby.length > 256) throw new ValidationError('lobby is required');
  const family = tenantChannelFamily(lobby);
  if (!family || !family.lobby || !TENANT_PARTITIONS.has(family.tenant)) throw new NotFoundError('no such call lobby');
  // Another tenant's lobby does not exist from here.
  if (family.tenant !== session.tenant && session.role !== ADMIN_ROLE) throw new NotFoundError('no such call lobby');
  const verdict = await admitLobbyRead(sessionGatewayContext(session), lobby);
  if (verdict === 'not-a-lobby' || verdict === 'gone') throw new NotFoundError('no such call lobby');
  if (verdict === 'denied') throw new AppError(403, 'You cannot read this page’s calls');
  const { rows: all, unavailable } = await callRowsOrUnavailable(session);
  const calls = all.filter((r) => r.lobbyName === lobby);
  res.json({ source: unavailable ? 'unavailable' : source(), ...(unavailable ? { unavailable } : {}), lobby, calls: await withCallAvatars(calls), counts: { total: calls.length, missed: missedFor(calls) } });
}));

pageCallsRouter.get('/tenant', requireSession('ReadPageCalls'), asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const tenant = session.tenant;
  if (!(tenant in TENANT_CALLS_ACTION)) throw new NotFoundError('this tenant has no page calls');
  const action = TENANT_CALLS_ACTION[tenant];
  if (action && !await isAllowed({ sub: session.sub, tenant, role: session.role }, action)) throw new AppError(403, 'Forbidden');
  const { rows: all, unavailable } = await callRowsOrUnavailable(session);
  const rows = all.filter((r) => {
    const family = tenantChannelFamily(r.lobbyName);
    return !!family?.lobby && family.tenant === tenant;
  });
  // The tenant's action admits the list; each LOBBY still asks its own read
  // rule (the family's action, the page existing now, the partition), exactly
  // as `GET /api/calls?lobby=` does above — a member's own row in a lobby
  // they may no longer read (a page gone, a family their role cannot read)
  // is not theirs to list. One verdict per lobby, asked fresh for this request.
  const ctx = sessionGatewayContext(session);
  const verdicts = new Map<string, Promise<boolean>>();
  const readable = (lobby: string) => {
    let verdict = verdicts.get(lobby);
    if (!verdict) { verdict = admitLobbyRead(ctx, lobby).then((v) => v === 'ok', () => false); verdicts.set(lobby, verdict); }
    return verdict;
  };
  const admitted = await Promise.all(rows.map((r) => readable(r.lobbyName)));
  const calls = rows.filter((_, i) => admitted[i]);
  res.json({ source: unavailable ? 'unavailable' : source(), ...(unavailable ? { unavailable } : {}), tenant, calls: await withCallAvatars(calls), counts: { total: calls.length, missed: missedFor(calls) } });
}));

/**
 * `GET /api/calls/live?lobby=<l>[&lobby=<l2>…]` (ledger S-4, audit CM-51): the
 * live call in each conversation, with who is in it — for anyone who may read
 * the conversation, not only for the people in the call. The authority is the
 * conversation's own read rule, asked fresh per lobby: a Social conversation's
 * membership (`admitSocialConversation`, the `/api/chat` rule), a tenant page
 * lobby's `admitLobbyRead` (as `GET /api/calls?lobby=` above). One lobby
 * answers 404 (another tenant's, or none) and 403 (not a reader) like that
 * route; several drop the ones the caller may not read. `?scope=tenant` lists
 * every live call in the active tenant the caller may read.
 */
pageCallsRouter.get('/live', requireSession('ReadLiveCalls'), asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const raw = req.query['lobby'];
  const asked = [...new Set((Array.isArray(raw) ? raw : [raw]).filter((l): l is string => typeof l === 'string' && l.length > 0 && l.length <= 256))].slice(0, 50);
  // No lobby: every live call in the ACTIVE tenant the caller may read (a list's live markers).
  const all = req.query['scope'] === 'tenant';
  if (asked.length === 0 && !all) throw new ValidationError('lobby is required');
  const lobbies = all ? candidateLiveLobbies().filter((l) => l.startsWith(`${session.tenant}:`)) : asked;
  if (lobbies.length === 0) { res.json({ calls: [] }); return; }
  const verdicts = await Promise.all(lobbies.map((lobby) => liveReadVerdict(session, lobby)));
  if (!all && lobbies.length === 1 && verdicts[0] !== 'ok') {
    if (verdicts[0] === 'denied') throw new AppError(403, 'You cannot read this conversation');
    throw new NotFoundError('no such call lobby');
  }
  const readable = lobbies.filter((_, i) => verdicts[i] === 'ok');
  const found = (await Promise.all(readable.map((lobby) => liveCallIn(lobby)))).filter((c): c is LiveCall => !!c);
  const names = await namesFor(found.flatMap((c) => c.participantUserIds));
  const assistants = await Promise.all(found.map((c) => assistantInCall(c.callId)));
  res.json({ calls: found.map((c, i) => ({ ...c, participants: c.participantUserIds.map((userId) => ({ userId, displayName: names[userId] ?? userId })), assistant: assistants[i] })) });
}));

/**
 * Whether Milo is in this call, for someone not yet in it (ledger S-6, audit CM-58): `listening` while Milo
 * transcribes (or has been invited and is about to), `paused` while paused, null when Milo is not there or the
 * assistant is off. Only the state is told: nothing of what was said, and the transcript stays behind the seat.
 */
async function assistantInCall(callId: string): Promise<{ state: 'listening' | 'paused' } | null> {
  if (!meetingAssistantEnabled()) return null;
  const record = await assistantStore().get(callId).catch(() => null);
  if (!record) return null;
  if (record.state === 'paused') return { state: 'paused' };
  return record.state === 'listening' || record.state === 'invited' ? { state: 'listening' } : null;
}

async function liveReadVerdict(session: Session, lobby: string): Promise<'ok' | 'denied' | 'not-found'> {
  if (lobby.startsWith('social:')) {
    if (session.tenant !== 'social' && session.role !== ADMIN_ROLE) return 'not-found';
    const auth = sessionGatewayContext(session) as LiveGatewayAuth;
    try { return await admitSocialConversation(session.sub, lobby, auth) ? 'ok' : 'denied'; } catch { return 'denied'; }
  }
  const family = tenantChannelFamily(lobby);
  if (!family || !family.lobby || !TENANT_PARTITIONS.has(family.tenant)) return 'not-found';
  if (family.tenant !== session.tenant && session.role !== ADMIN_ROLE) return 'not-found';
  const verdict = await admitLobbyRead(sessionGatewayContext(session), lobby).catch(() => 'denied' as const);
  return verdict === 'ok' ? 'ok' : verdict === 'denied' ? 'denied' : 'not-found';
}

/**
 * The call log is a forwarded service (platform-api). When it is down the page
 * still loads: an empty history marked `source: 'unavailable'` with the reason,
 * not a raw 502 (the Vite proxy and the browser console report those as errors
 * on every initiative page). Authority errors above are never swallowed.
 */
async function callRowsOrUnavailable(session: Session): Promise<{ rows: SocialCallLogRow[]; unavailable?: string }> {
  try { return { rows: await listCallRows(session) }; }
  catch (err) {
    if (err instanceof AppError && err.status >= 502) return { rows: [], unavailable: 'The call log is unavailable right now' };
    throw err;
  }
}

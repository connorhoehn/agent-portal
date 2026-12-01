// What the shell's call means in THIS app: whose session owns it, which page
// it opens, which automation name its dock keeps, and the tenant its huddle
// conversation is asked under. The call itself — claims, placement, phases,
// counts, the pre-join check — is the library's call block host
// (ui-components 2.439, lib/conversationCall.tsx).
import { callChannelHref, initiativeFromChannel } from '../../lib/conversationCallModel.ts';
import { hrefFromCallChannel } from '../../pages/assessment/knowledge/documentCommentsModel.ts';
import { isInterviewLobby } from '../../lib/interviewsRoom.ts';

interface CallSessionScope {
  sub: string;
  tenant: string;
  masquerading: { actor: string; asUser: string } | null;
}

/** Credentials and refreshed role/name/grant objects do not own a media session. */
export function callScopeKey(session: CallSessionScope | null): string {
  return JSON.stringify(session
    ? [session.tenant, session.sub, session.masquerading?.actor ?? null, session.masquerading?.asUser ?? null]
    : null);
}

/** Preserve the call composites' test/automation names when their dock moves to the shell. */
export function shellCallDockTestId(channel: string | null, tenant: string | null): string {
  if (tenant === 'social') return 'social-call-dock';
  if (hrefFromCallChannel(channel)) return 'document-call-dock';
  if (initiativeFromChannel(channel)) return 'initiative-call-dock';
  if (channel?.startsWith('search:')) return 'search-call-dock';
  if (pageHuddleHref(channel)) return 'page-call-dock';
  return 'conversation-call-dock';
}

/**
 * A page huddle's lobby is the page's realtime family name (the library's
 * `useCallBlock(channel, { bind })`); this is the page it belongs to, for the dock's People
 * button after that page has unmounted. Only the canonical shapes.
 */
export function pageHuddleHref(channel: string | null): string | null {
  const team = /^assessment:team:(TEAM-[A-Za-z0-9-]{1,120})$/.exec(channel ?? '');
  if (team) return `/assessment/teams/${encodeURIComponent(team[1]!)}`;
  const run = /^pipelines:run:([^\s/?#]{1,256})$/.exec(channel ?? '');
  if (run) return `/pipelines/runs/${encodeURIComponent(run[1]!)}`;
  return null;
}

/** Canonical navigation still works after the initiating page has unmounted. */
export function callPeopleHref(channel: string | null, tenant: string | null): string | null {
  if (tenant === 'social') return '/social/contacts';
  const initiative = initiativeFromChannel(channel);
  if (initiative) return `/iq/projects/${encodeURIComponent(initiative)}?tab=contributors`;
  return callChannelHref(channel) ?? hrefFromCallChannel(channel) ?? pageHuddleHref(channel);
}

/**
 * The title a rung person's call shows (ui-components `CallHostProvider ringTitle`, ledger S-4 CM-54):
 * a call about a page carries the page's name on its ring and is named by it for everyone; a call
 * between people (a DM lobby, `dm:` or `dmg:` after any tenant prefix) keeps the caller's name.
 */
export function ringCallTitle(ring: { lobbyName: string; title?: string | null }): string | null {
  if (/(^|:)dmg?:/.test(ring.lobbyName)) return null;
  return ring.title?.trim() || null;
}

/** Accept keeps an already bound workspace (including a deck) and its leaf
 * selection. A call about another place still opens that canonical place. */
export function acceptedCallHref(channel: string | null, currentHref: string, boundChannel: string | null): string | null {
  if (!channel || channel === boundChannel) return null;
  const initiative = initiativeFromChannel(channel);
  if (initiative && initiative === initiativeFromChannel(boundChannel)) return null;
  const current = new URL(currentHref, 'http://local.invalid');
  if (initiative && (current.pathname === `/iq/projects/${encodeURIComponent(initiative)}`
    || (current.pathname === '/iq/search' && current.searchParams.get('scope') === initiative))) return null;
  return callChannelHref(channel) ?? hrefFromCallChannel(channel) ?? pageHuddleHref(channel);
}

/**
 * The huddle conversation is asked for under the session's tenant for every
 * joined call; which lobbies admit one is the server's rule alone
 * (middleware lib/call-access.ts `huddleLobbyTenant`, answered by
 * GET /api/calls/:id/chat — a refusal reads as `denied` in HuddleRoster). A
 * copy of that rule used to live here and silently excluded pipelines and
 * social; the client no longer decides.
 */
export function huddleChatScopeTenant(tenant: string | null, joined: boolean): string | null {
  return joined && tenant ? tenant : null;
}

/** A page huddle can be live before another person accepts an invitation.
 * The call's seat admits its conversation, not its media: `connecting` lasts
 * from the join until media is up (a slow SFU, or the signalling-only
 * fixture the meeting walks and E1 use, where it never ends), and the huddle
 * chat must bind through it. A read that lands before the gateway registers
 * the seat is retried by HuddleRoster (`retryRegistration`) and re-confirmed
 * on the call's accepted frame. A reconnect retains the existing call's roster checks. */
export function hasJoinedCall(call: { callId: string } | null | undefined, phase: string): boolean {
  return !!call?.callId && ['connecting', 'live', 'reconnecting'].includes(phase);
}

/**
 * Where a huddle can be started, in the viewing tenant's own words (UX walk D, 9 November 2026): each
 * tenant is its own product, so the footer never names objects another product has (an initiative in
 * Pipelines, a document in Access). Pipelines and Access have no huddle pages of their own.
 */
const HUDDLE_PLACES: Readonly<Record<string, string>> = {
  orgiq: 'open an initiative, team, run, document, conversation or person',
  assessment: 'open a team, a document or a conversation',
  social: 'open a conversation, a hangout or a contact',
};

/**
 * The footer's pre-call controls (Huddle, Message) on a page with no huddle of its own: hidden when the
 * viewer has no Social grant and the tenant has no huddle pages (the footer shows only what the tenant
 * and the grant give them); otherwise disabled with the tenant's own reason. A page that registered a
 * huddle always shows them, and its lobby decides the reasons.
 */
export function idleHuddleControls(input: { tenant: string | null | undefined; hasLobby: boolean; hasSocialGrant: boolean }):
  { show: false } | { show: true; startReason: string | null; messageReason: string | null } {
  if (input.hasLobby) return { show: true, startReason: null, messageReason: null };
  const places = input.tenant ? HUDDLE_PLACES[input.tenant] : undefined;
  if (!places && !input.hasSocialGrant) return { show: false };
  return { show: true, startReason: `This page has no huddle — ${places ?? 'open a conversation in Communication'}`, messageReason: 'No huddle here to message' };
}

/**
 * What the footer's call bar carries for a lobby (docs/interviews-tenant-plan.md decision 21). A work huddle
 * gets everything; an interview's call (`interviews:interview:<id>`) leaves out what belongs to a work huddle
 * only: sharing the page, the meeting's rooms and breakouts, reactions, the bar's second video panel (the room
 * page holds the tiles) and the Social entry. The call is named as it is, never "… huddle".
 */
export interface FooterCallItems {
  share: boolean;
  meeting: boolean;
  reactions: boolean;
  mediaToggle: boolean;
  socialEntry: boolean;
  /** The Today strip beside the bar (an interview's call drops it so the bar keeps one line at 1280). */
  todayStrip: boolean;
  /** The bar's name for the call. */
  name: (title: string) => string;
  /** The idle bar's start control. */
  startLabel: string;
  /** Message before the call has started. */
  idleMessage: boolean;
}

const huddleName = (title: string): string => (/huddle$/i.test(title) ? title : `${title} huddle`);

export function footerCallItems(lobbyName: string | null | undefined): FooterCallItems {
  if (isInterviewLobby(lobbyName)) {
    return { share: false, meeting: false, reactions: false, mediaToggle: false, socialEntry: false, todayStrip: false, name: (title) => title, startLabel: 'Join the call', idleMessage: false };
  }
  return { share: true, meeting: true, reactions: true, mediaToggle: true, socialEntry: true, todayStrip: true, name: huddleName, startLabel: 'Huddle', idleMessage: true };
}

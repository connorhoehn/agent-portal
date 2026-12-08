// The header activity indicator's single producer seam
//
//   notify(userIds, input)  →  handle.services.notification.notifyUser(id, …)
//
// Every item is addressed to a USER, and belongs to a TENANT: `payload.tenant`
// names it, `payload.category` carries the tenant's label (the bell's category
// line), and `action.href` must be a portal path inside that tenant. The rule
// that keeps the shared header honest across products:
//
//   an item is delivered only to a user who holds a grant in payload.tenant
//
// read from the identity store (providers/identity.ts `getUser`, the same rows
// `mintSession` reads; the in-memory fallback under MOCK_AURORA), with the
// authoritative flag, so an identity outage delivers nothing rather than
// reviving a revoked grant. An href outside the item's tenant refuses the item.
//
// Never throws, and nothing awaits it on a request path that could get slower:
// no gateway (REALTIME_GATEWAY=off), no identity store, a failed delivery — all
// are a logged no-op. The gateway wires the sink at attach (lib/realtime-gateway.ts).
//
// The producers that live at a write path (design §3.4 rows 1–3, 8 and 9) are the
// `notify*` helpers below; the socket producers (row 4, DMs; row 6, missed
// calls) live in the gateway, which is the only thing that sees those frames.

import { parseDmLobby as parseDmLobbyName } from '@connorhoehn/realtime-modules/call';
import type { AuthorityScope } from '@connorhoehn/realtime-modules/server';
import { getUser, listUsers } from '../providers/identity.js';
import { rolesForTenant } from './session.js';

/** What the library's `NotificationService.notifyUser` accepts (its `NotificationInput`). */
export interface NotificationInputLike {
  id?: string;
  type: string;
  title: string;
  body?: string;
  timestamp?: string;
  read?: boolean;
  channel?: string;
  payload?: Record<string, unknown>;
  action?: { label: string; href?: string };
}

/** The slice of `NotificationService` this seam uses. The inbox reads are
 * there when the sink is the gateway's service (GET /api/discussions/unread). */
export interface NotificationSink {
  notifyUser(userId: string, input: NotificationInputLike): Promise<unknown>;
  listForUser?(userId: string): Promise<NotificationRecordLike[]>;
  /** The library's resolve (realtime-modules 0.147): the items leave the store and every open inbox of the user. */
  resolveMany?(userId: string, keys: readonly string[]): Promise<unknown>;
}

/** A stored item as the library's `listForUser` returns it. */
export type NotificationRecordLike = Partial<NotificationInputLike> & { id: string };

/** An item this seam will send: the tenant is required, the rest is the library's input. */
export interface SocialNotifyInput extends Omit<NotificationInputLike, 'payload'> {
  payload: { tenant: string; [key: string]: unknown };
}

let sink: NotificationSink | null = null;

/** Wired by attachRealtimeGateway; `null` on dispose (and in tests). */
export function setNotificationSink(next: NotificationSink | null): void {
  sink = next;
}

export function notificationSinkActive(): boolean {
  return sink !== null;
}

/** The gateway's inbox when it can be read (the per-user index the unread list starts from). */
export function notificationInbox(): Required<Pick<NotificationSink, 'listForUser'>> | null {
  const s = sink;
  return s?.listForUser ? { listForUser: userId => s.listForUser!(userId) } : null;
}

/** The bell's category line — the tenant as the header names it. */
const TENANT_LABELS: Record<string, string> = {
  orgiq: 'OrgIQ',
  assessment: 'Assessment',
  social: 'Social',
  pipelines: 'Pipelines',
  access: 'Access',
  interviews: 'Candidates',
};

export function tenantLabel(tenant: string): string {
  return TENANT_LABELS[tenant] ?? (tenant ? tenant.charAt(0).toUpperCase() + tenant.slice(1) : 'Activity');
}

/**
 * The portal paths each tenant owns. orgiq owns `/admin/*` as well — the
 * platform pages an orgiq org-leader/hr-admin session reaches (the approval
 * queue lives at /admin/observability/approvals; the API behind it is
 * requireTenant('orgiq')).
 */
const TENANT_PATHS: Record<string, readonly string[]> = {
  orgiq: ['/iq/', '/admin/'],
  assessment: ['/assessment/'],
  social: ['/social/'],
  pipelines: ['/pipelines/'],
  access: ['/access/'],
  interviews: ['/interviews/'],
};

export function hrefInsideTenant(tenant: string, href: string | undefined): boolean {
  if (href === undefined) return true;
  const prefixes = TENANT_PATHS[tenant];
  if (!prefixes || !href.startsWith('/') || href.startsWith('//')) return false;
  return prefixes.some((p) => href.startsWith(p));
}

/** Does `userId` hold any role in `tenant`? False on any doubt. */
export async function holdsGrant(userId: string, tenant: string): Promise<boolean> {
  try {
    const user = await getUser(userId, { authoritative: true });
    return !!user && (user.grants[tenant]?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Fill in the category from the tenant, so every producer's item has the same shape. */
export function shapeNotification(input: SocialNotifyInput): NotificationInputLike {
  const tenant = input.payload.tenant;
  return { ...input, payload: { ...input.payload, tenant, category: tenantLabel(tenant) } };
}

/**
 * Send `input` to each of `userIds` that holds a grant in its tenant. Resolves
 * to the ids it was handed to (after the grant rule), never rejects.
 */
export async function notify(userIds: readonly string[], input: SocialNotifyInput): Promise<string[]> {
  try {
    const active = sink;
    if (!active) return [];
    const tenant = input?.payload?.tenant;
    if (typeof tenant !== 'string' || !tenant || !input.title) return [];
    if (!hrefInsideTenant(tenant, input.action?.href)) {
      console.warn(`[social-notify] refused a ${tenant} item whose href leaves the tenant: ${String(input.action?.href)}`);
      return [];
    }
    const shaped = shapeNotification(input);
    const unique = [...new Set(userIds.filter((u): u is string => typeof u === 'string' && !!u))];
    const allowed: string[] = [];
    for (const userId of unique) {
      if (!(await holdsGrant(userId, tenant))) continue;
      allowed.push(userId);
      if (shaped.id?.startsWith(CHAT_ITEM_PREFIX)) rememberChatItemRecipient(shaped.id, userId);
      try {
        await active.notifyUser(userId, shaped);
      } catch (err) {
        console.warn(`[social-notify] delivery to ${userId} failed: ${(err as Error).message}`);
      }
    }
    return allowed;
  } catch (err) {
    console.warn(`[social-notify] notify failed: ${(err as Error).message}`);
    return [];
  }
}

// ── Chat message items: one id per message, cleared by reading, retracted by delete (S-1) ──
//
// A chat message's bell item has the same id in every recipient's inbox
// (`chat-msg:<channel>|<message id>`), so the message's later life can find it:
// a read cursor that moves past it resolves it for the reader (CM-3, CM-29), a
// delete resolves it for everyone who may hold it and an edit re-sends it with
// the new text (CM-4). The library's `resolve` removes the record from the
// store and from every open inbox of the user; it has no in-place update, so
// an edit is a resolve followed by the same id again, with its original time
// and read state.

export const CHAT_ITEM_PREFIX = 'chat-msg:';

/** The bell item id of message `messageId` on `channel`. */
export function chatMessageItemId(channel: string, messageId: string): string {
  return `${CHAT_ITEM_PREFIX}${channel}|${messageId}`;
}

/** `href` with the message it should land on (`?message=<id>`, CM-13). */
export function withMessageAnchor(href: string, messageId: string | null | undefined): string {
  if (!messageId) return href;
  return `${href}${href.includes('?') ? '&' : '?'}message=${encodeURIComponent(messageId)}`;
}

// Who was handed each chat item, for the conversations whose audience the
// host cannot list later (a tenant discussion's mentions). Social channels and
// DMs list their audience from membership and the DM name instead, so this
// index only narrows; it is bounded and per process.
const CHAT_RECIPIENTS_MAX = 5_000;
const chatRecipients = new Map<string, Set<string>>();
function rememberChatItemRecipient(itemId: string, userId: string): void {
  let set = chatRecipients.get(itemId);
  if (!set) {
    if (chatRecipients.size >= CHAT_RECIPIENTS_MAX) chatRecipients.delete(chatRecipients.keys().next().value!);
    set = new Set();
    chatRecipients.set(itemId, set);
  }
  set.add(userId);
}
/** Who this process handed `itemId` to (tests and the retract path). */
export function chatItemRecipients(itemId: string): string[] {
  return [...(chatRecipients.get(itemId) ?? [])];
}

function isConversationItem(record: NotificationRecordLike, channel: string): boolean {
  if (record.id.startsWith(`${CHAT_ITEM_PREFIX}${channel}|`)) return true;
  // Items raised before the ids were stable: a message, mention or reply on this conversation.
  const kind = record.payload?.['kind'];
  const on = record.channel ?? record.payload?.['channel'];
  return on === channel && (kind === 'message' || kind === 'mention' || kind === 'reply');
}

/**
 * `userId`'s read cursor on `channel` moved to `readAt`: the conversation's
 * message, mention and reply items at or before it leave that person's bell.
 * Resolves to how many were resolved; never throws.
 */
export async function resolveConversationItems(userId: string, channel: string, readAt?: string | null): Promise<number> {
  try {
    const active = sink;
    if (!active?.resolveMany || !active.listForUser || !userId || !channel) return 0;
    const limit = readAt ? Date.parse(readAt) : Number.NaN;
    const keys = (await active.listForUser(userId)).filter((record) => {
      if (!isConversationItem(record, channel)) return false;
      if (Number.isNaN(limit)) return true;
      const at = record.payload?.['messageAt'] ?? record.timestamp;
      const t = typeof at === 'string' ? Date.parse(at) : Number.NaN;
      return Number.isNaN(t) || t <= limit;
    }).map((record) => record.id);
    if (!keys.length) return 0;
    await active.resolveMany(userId, keys);
    return keys.length;
  } catch (err) {
    console.warn(`[social-notify] conversation resolve for ${userId} failed: ${(err as Error).message}`);
    return 0;
  }
}

/**
 * Message `messageId` on `channel` was deleted: its item leaves the bell of
 * everyone in `audience` (and anyone this process handed it to). Never throws.
 */
export async function retractChatMessageItems(channel: string, messageId: string, audience: readonly string[]): Promise<number> {
  try {
    const active = sink;
    if (!active?.resolveMany || !messageId) return 0;
    const itemId = chatMessageItemId(channel, messageId);
    const users = new Set([...audience, ...chatItemRecipients(itemId)]);
    for (const userId of users) {
      try { await active.resolveMany(userId, [itemId]); } catch (err) {
        console.warn(`[social-notify] retract for ${userId} failed: ${(err as Error).message}`);
      }
    }
    chatRecipients.delete(itemId);
    return users.size;
  } catch (err) {
    console.warn(`[social-notify] retract failed: ${(err as Error).message}`);
    return 0;
  }
}

/**
 * The call's record was deleted (the inviter's delete or the retention sweep, ledger A-5): every private answer Milo
 * sent for it leaves the inbox of everyone in `audience` — the same resolve a deleted chat message uses. Found by its
 * id (which names the call) or its payload, in the inbox read. Other items stay. Never throws; returns how many left.
 */
export async function retractAssistantPrivateReplies(callId: string, audience: readonly string[]): Promise<number> {
  let resolved = 0;
  try {
    const active = sink;
    if (!active?.resolveMany || !active.listForUser || !callId) return 0;
    // chat.ts postPrivately ids each answer `assistant-private:<callId>:<nonce>`.
    const prefix = `assistant-private:${callId}:`;
    for (const userId of new Set(audience)) {
      try {
        const keys = (await active.listForUser(userId))
          .filter((r) => r.id.startsWith(prefix) || (r.payload?.['kind'] === 'assistant-private-reply' && r.payload?.['callId'] === callId))
          .map((r) => r.id);
        if (!keys.length) continue;
        await active.resolveMany(userId, keys);
        resolved += keys.length;
      } catch (err) {
        console.warn(`[social-notify] private-answer retract for ${userId} failed: ${(err as Error).message}`);
      }
    }
  } catch (err) {
    console.warn(`[social-notify] private-answer retract failed: ${(err as Error).message}`);
  }
  return resolved;
}

/**
 * Message `messageId` on `channel` was edited to `text`: each holder's item is
 * sent again under the same id with the new text, keeping its time and read
 * state. A mention item whose person the new text no longer names is resolved
 * instead. Needs the inbox read (`listForUser`); never throws.
 */
export async function refreshChatMessageItems(channel: string, messageId: string, text: string, audience: readonly string[], tenant: string): Promise<number> {
  try {
    const active = sink;
    if (!active?.resolveMany || !active.listForUser || !messageId) return 0;
    const itemId = chatMessageItemId(channel, messageId);
    const still = text.includes('@') ? new Set(await resolveMentions(text, tenant)) : new Set<string>();
    let refreshed = 0;
    for (const userId of new Set([...audience, ...chatItemRecipients(itemId)])) {
      try {
        const record = (await active.listForUser(userId)).find((r) => r.id === itemId);
        if (!record?.title) continue;
        await active.resolveMany(userId, [itemId]);
        if (record.payload?.['kind'] === 'mention' && !still.has(userId)) continue;
        await active.notifyUser(userId, { ...record, type: record.type ?? 'message', title: record.title, body: snippet(text) || 'New message' });
        refreshed++;
      } catch (err) {
        console.warn(`[social-notify] refresh for ${userId} failed: ${(err as Error).message}`);
      }
    }
    return refreshed;
  } catch (err) {
    console.warn(`[social-notify] refresh failed: ${(err as Error).message}`);
    return 0;
  }
}

// ── Mentions ────────────────────────────────────────────────────────────────

/**
 * `@<display name>` in `text`, resolved against the users holding a grant in
 * `tenant`. A mention that names nobody on the roster notifies nobody; the
 * longest name wins where one is a prefix of another ("@Mia" vs "@Mia Singh").
 */
export async function resolveMentions(text: string, tenant: string): Promise<string[]> {
  if (!text.includes('@')) return [];
  let roster: Array<{ id: string; displayName: string }>;
  try {
    roster = (await listUsers()).filter((u) => (u.grants[tenant]?.length ?? 0) > 0);
  } catch {
    return [];
  }
  const lower = text.toLowerCase();
  const found = new Set<string>();
  const byLength = [...roster].sort((a, b) => b.displayName.length - a.displayName.length);
  const claimed: Array<[number, number]> = [];
  for (const user of byLength) {
    const needle = `@${user.displayName.toLowerCase()}`;
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      const end = at + needle.length;
      const next = lower.charAt(end);
      if (next && /[\p{L}\p{N}_]/u.test(next)) continue;
      if (claimed.some(([s, e]) => at >= s && at < e)) continue;
      claimed.push([at, end]);
      found.add(user.id);
    }
  }
  return [...found];
}

// ── Producers at existing write paths ───────────────────────────────────────

function snippet(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

async function displayName(userId: string, fallback?: string): Promise<string> {
  if (fallback && fallback !== userId) return fallback;
  try {
    return (await getUser(userId))?.displayName ?? userId;
  } catch {
    return userId;
  }
}

/**
 * The library page each kind of assessment document opens on, by its id's
 * prefix. Anything else (`page:` and drafts) is a Workspace document. A Rules
 * document sent to Workspace landed on an empty page with no comment (AS-30).
 */
const ASSESSMENT_DOC_MODES: ReadonlyArray<readonly [prefix: string, mode: string]> = [
  ['prompt:', 'prompts'],
  ['rule:', 'rules'],
  ['ec:', 'enterprise'],
];

/** Where an assessment document opens, with its Comments tab showing. */
export function assessmentDocumentHref(docId: string, tab: 'comments' | 'editor' = 'comments'): string {
  const mode = ASSESSMENT_DOC_MODES.find(([prefix]) => docId.startsWith(prefix))?.[1] ?? 'workspace';
  return `/assessment/${mode}?doc=${encodeURIComponent(docId)}${tab === 'comments' ? '&tab=comments' : ''}`;
}

export interface DocumentCommentEvent {
  tenant: string;
  docId: string;
  docTitle: string;
  href: string;
  commentId: string;
  authorId: string;
  authorName?: string;
  text: string;
  /** The parent comment's author when this is a reply. */
  parentAuthorId?: string | null;
  /** Every author of an earlier comment on the document (any order, may repeat). */
  priorAuthorIds: readonly string[];
}

/**
 * Rows 1–3 of design §3.4, for one new comment:
 *   - a reply → the parent's author (`reply`);
 *   - a top-level comment → every other commenter on the document (`reply`,
 *     "commented on");
 *   - `@<name>` in the text → the mentioned users (`mention`), which wins over
 *     the other two for the same person, so nobody gets two items for one comment.
 * Never the author.
 */
export async function notifyDocumentComment(ev: DocumentCommentEvent): Promise<void> {
  try {
    if (!sink) return;
    const author = await displayName(ev.authorId, ev.authorName);
    const mentioned = (await resolveMentions(ev.text, ev.tenant)).filter((u) => u !== ev.authorId);
    const payload = { tenant: ev.tenant, kind: 'comment', documentId: ev.docId, documentTitle: ev.docTitle, commentId: ev.commentId, actorId: ev.authorId, actorName: author };
    const action = { label: 'Open the comments', href: ev.href };
    const body = `On “${ev.docTitle}”: ${snippet(ev.text)}`;
    if (mentioned.length) {
      await notify(mentioned, { type: 'mention', title: `${author} mentioned you`, body, payload: { ...payload, kind: 'mention' }, action });
    }
    const skip = new Set([ev.authorId, ...mentioned]);
    if (ev.parentAuthorId) {
      if (!skip.has(ev.parentAuthorId)) {
        await notify([ev.parentAuthorId], { type: 'reply', title: `${author} replied to your comment`, body, payload: { ...payload, kind: 'reply' }, action });
      }
      return;
    }
    const others = [...new Set(ev.priorAuthorIds)].filter((u) => !skip.has(u));
    if (others.length) {
      await notify(others, { type: 'reply', title: `${author} commented on ${ev.docTitle}`, body, payload, action });
    }
  } catch (err) {
    console.warn(`[social-notify] comment producer failed: ${(err as Error).message}`);
  }
}

/** Every user whose role in `tenant` (or the cross-tenant admin role) permits `action`. */
export async function usersHoldingAction(tenant: string, action: string, opts: { tenantRolesOnly?: boolean } = {}): Promise<string[]> {
  try {
    // Lazy, like authz.ts's seed matrix: role-registry reads import.meta.url at
    // module scope, which the CommonJS ts-jest transform cannot compile, and a
    // static import here would break every test that imports a producer route.
    const { roleRegistry } = await import('./role-registry.js');
    const roles = new Set(roleRegistry()
      // `tenantRolesOnly` leaves out the cross-tenant roles (the platform
      // operator's holds every permission): who a task waits on is the tenant's own people (AT-10).
      .filter((r) => (r.tenant === tenant || (r.tenant === null && !opts.tenantRolesOnly)) && (r.capabilities.includes(action) || r.capabilities.includes('*')))
      .map((r) => r.id));
    return (await listUsers()).filter((u) => (u.grants[tenant] ?? []).some((r) => roles.has(r))).map((u) => u.id);
  } catch {
    return [];
  }
}

export interface AssessmentTeamLifecycleEvent {
  teamId: string;
  teamName: string;
  /** `assessment_teams.assessment_lead` — a display name, resolved to a user here. */
  leadName: string;
  kind: 'reset' | 'archived';
  byUserId: string;
  byName: string;
  /** The reset's history entry ("Reset by …, …. 2 approved exceptions cleared."). */
  detail?: string;
}

/** The people on a team's roster who assess it: its lead and contributors (AT-5). */
async function teamAssessors(teamId: string): Promise<string[]> {
  try {
    const { listAssessmentTeamRosters } = await import('../providers/assessment-team-members.js');
    const roster = (await listAssessmentTeamRosters([teamId])).get(teamId) ?? [];
    return roster.filter((r) => r.role === 'lead' || r.role === 'contributor').map((r) => r.userId);
  } catch {
    return [];
  }
}

const teamHref = (teamId: string, dimensionId?: string): string =>
  `/assessment/teams/${encodeURIComponent(teamId)}${dimensionId ? `?dimension=${encodeURIComponent(dimensionId)}` : ''}`;

/**
 * AT-3, widened by AT-5 (audit AS-26): a reset or an archive goes to the
 * team's assessors (its roster lead and contributors) and to the lead named
 * on the team; nobody is told about their own act.
 */
export async function notifyAssessmentTeamLifecycle(ev: AssessmentTeamLifecycleEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const named = ev.leadName.trim()
      ? (await listUsers()).find((u) => u.displayName === ev.leadName.trim() && (u.grants['assessment'] ?? []).length > 0)?.id
      : undefined;
    const to = [...new Set([...(await teamAssessors(ev.teamId)), ...(named ? [named] : [])])].filter((u) => u !== ev.byUserId);
    if (!to.length) return [];
    const reset = ev.kind === 'reset';
    return await notify(to, {
      type: reset ? 'assessment-team-reset' : 'assessment-team-archived',
      title: reset ? `${ev.byName} reset the assessment of ${ev.teamName}` : `${ev.byName} archived ${ev.teamName}`,
      body: reset
        ? (ev.detail ?? 'Every score is back to unassessed; the previous result is kept on the scorecard.')
        : 'It has left the desk. Its scores and submissions are kept; a lead can restore it from the Archived filter.',
      payload: { tenant: 'assessment', kind: ev.kind, teamId: ev.teamId, actorId: ev.byUserId },
      action: reset
        ? { label: 'Open the scorecard', href: teamHref(ev.teamId) }
        : { label: 'Open the archived teams', href: '/assessment/teams?view=archived' },
    });
  } catch (err) {
    console.warn(`[social-notify] team lifecycle producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface AssessmentPublishedEvent {
  teamId: string;
  teamName: string;
  /** `assessment_teams.assessment_lead` — a display name, resolved to a user here. */
  leadName: string;
  publicationId: string;
  roundNumber: number;
  signOff: boolean;
  byUserId: string;
  byName: string;
  note: string | null;
}

/**
 * AT-2: a team's result was published, or its round signed off and locked.
 * The team's assessors are told (as a reset or an archive tells them), never
 * the person who did it; the link opens the publication on the Rounds tab.
 */
export async function notifyAssessmentTeamPublished(ev: AssessmentPublishedEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const named = ev.leadName.trim()
      ? (await listUsers()).find((u) => u.displayName === ev.leadName.trim() && (u.grants['assessment'] ?? []).length > 0)?.id
      : undefined;
    const to = [...new Set([...(await teamAssessors(ev.teamId)), ...(named ? [named] : [])])].filter((u) => u !== ev.byUserId);
    if (!to.length) return [];
    const note = ev.note ? ` Note: ${ev.note}` : '';
    return await notify(to, {
      type: ev.signOff ? 'assessment-team-signed-off' : 'assessment-team-published',
      title: ev.signOff ? `${ev.byName} signed off round ${ev.roundNumber} of ${ev.teamName}` : `${ev.byName} published ${ev.teamName}'s result`,
      body: ev.signOff
        ? `Round ${ev.roundNumber} is locked: its scores, evidence and exceptions cannot change. A lead can start the next round.${note}`
        : `The result as it stands now is kept as a publication; scoring can go on.${note}`,
      payload: { tenant: 'assessment', kind: ev.signOff ? 'signed-off' : 'published', teamId: ev.teamId, publicationId: ev.publicationId, actorId: ev.byUserId },
      action: {
        label: 'Open the publication',
        href: `/assessment/teams/${encodeURIComponent(ev.teamId)}?tab=rounds&publication=${encodeURIComponent(ev.publicationId)}`,
      },
    });
  } catch (err) {
    console.warn(`[social-notify] team publication producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface AssessmentNaRequestedEvent {
  teamId: string;
  teamName: string;
  dimensionId: string;
  dimensionTitle: string;
  /** The session that asked, or the person who launched the run that asked. */
  requesterId: string | null;
  requesterName: string;
  reason: string;
}

/**
 * AT-5 (audit AS-26): an N/A request goes to every lead who may decide it,
 * which is everyone holding ApproveException except the person who asked.
 */
export async function notifyAssessmentNaRequested(ev: AssessmentNaRequestedEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const to = (await usersHoldingAction('assessment', 'ApproveException')).filter((u) => u !== ev.requesterId);
    if (!to.length) return [];
    return await notify(to, {
      type: 'system',
      title: `${ev.requesterName} asked for N/A on ${snippet(ev.dimensionTitle, 60)} for ${ev.teamName}`,
      body: `Reason: ${snippet(ev.reason, 200)} Open the dimension to approve or deny it.`,
      payload: { tenant: 'assessment', kind: 'na-requested', teamId: ev.teamId, dimensionId: ev.dimensionId, actorId: ev.requesterId },
      action: { label: 'Decide the request', href: teamHref(ev.teamId, ev.dimensionId) },
    });
  } catch (err) {
    console.warn(`[social-notify] N/A request producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface AssessmentNaDecidedEvent {
  teamId: string;
  teamName: string;
  dimensionId: string;
  dimensionTitle: string;
  requesterId: string | null;
  deciderId: string;
  deciderName: string;
  status: 'approved' | 'denied';
  reason?: string | null;
}

/** AT-5: a decision goes to the person who asked (a run's launcher when a run asked), never to the decider. */
export async function notifyAssessmentNaDecided(ev: AssessmentNaDecidedEvent): Promise<string[]> {
  try {
    if (!sink || !ev.requesterId || ev.requesterId.startsWith('agent:') || ev.requesterId === ev.deciderId) return [];
    const approved = ev.status === 'approved';
    return await notify([ev.requesterId], {
      type: 'system',
      title: `${ev.deciderName} ${approved ? 'approved' : 'denied'} N/A on ${snippet(ev.dimensionTitle, 60)} for ${ev.teamName}`,
      body: approved
        ? `The dimension is now not applicable.${ev.reason ? ` Reason: ${snippet(ev.reason, 200)}` : ''}`
        : `The dimension stays in scope for scoring.${ev.reason ? ` Reason: ${snippet(ev.reason, 200)}` : ''}`,
      payload: { tenant: 'assessment', kind: 'na-decided', teamId: ev.teamId, dimensionId: ev.dimensionId, actorId: ev.deciderId },
      action: { label: 'Open the dimension', href: teamHref(ev.teamId, ev.dimensionId) },
    });
  } catch (err) {
    console.warn(`[social-notify] N/A decision producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface AssessmentRunFinishedEvent {
  runId: string;
  command: string;
  teamId: string | null;
  teamName?: string | null;
  launchedBy: string | null | undefined;
  /** Who stopped it, when someone did: they are not told about their own act. */
  stoppedBy?: string | null;
  status: 'completed' | 'failed';
  summary: string;
}

/** AT-5: a finished or failed run goes to the person who launched it. */
export async function notifyAssessmentRunFinished(ev: AssessmentRunFinishedEvent): Promise<string[]> {
  try {
    if (!sink || !ev.launchedBy || ev.launchedBy.startsWith('agent:') || ev.launchedBy === ev.stoppedBy) return [];
    const where = ev.teamName ? ` on ${ev.teamName}` : '';
    return await notify([ev.launchedBy], {
      type: 'system',
      title: ev.status === 'completed' ? `Your ${ev.command} run finished${where}` : `Your ${ev.command} run failed${where}`,
      body: snippet(ev.summary || (ev.status === 'completed' ? 'It finished.' : 'It did not finish.'), 200),
      payload: { tenant: 'assessment', kind: `run-${ev.status}`, runId: ev.runId, teamId: ev.teamId, actorId: ev.stoppedBy ?? null },
      action: ev.teamId
        ? { label: 'Open the scorecard', href: teamHref(ev.teamId) }
        : { label: 'Open the run ledger', href: '/assessment/runs' },
    });
  } catch (err) {
    console.warn(`[social-notify] run producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface ApprovalRequestEvent {
  approvalId: string;
  agentId: string;
  txId: string;
  reason: string | null;
  amount?: number | null;
}

/** Row 8: an agent asked for a human decision — every orgiq user who may give it. */
export async function notifyApprovalRequested(ev: ApprovalRequestEvent): Promise<void> {
  try {
    if (!sink) return;
    const approvers = await usersHoldingAction('orgiq', 'ApproveTransaction');
    if (!approvers.length) return;
    const amount = typeof ev.amount === 'number' && Number.isFinite(ev.amount) ? ` · $${ev.amount.toLocaleString('en-US')}` : '';
    await notify(approvers, {
      type: 'approval-requested',
      title: `${ev.agentId} is waiting on an approval`,
      body: `${ev.reason ? snippet(ev.reason) : `Transaction ${ev.txId}`}${amount}`,
      payload: { tenant: 'orgiq', kind: 'approval', approvalId: ev.approvalId, txId: ev.txId, agentId: ev.agentId },
      action: { label: 'Open the approval queue', href: '/admin/observability/approvals' },
    });
  } catch (err) {
    console.warn(`[social-notify] approval producer failed: ${(err as Error).message}`);
  }
}

// ── Row 9: pipeline runs ────────────────────────────────────────────────────

/** The run statuses that produce an item (design §3.4 row 9). */
export const PIPELINE_NOTIFY_STATUSES = ['awaiting_approval', 'completed', 'failed', 'cancelled'] as const;
export type PipelineNotifyStatus = (typeof PIPELINE_NOTIFY_STATUSES)[number];

export interface PipelineRunEvent {
  runId: string;
  status: string;
  definitionId: string | null;
  definitionTitle: string | null;
  /** The session that started the run (`pipeline_runs.triggered_by`). */
  triggeredBy: string | null;
  /** The definition's effective approver roles (its own, else the tenant default). */
  approverRoles: readonly string[];
  /** The tenant the run acts for: an approver who holds no grant there is not told (PL-1). */
  contextTenant?: string | null;
  error?: string | null;
  /** The user who caused the move (a cancel); never notified about their own action. */
  actorId?: string | null;
}

/** Roles that can decide a step whatever it names (lib/pipeline-definitions.ts `canDecide`), minus the cross-tenant admin. */
const ALWAYS_DECIDES = ['pipeline-admin'];

/**
 * Users whose pipelines grant includes one of `roles` (or pipeline-admin). With
 * `contextTenant`, only those who also hold a grant in that tenant: Pipelines
 * shows a run only to them (lib/pipelines-scope.ts, ledger PL-1), so nobody is
 * told about a run they could not open.
 */
export async function pipelineApprovers(roles: readonly string[], contextTenant?: string | null): Promise<string[]> {
  try {
    const wanted = new Set([...roles, ...ALWAYS_DECIDES]);
    return (await listUsers())
      .filter((u) => (u.grants['pipelines'] ?? []).some((r) => wanted.has(r)))
      .filter((u) => !contextTenant || rolesForTenant(u.grants, contextTenant).length > 0)
      .map((u) => u.id);
  } catch {
    return [];
  }
}

/**
 * Row 9: a pipeline_runs row ENTERING awaiting_approval, completed or failed →
 * whoever triggered it and the holders of its approver roles. The item lives
 * in the pipelines tenant (href `/pipelines/runs/<id>`), so the grant rule
 * drops anyone without a pipelines grant — an orgiq user who triggered a run
 * from a bot page sees it on the orgiq Runs section instead, not in the bell.
 * Called by providers/pipeline-definitions.ts `updateRecord` only when the
 * status actually moved, so a replayed job event notifies nobody twice.
 */
export async function notifyPipelineRun(ev: PipelineRunEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    if (!(PIPELINE_NOTIFY_STATUSES as readonly string[]).includes(ev.status)) return [];
    const recipients = [...(ev.triggeredBy ? [ev.triggeredBy] : []), ...(await pipelineApprovers(ev.approverRoles, ev.contextTenant))]
      .filter((u) => u !== ev.actorId);
    if (!recipients.length) return [];
    const what = ev.definitionTitle || ev.definitionId || ev.runId;
    const status = ev.status as PipelineNotifyStatus;
    const title = status === 'awaiting_approval' ? `${what} is waiting on an approval`
      : status === 'completed' ? `${what} finished` : status === 'cancelled' ? `${what} was cancelled` : `${what} failed`;
    const body = status === 'failed' && ev.error ? snippet(ev.error)
      : status === 'awaiting_approval' ? `Approved by ${ev.approverRoles.join(' or ') || 'the tenant default'}`
      : `Run ${ev.runId}`;
    return await notify(recipients, {
      type: status === 'awaiting_approval' ? 'approval-requested' : 'system',
      title,
      body,
      payload: { tenant: 'pipelines', kind: 'pipeline-run', runId: ev.runId, status, definitionId: ev.definitionId },
      action: { label: 'Open the run', href: `/pipelines/runs/${encodeURIComponent(ev.runId)}` },
    });
  } catch (err) {
    console.warn(`[social-notify] pipeline producer failed: ${(err as Error).message}`);
    return [];
  }
}

// ── The access tenant ───────

/** What happened to an access request that someone should hear about. */
export type AccessNotifyKind = 'submitted' | 'awaiting' | 'approved-step' | 'rejected' | 'info-requested' | 'withdrawn'
  | 'provisioned' | 'provision-failed' | 'sod-blocked' | 'expiring' | 'expired' | 'revoked'
  // A step's SLA ran out and it reached a new tier of deciders (lib/access-escalation.ts, 2026-10-14).
  | 'escalated'
  // The requester answered a request for information; it rings the approver who asked (ledger AC-4).
  | 'info-answered';

export interface AccessRequestEvent {
  kind: AccessNotifyKind;
  requestId: string;
  itemTitle: string;
  requesterId: string;
  beneficiaryId: string;
  beneficiaryName?: string | null;
  /** The person who caused it; never notified about their own action. Null = the system. */
  actorId?: string | null;
  actorName?: string | null;
  /** `submitted` / `awaiting`: who may decide the current step NOW (lib/access/chain.ts, resolved live).
   * `sod-blocked`: the access admins, who alone may override — heard alongside the parties. */
  approverIds?: readonly string[];
  /** Ledger AC-2: a `sod-blocked` raised when the request was filed (not after approval): it waits on an access admin. */
  atSubmit?: boolean;
  /** The step a decision was taken on. */
  step?: number | null;
  comment?: string | null;
  expiresAt?: string | null;
  /** `escalated`: the level the step reached (the bell dedupes per request, step and level). */
  escalationLevel?: number | null;
}

/**
 * A time as a person reads it in a notification — "1 Dec 2026, 05:15 UTC" (or
 * "1 Dec 2026" with `time: false`). The bell is rendered in many time zones, so
 * the server names UTC rather than guessing; an unparseable value comes back as given.
 */
export function readableWhen(iso: string, opts: { time?: boolean } = {}): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const date = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  if (opts.time === false) return date;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** The record page for a request — inside `/access`, so the grant rule and hrefInsideTenant both hold. */
export const accessRequestHref = (requestId: string): string => `/access/requests/${encodeURIComponent(requestId)}`;

/**
 * The bell for the access tenant. Approvers hear about a request that waits on
 * them (on submit and when it reaches their step); the requester and the
 * beneficiary hear about every decision, the provisioning, the 24-hour expiry
 * warning, the expiry and a revocation. Every item lives in `access` (payload
 * tenant, href `/access/requests/<id>`), so notify()'s grant rule drops anyone
 * who no longer holds an access grant. Never rejects.
 */
export async function notifyAccessRequest(ev: AccessRequestEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const forApprovers = ev.kind === 'submitted' || ev.kind === 'awaiting' || ev.kind === 'escalated' || ev.kind === 'info-answered';
    const parties = [ev.requesterId, ev.beneficiaryId];
    const pool = forApprovers ? [...(ev.approverIds ?? [])]
      : ev.kind === 'sod-blocked' ? [...parties, ...(ev.approverIds ?? [])] : parties;
    const recipients = [...new Set(pool)]
      .filter((u) => !!u && u !== ev.actorId && (!forApprovers || !parties.includes(u)));
    if (!recipients.length) return [];
    // Names only: a raw user id never reaches the bell (AC-5).
    const who = ev.beneficiaryName || 'a colleague';
    const by = ev.actorName || 'An approver';
    const step = ev.step ? ` (step ${ev.step})` : '';
    const when = ev.expiresAt ? readableWhen(ev.expiresAt) : null;
    const copy: Record<AccessNotifyKind, { title: string; body: string; type: string }> = {
      submitted: { type: 'approval-requested', title: `${ev.itemTitle} for ${who} needs your decision`, body: `${ev.actorName ?? 'It was'} ${ev.actorName ? 'asked for it' : 'submitted'}; the request is waiting on you.` },
      awaiting: { type: 'approval-requested', title: `${ev.itemTitle} for ${who} needs your decision`, body: `The request reached a step you may decide${step}.` },
      'approved-step': { type: 'system', title: `${by} approved ${ev.itemTitle}${step}`, body: ev.comment ? snippet(ev.comment) : `${ev.itemTitle} for ${who} moved to its next approval.` },
      rejected: { type: 'system', title: `${by} rejected ${ev.itemTitle}`, body: ev.comment ? snippet(ev.comment) : `${ev.itemTitle} for ${who} was rejected.` },
      'info-requested': { type: 'system', title: `${by} asked for more information on ${ev.itemTitle}`, body: ev.comment ? snippet(ev.comment) : `Answer on the request so ${by} can decide it.` },
      withdrawn: { type: 'system', title: `${ev.itemTitle} was withdrawn`, body: `The request for ${who} stopped; nothing was provisioned.` },
      provisioned: { type: 'system', title: `${ev.itemTitle} is active for ${who}`, body: `Your access is active${when ? ` until ${when}` : ' (standing)'}; open pages pick it up at their next request.` },
      'sod-blocked': { type: 'approval-requested', title: `${ev.itemTitle} for ${who} is blocked by a separation-of-duties policy`, body: ev.atSubmit ? `Filed and waiting on an access admin, who may override it with a written reason or reject it.${ev.comment ? ` ${snippet(ev.comment)}` : ''}` : ev.comment ? `Approved, not provisioned: ${snippet(ev.comment)} An access admin may record an override.` : `${ev.itemTitle} for ${who} is approved but blocked; an access admin may record an override.` },
      'provision-failed': { type: 'system', title: `${ev.itemTitle} was approved but not provisioned`, body: `${ev.itemTitle} for ${who} is approved; the grant write failed and an access admin must look at it.` },
      expiring: { type: 'system', title: `${ev.itemTitle} expires soon`, body: when ? `${ev.itemTitle} for ${who} lapses at ${when}. If the work continues, renew it from the request before then; the renewal goes through the same approval.` : `${ev.itemTitle} for ${who} lapses soon. Renew it from the request if the work continues.` },
      expired: { type: 'system', title: `${ev.itemTitle} expired for ${who}`, body: `${ev.itemTitle} reached its end; the access was removed.` },
      revoked: { type: 'system', title: `${ev.itemTitle} was revoked for ${who}`, body: ev.comment ? snippet(ev.comment) : `${by} revoked ${ev.itemTitle} for ${who}.` },
      'info-answered': { type: 'approval-requested', title: `${by} answered your question on ${ev.itemTitle}`, body: ev.comment ? `${snippet(ev.comment)} The step is back with you to decide.` : `The step${step} is back with you to decide.` },
      escalated: { type: 'approval-requested', title: `${ev.itemTitle} for ${who} escalated to you`, body: `The request${step} waited past its time limit without a decision; you may decide it now.` },
    };
    const c = copy[ev.kind];
    return await notify(recipients, {
      // The expiry warning is once per request; the inbox dedupes on this id too.
      ...(ev.kind === 'expiring' ? { id: `access:expiring:${ev.requestId}` } : {}),
      ...(ev.kind === 'escalated' ? { id: `access:escalated:${ev.requestId}:${ev.step ?? 0}:${ev.escalationLevel ?? 0}` } : {}),
      type: c.type,
      title: c.title,
      body: c.body,
      payload: { tenant: 'access', kind: `access-${ev.kind}`, requestId: ev.requestId, actorId: ev.actorId ?? null },
      action: { label: forApprovers ? 'Review the request' : 'Open the request', href: accessRequestHref(ev.requestId) },
    });
  } catch (err) {
    console.warn(`[social-notify] access producer failed: ${(err as Error).message}`);
    return [];
  }
}

/**
 * The bell for a delegation (2026-10-14): the delegate hears that they decide
 * for the delegator during the window, and hears again when it ends early.
 * Lives in `access` (href the inbox); never rejects.
 */
export async function notifyAccessDelegation(ev: {
  kind: 'delegated' | 'delegation-ended'; delegationId: string; delegatorId: string; delegatorName: string;
  delegateId: string; endsAt: string; actorId: string;
}): Promise<string[]> {
  try {
    if (!sink) return [];
    const recipients = [ev.delegateId, ev.delegatorId].filter((u) => u !== ev.actorId);
    if (!recipients.length) return [];
    const until = readableWhen(ev.endsAt, { time: false });
    return await notify(recipients, {
      id: `access:${ev.kind}:${ev.delegationId}`,
      type: 'system',
      title: ev.kind === 'delegated' ? `${ev.delegatorName} handed you their access decisions until ${until}` : `${ev.delegatorName}'s delegation ended`,
      body: ev.kind === 'delegated'
        ? 'Their steps appear in your Approvals inbox, marked "on behalf of". You never decide a request you submitted or benefit from.'
        : `Delegation ${ev.delegationId} ended early; their steps left your inbox.`,
      payload: { tenant: 'access', kind: `access-${ev.kind}`, delegationId: ev.delegationId, actorId: ev.actorId },
      action: { label: 'Open Approvals', href: '/access/approvals' },
    });
  } catch (err) {
    console.warn(`[social-notify] access delegation producer failed: ${(err as Error).message}`);
    return [];
  }
}

// ── Lobby / channel names ───────────────────────────────────────────────────

/** `<tenant>:dm:<a>:<b>…` → { tenant, members }, or null for any other name. */
export function parseDmLobby(name: string): { tenant: string; members: string[] } | null {
  // The library's parser (realtime-modules /call); this host's DMs carry exactly one tenant segment.
  const parsed = parseDmLobbyName(name);
  return parsed?.kind === 'dm' && /^[a-z][a-z0-9-]*:$/.test(parsed.prefix) ? { tenant: parsed.prefix.slice(0, -1), members: parsed.members } : null;
}

/**
 * The page a call's lobby or originating channel belongs to, for every tenant's page huddles
 * (`orgiq:initiative:<id>`, `assessment:team:TEAM-…`, an assessment document call, `pipelines:run:<id>`).
 * Only the canonical shapes; null for anything else (the caller then falls back to the tenant's home).
 */
export function pageHuddleHref(lobby: string, channel?: string | null): string | null {
  const initiative = /^orgiq:initiative:([^\s/?#]{1,128})$/.exec(lobby) ?? /^initiative:([^\s/?#]{1,128})$/.exec(channel ?? '');
  if (initiative) return `/iq/projects/${encodeURIComponent(initiative[1]!)}`;
  const team = /^assessment:team:(TEAM-[A-Za-z0-9-]{1,120})$/.exec(lobby);
  if (team) return `/assessment/teams/${encodeURIComponent(team[1]!)}`;
  const run = /^pipelines:run:([^\s/?#]{1,256})$/.exec(lobby);
  if (run) return `/pipelines/runs/${encodeURIComponent(run[1]!)}`;
  const doc = /^assessment-document:(\/assessment\/[a-z-]+\?doc=[^\s]+)$/.exec(channel ?? '');
  if (doc) return doc[1]!;
  return null;
}

/** Where a conversation in `tenant` opens. Social DMs have their own page; a page huddle opens its page; elsewhere, the tenant's home. */
export function conversationHref(tenant: string, lobby: string, channel?: string | null): string {
  if (tenant === 'social') return `/social/dms/${encodeURIComponent(lobby)}`;
  const page = pageHuddleHref(lobby, channel);
  if (page && hrefInsideTenant(tenant, page)) return page;
  if (tenant === 'assessment') return '/assessment/teams';
  if (tenant === 'pipelines') return '/pipelines/runs';
  return '/iq/projects';
}

// ── orgiq: work assigned, budget envelope granted ───────────────────────────

/** The orgiq user linked to an org-graph person (`app_users.person_id`), if any. */
export async function userForPerson(personId: string | null | undefined): Promise<string | null> {
  if (!personId) return null;
  try {
    return (await listUsers()).find((u) => u.personId === personId)?.id ?? null;
  } catch {
    return null;
  }
}

export interface WorkItemAssignedEvent {
  workItemId: string;
  title: string;
  projectId: string;
  /** The new assignee, a person id (`work_items.assignee_id`). */
  assigneePersonId: string;
  /** The session user who made the change. */
  actorId: string | null;
}

/** A work item's assignee changed to someone else → that person's user, not the actor. */
export async function notifyWorkItemAssigned(ev: WorkItemAssignedEvent): Promise<void> {
  try {
    if (!sink) return;
    const userId = await userForPerson(ev.assigneePersonId);
    if (!userId || userId === ev.actorId) return;
    const by = ev.actorId ? ` by ${await displayName(ev.actorId)}` : '';
    await notify([userId], {
      id: `work-assigned:${ev.workItemId}:${userId}`,
      type: 'system',
      title: `Assigned to you: ${snippet(ev.title, 80)}`,
      body: `Assigned${by}`,
      payload: { tenant: 'orgiq', kind: 'work-assigned', workItemId: ev.workItemId, projectId: ev.projectId, actorId: ev.actorId },
      action: { label: 'Open the initiative', href: `/iq/projects/${encodeURIComponent(ev.projectId)}` },
    });
  } catch (err) {
    console.warn(`[social-notify] work-assigned producer failed: ${(err as Error).message}`);
  }
}

export interface SocialMessageRemovedEvent {
  /** The channel's library name, `social:ch:<slug>`. */
  channel: string;
  slug: string;
  /** What the channel is called now (`#<handle>`); the slug until it is renamed. */
  handle?: string;
  messageId: string;
  authorId: string;
  moderatorId: string;
  reason: string;
}

/**
 * A moderator removed someone's message (S-2) → its author, never the
 * moderator: who, in which channel, and the reason (the message's text is not
 * repeated; it is gone). One item per message.
 */
export async function notifySocialMessageRemoved(ev: SocialMessageRemovedEvent): Promise<string[]> {
  try {
    if (!sink || !ev.authorId || ev.authorId === ev.moderatorId) return [];
    const named = await displayName(ev.moderatorId);
    const by = named && named !== ev.moderatorId ? named : 'A moderator';
    return await notify([ev.authorId], {
      id: `social-removed:${ev.channel}|${ev.messageId}`,
      type: 'system',
      title: `${by} removed your message in #${ev.handle || ev.slug}`,
      body: `Reason: ${snippet(ev.reason, 200)}`,
      payload: { tenant: 'social', kind: 'message-removed', channel: ev.channel, slug: ev.slug, messageId: ev.messageId, moderatorId: ev.moderatorId },
      action: { label: 'Open the channel', href: `/social/channels/${encodeURIComponent(ev.slug)}` },
    });
  } catch (err) {
    console.warn(`[social-notify] message-removed producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface SocialTeamRemovalEvent {
  teamId: string;
  teamName: string;
  removedId: string;
  managerId: string;
  /** Optional: said in the item when the manager gave one. */
  reason?: string | null;
  /** Bumps the item id so a second removal (after being added back) is a new item. */
  at: string;
}

/**
 * A team's owner removed someone from it (S-2, CM-31) → the removed person,
 * never the owner and never someone who left on their own: which team, who
 * removed them, and the reason if one was given. Their team is gone from their
 * rail, so the action goes to the Teams page rather than the team.
 */
export async function notifySocialTeamRemoval(ev: SocialTeamRemovalEvent): Promise<string[]> {
  try {
    if (!sink || !ev.removedId || ev.removedId === ev.managerId) return [];
    const named = await displayName(ev.managerId);
    const by = named && named !== ev.managerId ? named : 'The team\'s owner';
    return await notify([ev.removedId], {
      id: `social-team-removed:${ev.teamId}|${ev.removedId}|${ev.at}`,
      type: 'system',
      title: `${by} removed you from the team ${snippet(ev.teamName, 80)}`,
      body: ev.reason ? `Reason: ${snippet(ev.reason, 200)}` : 'You no longer see its channels.',
      payload: { tenant: 'social', kind: 'team-member-removed', teamId: ev.teamId, managerId: ev.managerId },
      action: { label: 'Open Teams', href: '/social/teams' },
    });
  } catch (err) {
    console.warn(`[social-notify] team-removed producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface BudgetGrantEvent {
  grantId: string;
  initiativeId: string;
  /** Null for an initiative-level standing envelope (no active sprint when it was granted). */
  sprintId: string | null;
  granteePersonId: string;
  amountUsd: number;
  actorId: string | null;
}

/** A sprint envelope was granted → the grantee's user, not the granting release manager. */
export async function notifyBudgetGranted(ev: BudgetGrantEvent): Promise<void> {
  try {
    if (!sink) return;
    const userId = await userForPerson(ev.granteePersonId);
    if (!userId || userId === ev.actorId) return;
    await notify([userId], {
      id: `budget-grant:${ev.grantId}`,
      type: 'system',
      title: `You were granted a $${ev.amountUsd.toLocaleString('en-US')} sprint envelope`,
      body: ev.sprintId ? `Initiative ${ev.initiativeId}, sprint ${ev.sprintId}` : `Initiative ${ev.initiativeId}, standing (no sprint)`,
      payload: { tenant: 'orgiq', kind: 'budget-grant', grantId: ev.grantId, initiativeId: ev.initiativeId, sprintId: ev.sprintId, actorId: ev.actorId },
      action: { label: 'Open the initiative', href: `/iq/projects/${encodeURIComponent(ev.initiativeId)}` },
    });
  } catch (err) {
    console.warn(`[social-notify] budget-grant producer failed: ${(err as Error).message}`);
  }
}

// ── Mentions in tenant discussions (orgiq / pipelines / assessment) ─────────

/** Where each discussion family's thread opens in the portal, or null when it cannot be named. */
export async function tenantDiscussionLink(bare: string): Promise<{ tenant: 'orgiq' | 'assessment' | 'pipelines' | 'access'; href: string; label: string; place: string } | null> {
  const m = /^(orgiq:initiative|orgiq:work|orgiq:design|pipelines:run|pipelines:def|assessment:doc|assessment:team|access:req):(\S+)$/.exec(bare);
  if (!m) return null;
  const id = m[2]!;
  switch (m[1]) {
    case 'access:req':
      return { tenant: 'access', href: accessRequestHref(id), label: 'Open the request', place: 'a request discussion' };
    case 'orgiq:initiative':
      return { tenant: 'orgiq', href: `/iq/projects/${encodeURIComponent(id)}`, label: 'Open the discussion', place: 'an initiative discussion' };
    case 'orgiq:work': {
      const { getWorkItem } = await import('../providers/work-items.js');
      const item = await getWorkItem(id);
      if (!item?.projectId) return null;
      return { tenant: 'orgiq', href: `/iq/projects/${encodeURIComponent(item.projectId)}?tab=work&item=${encodeURIComponent(id)}&view=comments`, label: 'Open the discussion', place: 'a work item discussion' };
    }
    case 'orgiq:design':
      return { tenant: 'orgiq', href: `/iq/designs/${encodeURIComponent(id)}`, label: 'Open the design', place: 'a design discussion' };
    case 'pipelines:run':
      return { tenant: 'pipelines', href: `/pipelines/runs/${encodeURIComponent(id)}`, label: 'Open the run', place: 'a run discussion' };
    case 'pipelines:def':
      return { tenant: 'pipelines', href: `/pipelines/definitions?open=${encodeURIComponent(id)}`, label: 'Open the definition', place: 'a definition discussion' };
    case 'assessment:team':
      return { tenant: 'assessment', href: `/assessment/teams/${encodeURIComponent(id)}?tab=discussion`, label: 'Open the team discussion', place: 'a team discussion' };
    default:
      return { tenant: 'assessment', href: assessmentDocumentHref(id, 'editor'), label: 'Open the document chat', place: 'a document chat' };
  }
}

/** May `userId` read this family's chat right now? Fresh directory read, the
 * family's own read authority (live-principal's check), then any explicit
 * conversation membership rows. False on any doubt. */
export async function currentlyReadsTenantChannel(userId: string, bare: string, scope?: AuthorityScope): Promise<boolean> {
  try {
    const { tenantChannelFamily } = await import('./tenant-channels.js');
    const { holdsChannelAuthority } = await import('./live-principal.js');
    const family = tenantChannelFamily(bare);
    if (!family || !family.services.has('chat')) return false;
    const user = await getUser(userId, { authoritative: true });
    const roles = user?.grants[family.tenant] ?? [];
    if (!user || !roles.length) return false;
    let ok = false;
    for (const role of roles) {
      const session = { sub: userId, tenant: family.tenant, role, grants: user.grants, epoch: user.epoch, iat: 0, name: user.displayName } as unknown as Parameters<typeof holdsChannelAuthority>[0];
      if (await holdsChannelAuthority(session, family.read)) { ok = true; break; }
    }
    if (!ok) return false;
    // The REST read's 404 half (a team that no longer exists), as the gateway asks it.
    if (family.channelResource) {
      const { pageResourceVisible } = await import('./page-resources.js');
      if (!await pageResourceVisible(family.channelResource, bare, userId)) return false;
    }
    const { socialChat } = await import('./social-chat.js');
    const chat = socialChat(); await chat.ready;
    // One send's readers share its membership read (realtime-modules 0.108
    // plugin scope); a change during the send makes this a fresh read.
    const rows = await chat.membershipStore.listMembers(bare, scope?.active ? { scope } : {});
    return !rows.length || rows.some((row) => row.userId === userId && row.removedAt == null);
  } catch {
    return false;
  }
}

/**
 * The notifications service's read admission (realtime-modules 0.118
 * `notifications({ admit })`), asked FRESH for every record on every delivery
 * (live fan-out, connect replay, history): an item about a tenant discussion
 * (its `channel` is a tenant family with chat — a page thread's "new
 * messages", a mention) reaches the user only while they read that channel
 * now (`currentlyReadsTenantChannel`). Items about anything else (DMs, Social
 * channels, calls, approvals) were decided by their producer's own gate and
 * are delivered as before. Concurrent asks for the same (user, channel) — a
 * replay of several items on one thread — share one in-flight verdict; no
 * verdict outlives its ask.
 */
const admitting = new Map<string, Promise<boolean>>();
export async function admitTenantNotification(userId: string, record: { channel?: string; payload?: Record<string, unknown> }): Promise<boolean> {
  // An interviews bell is for one role (`payload.audience`): it reaches the user only while they still hold it.
  if (record.payload?.['tenant'] === 'interviews') return admitInterviewsBell(userId, record.payload);
  const fromPayload = record.payload?.['chatUnread'] ?? record.payload?.['channel'];
  const channel = typeof record.channel === 'string' && record.channel ? record.channel : typeof fromPayload === 'string' ? fromPayload : '';
  if (!channel) return true;
  const { tenantChannelFamily } = await import('./tenant-channels.js');
  if (!tenantChannelFamily(channel)?.services.has('chat')) return true;
  const key = `${userId}\u0000${channel}`;
  let pending = admitting.get(key);
  if (!pending) {
    pending = currentlyReadsTenantChannel(userId, channel).finally(() => admitting.delete(key));
    admitting.set(key, pending);
  }
  return pending;
}

/**
 * `@<name>` in a message on an orgiq/pipelines/assessment discussion channel:
 * resolved against the people holding a grant in the channel's tenant, then
 * each is asked the family's current read authority — someone who cannot open
 * the link is never notified. Never the sender; deduped; recipients never come
 * from the message body beyond the resolved names.
 */
export async function notifyTenantChannelMention(ev: { channel: string; sender: string; senderName?: string; text: string; scope?: AuthorityScope }): Promise<string[]> {
  try {
    if (!sink || !ev.text.includes('@')) return [];
    const link = await tenantDiscussionLink(ev.channel);
    if (!link) return [];
    const candidates = (await resolveMentions(ev.text, link.tenant)).filter((u) => u !== ev.sender);
    const readers: string[] = [];
    for (const userId of new Set(candidates)) if (await currentlyReadsTenantChannel(userId, ev.channel, ev.scope)) readers.push(userId);
    if (!readers.length) return [];
    const name = await displayName(ev.sender, ev.senderName);
    return await notify(readers, {
      type: 'mention',
      title: `${name} mentioned you in ${link.place}`,
      body: snippet(ev.text) || 'New message',
      channel: ev.channel,
      payload: { tenant: link.tenant, kind: 'mention', channel: ev.channel, actorId: ev.sender, actorName: name },
      action: { label: link.label, href: link.href },
    });
  } catch (err) {
    console.warn(`[social-notify] tenant mention failed: ${(err as Error).message}`);
    return [];
  }
}

// ── The interviews tenant (docs/interviews-tenant-plan.md row I1.4; I5.6 adds the rest) ──────────
//
// The notification store is shared by every tenant, so an interviews bell carries the opening's title and the
// round's name and nothing about the candidate: no name, no reason, no time (row I5.6, "no content of the
// interview in a bell"). Each names the role it is for (`audience`); admitTenantNotification delivers it, live or
// on replay, only while the user still holds that role in the tenant, so someone who lost it is not shown it.

const INTERVIEWS_AUDIENCES: ReadonlySet<string> = new Set(['recruiter', 'interviewer', 'hiring-manager']);

/** Does `userId` hold `role` in the interviews tenant now? False on any doubt. */
async function holdsInterviewsRole(userId: string, role: string): Promise<boolean> {
  try {
    const user = await getUser(userId, { authoritative: true });
    return !!user && (user.grants['interviews'] ?? []).includes(role);
  } catch {
    return false;
  }
}

/** An interviews bell reaches its audience's holders only; one without an audience reaches anyone still in the tenant. */
export async function admitInterviewsBell(userId: string, payload: Record<string, unknown>): Promise<boolean> {
  const audience = payload['audience'];
  if (typeof audience === 'string' && INTERVIEWS_AUDIENCES.has(audience)) return holdsInterviewsRole(userId, audience);
  return holdsGrant(userId, 'interviews');
}

/** A notification id that names the round without spelling out its id. */
function roundKey(interviewId: string): string {
  let h = 0x811c9dc5;
  for (let k = 0; k < interviewId.length; k++) { h ^= interviewId.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

export interface InterviewSeatedEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** Everyone newly in a seat; the actor is never told about their own write. */
  userIds: readonly string[];
  actorId: string;
  /** True for a reassignment, so the item reads "now" rather than "new". */
  reassigned: boolean;
}

/** A round was assigned or reassigned → each newly seated interviewer, a bell that opens My interviews. */
export async function notifyInterviewSeated(ev: InterviewSeatedEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const to = ev.userIds.filter((u) => u !== ev.actorId);
    if (!to.length) return [];
    const by = await displayName(ev.actorId);
    const sent: string[] = [];
    for (const userId of new Set(to)) {
      sent.push(...await notify([userId], {
        id: `interview-seated:${roundKey(ev.interviewId)}:${userId}:${Date.now().toString(36)}`,
        type: 'system',
        title: `${ev.reassigned ? 'You are now on' : 'You have a new round'}: ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
        body: `Assigned by ${by}. Accept or decline it in My interviews.`,
        payload: { tenant: 'interviews', kind: 'interview-assigned', audience: 'interviewer', actorId: ev.actorId },
        action: { label: 'Open My interviews', href: '/interviews/my-interviews' },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-seated producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewUnseatedEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** Everyone a reassignment took off the round; the actor is never told about their own write. */
  userIds: readonly string[];
  actorId: string;
}

/** A reassignment took someone off a round → each of them, a bell, so a round they held does not just vanish (CA-27). */
export async function notifyInterviewUnseated(ev: InterviewUnseatedEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const to = [...new Set(ev.userIds.filter((u) => u !== ev.actorId))];
    if (!to.length) return [];
    const by = await displayName(ev.actorId);
    const sent: string[] = [];
    for (const userId of to) {
      sent.push(...await notify([userId], {
        id: `interview-unseated:${roundKey(ev.interviewId)}:${userId}:${Date.now().toString(36)}`,
        type: 'system',
        title: `You were taken off: ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
        body: `${by} gave your seat to someone else. There is nothing more for you to do on this round.`,
        payload: { tenant: 'interviews', kind: 'interview-unseated', audience: 'interviewer', actorId: ev.actorId },
        action: { label: 'Open My interviews', href: '/interviews/my-interviews' },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-unseated producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewTimedEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** The lead and the panel; the actor is never told about their own write. */
  userIds: readonly string[];
  actorId: string;
  /** True when the round already had a time, so the item reads "a new time". */
  changed: boolean;
  /** True when the time was taken away: the item reads "no longer has a time". */
  cleared?: boolean;
  /** The new time is on another day: each seat is asked to accept again (ledger C-29). */
  reask?: boolean;
}

/** A round was given or moved to a time → its lead and panel, a bell that opens My interviews. The time itself is on the page, in the viewer's zone. */
export async function notifyInterviewTimed(ev: InterviewTimedEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const to = [...new Set(ev.userIds.filter((u) => u !== ev.actorId))];
    if (!to.length) return [];
    const by = await displayName(ev.actorId);
    const sent: string[] = [];
    for (const userId of to) {
      sent.push(...await notify([userId], {
        id: `interview-timed:${roundKey(ev.interviewId)}:${userId}:${Date.now().toString(36)}`,
        type: 'system',
        title: `${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)} ${ev.cleared ? 'no longer has a time' : ev.changed ? 'has a new time' : 'has a time'}`,
        body: ev.cleared ? `Cleared by ${by}. You are told again when it has a new one.`
          : ev.reask ? `Moved to another day by ${by}. Accept it again in My interviews if the new day works for you.`
          : `Set by ${by}. See the time in My interviews.`,
        payload: { tenant: 'interviews', kind: 'interview-timed', audience: 'interviewer', actorId: ev.actorId },
        action: { label: 'Open My interviews', href: '/interviews/my-interviews' },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-timed producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewDeclinedEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  recruiterIds: readonly string[];
  declinerId: string;
  seat: 'lead' | 'panel';
}

/** Someone declined a seat → the recruiters, a bell that opens the round on the candidate's profile. The reason stays on the page. */
export async function notifyInterviewDeclined(ev: InterviewDeclinedEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const who = await displayName(ev.declinerId);
    return await notify(ev.recruiterIds.filter((u) => u !== ev.declinerId), {
      id: `interview-declined:${roundKey(ev.interviewId)}:${ev.declinerId}:${Date.now().toString(36)}`,
      type: 'system',
      title: `${who} declined ${ev.seat === 'lead' ? 'to lead' : 'a panel seat on'} ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
      body: ev.seat === 'lead' ? 'The round needs a new lead. Open it to reassign.' : 'The round goes ahead without them. Open it to change the panel.',
      payload: { tenant: 'interviews', kind: 'interview-declined', audience: 'recruiter', actorId: ev.declinerId },
      action: { label: 'Open the round', href: `/interviews/rounds/${encodeURIComponent(ev.interviewId)}` },
    });
  } catch (err) {
    console.warn(`[social-notify] interview-declined producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewStartingSoonEvent {
  interviewId: string;
  /** The scheduled instant the bell is for; part of its id, so a moved time rings again and the same time never twice. */
  scheduledAt: string;
  minutes: number;
  openingTitle: string;
  roundName: string;
  userIds: readonly string[];
}

/** A round is about to start → its lead and panel, once each per scheduled time, a bell that opens My interviews. Says no more than the title, the round and the minutes. */
export async function notifyInterviewStartingSoon(ev: InterviewStartingSoonEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const sent: string[] = [];
    const inbox = notificationInbox();
    for (const userId of new Set(ev.userIds)) {
      const id = `interview-soon:${roundKey(ev.interviewId)}:${userId}:${roundKey(ev.scheduledAt)}`;
      // Idempotent in the store (O-043): the bell's id is its dedupe key (round, person, instant). One already in the person's
      // inbox (rung before a restart) is not rung again. An inbox that cannot be read rings: a second bell beats a missing one.
      if (inbox && (await inbox.listForUser(userId).catch(() => [])).some((r) => r.id === id)) continue;
      sent.push(...await notify([userId], {
        id,
        type: 'system',
        title: `${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)} starts in ${ev.minutes} minutes`,
        body: 'Open My interviews to get ready.',
        payload: { tenant: 'interviews', kind: 'interview-starting-soon', audience: 'interviewer' },
        action: { label: 'Open My interviews', href: '/interviews/my-interviews' },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-starting-soon producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewConsentOffEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** The recruiter who owns the opening. */
  recruiterId: string;
  /** What is off now, in plain words ("no recording, no Milo"); empty when everything is back on. */
  offLabel: string;
  /** A part off is one the deployment requires (row I6.4): the round cannot go ahead as set up. */
  blocked?: boolean;
}

/**
 * The candidate's answers leave a part of a round off, or change what is off → the opening's recruiter, so they can arrange what
 * replaces it (decision 5, row I2.5). Names the opening, the round and the parts; never the candidate or why.
 */
export async function notifyInterviewConsentOff(ev: InterviewConsentOffEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const round = `${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`;
    return await notify([ev.recruiterId], {
      id: `interview-consent:${roundKey(ev.interviewId)}:${ev.recruiterId}:${Date.now().toString(36)}`,
      type: 'system',
      title: ev.offLabel && ev.blocked ? `${round} cannot go ahead as set: ${ev.offLabel}`
        : ev.offLabel ? `${round} runs with ${ev.offLabel}` : `${round} runs with everything on again`,
      body: ev.offLabel && ev.blocked
        ? 'This interview needs a part the candidate said no to, so it cannot start as it is set up. The candidate has been told you will be in touch. Open Upcoming to arrange what happens next.'
        : ev.offLabel
          ? 'The interview goes ahead without that part. Open Upcoming to arrange what replaces it.'
          : 'The recording, the transcript and Milo are all on for this round now.',
      payload: { tenant: 'interviews', kind: 'interview-consent-off', audience: 'recruiter' },
      action: { label: 'Open Upcoming', href: '/interviews/upcoming' },
    });
  } catch (err) {
    console.warn(`[social-notify] interview-consent-off producer failed: ${(err as Error).message}`);
    return [];
  }
}

// ── The interviews tenant, after the call (row I5.6: scorecard due, submitted, decided; lane DEBRIEF) ──────────
//
// Same shape as the bells above: the opening's title and the round's name, the actor's name where there is one,
// never the candidate, a rating, a recommendation or a reason. Each opens the place to act by the round's id, so no
// candidate id is stored in the shared notification store either (/interviews/rounds/:id/debrief resolves it).

const debriefOfRound = (interviewId: string): string => `/interviews/rounds/${encodeURIComponent(interviewId)}/debrief`;

export interface InterviewScorecardDueEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** The lead and the panel of the round that ended. */
  userIds: readonly string[];
}

/** A round ended → each seat, once, a bell that opens My interviews where the scorecard is due. */
export async function notifyInterviewScorecardDue(ev: InterviewScorecardDueEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const sent: string[] = [];
    for (const userId of new Set(ev.userIds)) {
      sent.push(...await notify([userId], {
        id: `interview-scorecard-due:${roundKey(ev.interviewId)}:${userId}`,
        type: 'system',
        title: `Your scorecard is due: ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
        body: 'The interview has ended. Fill in your scorecard from My interviews.',
        payload: { tenant: 'interviews', kind: 'interview-scorecard-due', audience: 'interviewer' },
        action: { label: 'Open My interviews', href: '/interviews/my-interviews' },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-scorecard-due producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewScorecardOverdueEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** How long after the end the reminder rings (lib/interviews/overdue.ts), for its words. */
  hours: number;
  /** The seats whose scorecard is still not in. */
  userIds: readonly string[];
}

/**
 * A round ended a while ago and a seat's scorecard is still not in (ledger row C-17) → that seat, once, a bell that opens
 * the scorecard. Says the opening and the round, never the candidate. Idempotent in the store as the starting-soon bell
 * is (O-043): the id names the round and the person, and one already in the person's inbox is not rung again.
 */
export async function notifyInterviewScorecardOverdue(ev: InterviewScorecardOverdueEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const sent: string[] = [];
    const inbox = notificationInbox();
    const since = ev.hours === 24 ? 'a day' : ev.hours === 1 ? 'an hour' : ev.hours % 24 === 0 ? `${ev.hours / 24} days` : `${ev.hours} hours`;
    for (const userId of new Set(ev.userIds)) {
      const id = `interview-scorecard-overdue:${roundKey(ev.interviewId)}:${userId}`;
      if (inbox && (await inbox.listForUser(userId).catch(() => [])).some((r) => r.id === id)) continue;
      sent.push(...await notify([userId], {
        id,
        type: 'system',
        title: `Your scorecard is overdue: ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
        body: `The interview ended more than ${since} ago and your scorecard is not in yet. Fill it in while the interview is fresh.`,
        payload: { tenant: 'interviews', kind: 'interview-scorecard-overdue', audience: 'interviewer' },
        action: { label: 'Open the scorecard', href: `/interviews/rounds/${encodeURIComponent(ev.interviewId)}/scorecard` },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-scorecard-overdue producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewScorecardOverdueRecruiterEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  hours: number;
  /** How many seats on the round still owe. */
  owing: number;
  /** The opening's recruiter. */
  userIds: readonly string[];
}

/**
 * The recruiter's copy of the overdue reminder (ledger C-29, audit CA-5): the round still owes scorecards, so they can
 * chase the seat or waive it on the debrief. Once per round and recruiter, as the seat's own copy is. Never names the
 * candidate: it opens the debrief by the round.
 */
export async function notifyInterviewScorecardOverdueRecruiter(ev: InterviewScorecardOverdueRecruiterEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const sent: string[] = [];
    const inbox = notificationInbox();
    const since = ev.hours === 24 ? 'a day' : ev.hours === 1 ? 'an hour' : ev.hours % 24 === 0 ? `${ev.hours / 24} days` : `${ev.hours} hours`;
    const cards = ev.owing === 1 ? 'A scorecard is' : `${ev.owing} scorecards are`;
    for (const userId of new Set(ev.userIds)) {
      const id = `interview-scorecard-overdue-recruiter:${roundKey(ev.interviewId)}:${userId}`;
      if (inbox && (await inbox.listForUser(userId).catch(() => [])).some((r) => r.id === id)) continue;
      sent.push(...await notify([userId], {
        id,
        type: 'system',
        title: `Scorecards overdue: ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
        body: `${cards} still not in more than ${since} after the interview ended. Remind the interviewer, or waive it on the debrief with a reason.`,
        payload: { tenant: 'interviews', kind: 'interview-scorecard-overdue', audience: 'recruiter' },
        action: { label: 'Open the debrief', href: `/interviews/rounds/${encodeURIComponent(ev.interviewId)}/debrief` },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-scorecard-overdue-recruiter producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewCancelledEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** The lead and the panel of the round. */
  userIds: readonly string[];
  /** Who cancelled it: never told of their own move. */
  actorId: string;
  /** The reason in words (lib/interviews/cancel.ts CANCEL_REASON_LABEL). Nothing about the candidate. */
  reasonLabel: string;
  /** true for "did not take place" (no show), false for a cancel. */
  notHeld: boolean;
}

/** A round was cancelled or marked as not having taken place → each seat but the actor's, once. No scorecard is owed. */
export async function notifyInterviewCancelled(ev: InterviewCancelledEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const to = [...new Set(ev.userIds.filter((u) => u !== ev.actorId))];
    if (!to.length) return [];
    const by = await displayName(ev.actorId);
    const sent: string[] = [];
    for (const userId of to) {
      sent.push(...await notify([userId], {
        id: `interview-cancelled:${roundKey(ev.interviewId)}:${userId}`,
        type: 'system',
        title: `${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)} ${ev.notHeld ? 'did not take place' : 'is cancelled'}`,
        body: `${snippet(ev.reasonLabel, 60)}. Recorded by ${by}. No scorecard is due for it.`,
        payload: { tenant: 'interviews', kind: 'interview-cancelled', audience: 'interviewer', actorId: ev.actorId },
        action: { label: 'Open My interviews', href: '/interviews/my-interviews' },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-cancelled producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewOpeningClosedEvent {
  openingId: string;
  openingTitle: string;
  /** The seats of the opening's scheduled rounds and its hiring manager. */
  userIds: readonly string[];
  actorId: string;
  scheduledRounds: number;
}

/**
 * An opening with scheduled rounds was closed (routes/interviews/openings.ts, C-33 CA-24) → the seats of those rounds and the
 * hiring manager, but not who closed it. Closing cancels nothing: the bell says the rounds go ahead unless someone cancels them.
 */
export async function notifyInterviewOpeningClosed(ev: InterviewOpeningClosedEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const to = [...new Set(ev.userIds.filter((u) => u !== ev.actorId))];
    if (!to.length) return [];
    const by = await displayName(ev.actorId);
    const rounds = ev.scheduledRounds === 1 ? '1 scheduled round' : `${ev.scheduledRounds} scheduled rounds`;
    return await notify(to, {
      id: `interview-opening-closed:${ev.openingId}:${Date.now().toString(36)}`,
      type: 'system',
      title: `${snippet(ev.openingTitle, 80)} is closed`,
      body: `Closed by ${by}. It still has ${rounds}; they go ahead unless someone cancels them.`,
      payload: { tenant: 'interviews', kind: 'interview-opening-closed', audience: 'interviewer', actorId: ev.actorId },
      action: { label: 'Open Upcoming', href: '/interviews/upcoming' },
    });
  } catch (err) {
    console.warn(`[social-notify] interview-opening-closed producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewCantMakeEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** The holders of the recruiter role in the tenant. */
  recruiterIds: readonly string[];
}

/**
 * The candidate said they cannot make the time (lib/interviews/cant-make.ts) → the recruiters, a bell that opens the round on
 * the candidate's profile. Names the round and the opening only: never the candidate, their note or the time.
 */
export async function notifyInterviewCantMake(ev: InterviewCantMakeEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    return await notify([...new Set(ev.recruiterIds)], {
      id: `interview-cant-make:${roundKey(ev.interviewId)}:${Date.now().toString(36)}`,
      type: 'system',
      title: `The candidate can't make ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
      body: 'They have been told you will be in touch. Open the round to arrange a new time.',
      payload: { tenant: 'interviews', kind: 'interview-cant-make', audience: 'recruiter' },
      action: { label: 'Open the round', href: `/interviews/rounds/${encodeURIComponent(ev.interviewId)}` },
    });
  } catch (err) {
    console.warn(`[social-notify] interview-cant-make producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewScorecardInEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  authorId: string;
  /** The opening's recruiter: told of every first version and every correction. */
  recruiterId: string;
  /** True for a correction (a version after the first). */
  corrected: boolean;
  /** The opening's hiring manager when this first version was the last seat's; null otherwise. */
  allInTo: string | null;
}

/** A scorecard was submitted or corrected → the recruiter; the last seat's first version → also the hiring manager. Opens the debrief. */
export async function notifyInterviewScorecardIn(ev: InterviewScorecardInEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const round = `${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`;
    const who = await displayName(ev.authorId);
    const sent: string[] = [];
    if (ev.recruiterId !== ev.authorId) {
      sent.push(...await notify([ev.recruiterId], {
        id: `interview-scorecard-in:${roundKey(ev.interviewId)}:${roundKey(ev.authorId)}:${ev.recruiterId}:${Date.now().toString(36)}`,
        type: 'system',
        title: ev.corrected ? `${who} corrected their scorecard: ${round}` : `${who} submitted a scorecard: ${round}`,
        body: ev.corrected ? 'The earlier version stays readable. Open the debrief to read the new one.' : 'Open the debrief to read it beside the others.',
        payload: { tenant: 'interviews', kind: ev.corrected ? 'interview-scorecard-corrected' : 'interview-scorecard-submitted', audience: 'recruiter', actorId: ev.authorId },
        action: { label: 'Open the debrief', href: debriefOfRound(ev.interviewId) },
      }));
    }
    if (!ev.corrected && ev.allInTo && ev.allInTo !== ev.authorId) {
      sent.push(...await notify([ev.allInTo], {
        id: `interview-scorecards-all-in:${roundKey(ev.interviewId)}:${ev.allInTo}`,
        type: 'system',
        title: `Every scorecard is in: ${round}`,
        body: 'Open the debrief to read them side by side.',
        payload: { tenant: 'interviews', kind: 'interview-scorecards-all-in', audience: 'hiring-manager' },
        action: { label: 'Open the debrief', href: debriefOfRound(ev.interviewId) },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-scorecard-in producer failed: ${(err as Error).message}`);
    return [];
  }
}

export interface InterviewDecidedEvent {
  /** A round of the application, so the bell opens its debrief without naming the candidate. */
  interviewId: string;
  applicationId: string;
  openingTitle: string;
  recruiterId: string;
  deciderId: string;
}

/** The hiring manager recorded a decision → the opening's recruiter. Says that one was recorded and by whom; the decision and the reason are on the page. */
export async function notifyInterviewDecided(ev: InterviewDecidedEvent): Promise<string[]> {
  try {
    if (!sink || ev.recruiterId === ev.deciderId) return [];
    const who = await displayName(ev.deciderId);
    return await notify([ev.recruiterId], {
      id: `interview-decided:${roundKey(ev.applicationId)}:${ev.recruiterId}:${Date.now().toString(36)}`,
      type: 'system',
      title: `A decision was recorded on ${snippet(ev.openingTitle, 80)}`,
      body: `Recorded by ${who}. Open the debrief to read it and arrange what follows.`,
      payload: { tenant: 'interviews', kind: 'interview-decided', audience: 'recruiter', actorId: ev.deciderId },
      action: { label: 'Open the debrief', href: debriefOfRound(ev.interviewId) },
    });
  } catch (err) {
    console.warn(`[social-notify] interview-decided producer failed: ${(err as Error).message}`);
    return [];
  }
}

// ── The interviews tenant, the waiting room (gap audit 2026-11-20 §4) ─────────────────────────────────────────
//
// The candidate knocked: each seat of the round (the lead and the panel) gets one bell per waiting spell, opening the
// room. The bell's id names the round, the person and the spell (the knock's instant), so a page refresh (the same
// spell) never rings again and a later spell rings afresh. When the spell is over (let in, turned away, the round
// ended or cancelled) the bells leave every inbox through the library's resolve. Says the opening and the round, never
// the candidate's name.

const WAITING_PREFIX = 'interview-waiting:';
const waitingKey = (interviewId: string, userId: string, knockedAt: string): string =>
  `${WAITING_PREFIX}${roundKey(interviewId)}:${userId}:${roundKey(knockedAt)}`;
/** The waiting bell's id for one seat and one spell (lib/interviews/waiting-room.ts reads an inbox for it). */
export const waitingBellId = waitingKey;

export interface InterviewWaitingEvent {
  interviewId: string;
  openingTitle: string;
  roundName: string;
  /** The lead and the panel of the round. */
  userIds: readonly string[];
  /** The round's lead: the panel's bell says when they may let the candidate in (CA-25). */
  leadId?: string;
  /** The knock's instant: the waiting spell this bell is for. */
  knockedAt: string;
}

/** The candidate is waiting → each seat, once per waiting spell, a bell that opens the room. Resolves to who was rung. */
export async function notifyInterviewWaiting(ev: InterviewWaitingEvent): Promise<string[]> {
  try {
    if (!sink) return [];
    const sent: string[] = [];
    const inbox = notificationInbox();
    for (const userId of new Set(ev.userIds)) {
      const id = waitingKey(ev.interviewId, userId, ev.knockedAt);
      // Idempotent in the store, as the starting-soon bell is: one already in the person's inbox is not rung again.
      if (inbox && (await inbox.listForUser(userId).catch(() => [])).some((r) => r.id === id)) { sent.push(userId); continue; }
      sent.push(...await notify([userId], {
        id,
        type: 'system',
        title: `The candidate is waiting: ${snippet(ev.roundName, 60)} for ${snippet(ev.openingTitle, 80)}`,
        body: ev.leadId === undefined || userId === ev.leadId
          ? 'They are in the waiting room. Open the room to let them in.'
          : 'They are in the waiting room. The lead lets them in; if the lead is not in the call, open the room and join it to let them in.',
        payload: { tenant: 'interviews', kind: 'interview-waiting', audience: 'interviewer' },
        action: { label: 'Open the room', href: `/interviews/rounds/${encodeURIComponent(ev.interviewId)}/room` },
      }));
    }
    return sent;
  } catch (err) {
    console.warn(`[social-notify] interview-waiting producer failed: ${(err as Error).message}`);
    return [];
  }
}

/** Whether the notification service in use can take a bell back out of the inboxes (the library's resolve). */
export function notificationResolveSupported(): boolean {
  return typeof sink?.resolveMany === 'function';
}

/**
 * The waiting spell is over → every waiting bell of the round leaves each seat's inbox: the ones the inbox lists, and the
 * current spell's own id (`knockedAt`) when the inbox cannot be read. A service without resolve leaves them. Never throws.
 */
export async function resolveInterviewWaiting(interviewId: string, userIds: readonly string[], knockedAt: string | null): Promise<number> {
  try {
    const active = sink;
    if (!active?.resolveMany) return 0;
    const inbox = notificationInbox();
    let asked = 0;
    for (const userId of new Set(userIds)) {
      const prefix = `${WAITING_PREFIX}${roundKey(interviewId)}:${userId}:`;
      const keys = new Set<string>(knockedAt ? [waitingKey(interviewId, userId, knockedAt)] : []);
      if (inbox) for (const r of await inbox.listForUser(userId).catch(() => [])) if (r.id.startsWith(prefix)) keys.add(r.id);
      if (!keys.size) continue;
      try { await active.resolveMany(userId, [...keys]); asked += keys.size; } catch (err) {
        console.warn(`[social-notify] interview-waiting resolve for ${userId} failed: ${(err as Error).message}`);
      }
    }
    return asked;
  } catch (err) {
    console.warn(`[social-notify] interview-waiting resolve failed: ${(err as Error).message}`);
    return 0;
  }
}

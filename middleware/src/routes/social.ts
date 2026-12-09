// /api/social — the social tenant's API.
//
// Mounted in index.ts as `app.use('/api/social', requireTenant('social'), …)`:
// the tenant has no machine callback of its own, so the data boundary sits at
// the mount (a session parked in orgiq or assessment is refused with 403
// before any handler runs; the cross-tenant admin passes). Reads are gated on
// `ViewSocial`, which every social role holds.
//
// Phase S0 served `GET /summary`; phase S1 (design §4.3–§4.5) adds channels
// and DMs — the directory (providers/social-channels.ts), membership and the
// conversations index (lib/social-chat.ts, the library's DynamoChatStore or
// the fixture-backed memory store) — and the tenant roster the New DM picker
// reads. Rooms/teams/recordings arrive in S2, bindings in E (socialEmbedRouter).
//
//   GET  /channels                 public channels + private ones you are in
//   POST /channels                 create (ManageChannels; Social admins only when the setting says so); you become its owner
//   GET  /settings                 the workspace's settings (ViewSocial); PATCH /settings changes them (ManageSocialConfig)
//   GET  /channels/:slug           the channel, its members, recent messages
//   POST /channels/:slug/join      join a public channel
//   POST /channels/:slug/leave     leave
//   GET  /dms                      your DMs, newest first
//   POST /dms {userId}             open a DM → its lobby `social:dm:<sorted ids>`
//                                  (socialEmbedRouter, below: grant-gated, lane E)
//   POST /dms/read {channel}       you have read the DM up to now (its unread count → 0)
//   GET  /dms/preferences          your own mute and hide per DM (S-10)
//   PATCH /dms/preferences {channel, muted?, hidden?}  mute / hide one of your DMs; hidden until a new message
//   GET  /people                   everyone holding a social grant
//   GET  /resolve?kind=team|channel|person&name=  the channel to post to, by name (voice navigator)
//
// Phase S2 (design §4.4–§4.5): rooms, teams, recordings and the call log live
// in platform-api; these are thin tenant-scoped proxies to it with the
// caller's own realtime token, or the registered fixtures under dev:mock
// (providers/social-platform.ts). The writes are here, not in the browser,
// because the Cedar gate is the BFF's — platform-api lets anyone create.
//
//   GET    /rooms                           rooms in partition social (team channels left out)
//   POST   /rooms                           create (ManageChannels) — public or private
//   GET    /teams                           your teams, each with its channels
//   POST   /teams                           create (ManageTeams) — with its General channel
//   GET    /teams/:teamId                   one team: channels + members
//   PATCH  /teams/:teamId/me {favorite}     your own preference (ViewSocial; a member)
//   POST   /teams/:teamId/members {userId}  add someone (ManageTeams; the team's owner)
//   DELETE /teams/:teamId/members/:userId   leave (ViewSocial), or remove someone (ManageTeams; the owner)
//   GET    /recordings                      recordings you were in, social: lobbies only
//   GET    /recordings/:recordingId/playback  what there is to play
//   GET    /recordings/:recordingId/transcript  speech segments (ViewSocial; same authority as playback)
//   DELETE /recordings/:recordingId         delete (ManageRecordings; whoever started it)
//   GET    /recordings/:recordingId/shares  its live guest links (ManageRecordings, or either person on a direct call), S-12, B-13
//   POST   /recordings/:recordingId/shares {days, sharedWith}  mint a guest link (ManageRecordings; on the call; not masquerading);
//                                    a direct call's needs `sharedWith` and is announced in the direct message
//   DELETE /recordings/:recordingId/shares/:shareId  revoke one (ManageRecordings, or either person on a direct call)
//   GET    /calls                           your call log, social: lobbies only
//
// Messages are never written here: they go over the gateway (`/ws`, `useChat`),
// which admits a `social:ch:<slug>` subscribe/publish to its members only.

import { Router, type Request, type RequestHandler } from 'express';
import { createHash } from 'node:crypto';
import { AppError, asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { currentSocialMembershipProof, socialActionRole, type SocialMembershipProof } from '../lib/live-principal.js';
import { currentSocialActionSession, socialGate } from '../lib/social-authority.js';
import { requiredName, NAME_MAX } from '../lib/social-names.js';
import { channelForSlug, dmChannelFor, dmMembers, isValidSlug, slugForChannel, slugify, socialChat, SOCIAL_DM_PREFIX } from '../lib/social-chat.js';
import { recordUserId } from '../lib/record-owner.js';
import { dmPreferenceStore, dmPreferencesFor, dmVisible, type DmPreferencePatch } from '../lib/social-dm-preferences.js';
import { notifySocialTeamRemoval, resolveConversationItems } from '../lib/social-notify.js';
import { clock } from '../mock/core/index.js';
import { unreadFor } from '../mock/social-channels.js';
import { listModeration, recordModeration, type SocialModerationRow } from '../providers/social-moderation.js';
import {
  createShare, DEFAULT_SHARE_DAYS, MAX_LIVE_SHARES, revokeShare, SHARE_DAYS, shareLive, sharesForRecording, type SocialRecordingShareRow,
} from '../providers/social-recording-shares.js';
import { recordingFor, recordingTitle } from '../lib/recording-share-view.js';
import { CHANNEL_CREATION_VALUES, readSocialSettings, writeChannelCreation, type ChannelCreation } from '../providers/social-settings.js';
import { MODERATION_REASON_MAX, moderatesChannel, moderatorOf, removeAsModerator } from '../lib/social-moderation.js';
import { createChannel, DuplicateChannelError, getChannel, listChannels, setChannelArchived, updateChannel, type SocialChannelPrivacy, type SocialChannelRow } from '../providers/social-channels.js';
import { postThreadMessage, transferChannelOwnership } from '../lib/social-chat.js';
import { liveMessageId } from '../lib/work-thread.js';
import { invalidateChannel } from '../lib/gateway/authority-invalidation.js';
import { listUsers } from '../providers/identity.js';
import { userAvatars } from '../providers/user-avatars.js';
import { resolveByName, type ResolveRow } from '../lib/social-resolve.js';
import { teamChannelConversation } from '../lib/work-graph/social-sources.js';
import { withCallAvatars } from '../lib/call-log-avatars.js';
import { deleteBinding, getBinding, putBinding, type BindingContext, type SocialBindingRow } from '../providers/social-bindings.js';
import { ROLES_BY_TENANT } from '../lib/session.js';
import { tenantMembers, type TenantSummary } from '../lib/tenant-summary.js';
import { SOCIAL_CONVERSATION_ID } from '../lib/tenant-channels.js';
import { sharedWorkInConversation } from '../lib/work-graph/shared-work.js';
import { socialSurfaceCounts, socialSurfaces } from '../mock/social.js';
import { socialWorkGraphRouter } from './social-work-graph.js';
import { emitSocialWorkGraphEvent } from '../lib/work-graph/social-events.js';
import {
  addTeamMember, createRoom, createTeam, deleteRecording, getTeam, listCalls, listRecordings, listRoomsPage, listTeams,
  recordingPlayback, recordingTranscript, removeTeamMember, type TeamRemoval, knownTeamName, setTeamFavorite, socialPlatformBackend, roomSettings, getRoom, updateRoom, roomActivity,
} from '../providers/social-platform.js';
import type { Session } from '../lib/session.js';
import type { SocialRecordingRow } from '../mock/social-platform.js';

export const socialRouter = Router();

// The tenant's activity/work graph: its own gates, decided per request.
socialRouter.use('/work-graph', socialWorkGraphRouter);

/**
 * The cross-tenant half of /api/social (design E5, §4.6 — lane E), mounted in
 * index.ts BEFORE the `requireTenant('social')` mount, so a session standing
 * in orgiq (or assessment) reaches it. Its gate is the caller's GRANTS, never
 * the session's current tenant — the same key the gateway's partition rule
 * reads from the realtime token's `tenants`:
 *
 *   GET    /bindings?context=<kind>:<id>  which social channel is this context's
 *                                         discussion (a grant in social AND in
 *                                         the context's tenant)
 *   PUT    /bindings?context=… {channel}   bind (ManageChannels in social AND a
 *                                         grant in the context's tenant)
 *   DELETE /bindings?context=…            unbind (the same)
 *   POST   /dms {userId}                  open a DM → its lobby
 *                                         `social:dm:<sorted ids>` (PostMessage
 *                                         in social) — Search's people → Message
 *   POST   /dms/read {channel}            mark your DM read (ViewSocial)
 *   GET    /dms/preferences               your own mute and hide per DM (ViewSocial)
 *   PATCH  /dms/preferences {channel, …}  mute or hide one of your DMs (ViewSocial)
 *
 * Only these; everything else under /api/social stays behind the tenant gate.
 */
export const socialEmbedRouter = Router();

/**
 * The Social application plane for a session standing in another tenant
 * is routes/social-plane.ts:
 * it mounts the SAME handlers registered below (`socialHandler`) behind the
 * SAME gate — `socialGate` (lib/social-authority.ts): the actor's CURRENT
 * directory grants, epoch and masquerade actor, the action asked against every
 * granted Social role. The only difference between the two mounts is the
 * tenant boundary in front of this one (`requireTenant('social')` in
 * index.ts). The handlers read only the session's `sub` (platform-api
 * receives the caller's own realtime token), so the source tenant stays pinned.
 */
const SOCIAL_HANDLERS = new Map<string, RequestHandler>();
function socialHandler(key: string, handler: RequestHandler): RequestHandler {
  SOCIAL_HANDLERS.set(key, handler);
  return handler;
}
/** One of the tenant router's handlers, by `<method> <path>`, for the plane to mount as-is. */
export function sharedSocialHandler(key: string): RequestHandler {
  const handler = SOCIAL_HANDLERS.get(key);
  if (!handler) throw new Error(`no Social handler ${key}`);
  return handler;
}
/** Leaving a team yourself is ViewSocial; removing someone else is ManageTeams. */
export const teamMemberAction = (req: Request): string => (req.session?.sub === req.params['userId'] ? 'ViewSocial' : 'ManageTeams');

socialRouter.get('/summary', socialGate('ViewSocial'), asyncHandler(async (_req, res) => {
  const body: TenantSummary = {
    tenant: 'social',
    members: await tenantMembers('social', ROLES_BY_TENANT.social),
    surfaces: socialSurfaceCounts(socialSurfaces.rows()),
  };
  res.json(body);
}));

// ── Channels and DMs (phase S1) ─────────────────────────────────────────────

export interface SocialChannelView {
  slug: string;
  channel: string;
  name: string;
  description: string | null;
  privacy: SocialChannelPrivacy;
  createdBy: string;
  createdAt: string;
  memberCount: number;
  joined: boolean;
  role: 'owner' | 'member' | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  /** What the channel is called now, as `#<handle>` (ledger S-2): the slug until it is renamed; the slug never changes. */
  handle: string;
  archivedAt: string | null;
  archivedBy: string | null;
  archiveReason: string | null;
  /** The caller may rename, re-describe, archive and restore it: its owner, or a tenant admin. */
  mayManage: boolean;
  /** The caller may remove other people's messages here (a Social admin or the owner; not while archived; ledger S-2). */
  mayRemoveMessages: boolean;
  /** Messages from others since your read cursor (CM-6), counted as a DM's are; only on a live channel you are in. */
  unreadCount?: number;
}

const DESCRIPTION_MAX = 280;
const RECENT_LIMIT = 30;
/** How many recent DM messages the unread count looks at. */
const UNREAD_WINDOW = 50;

/** The user whose Social records these are: a clone reads its persona's channels and DMs (lib/record-owner.ts). */
const me = (req: Request): string => recordUserId(req.session?.sub ?? '');

/** Everyone holding a social grant, by id. */
export async function socialRoster(options: { authoritative?: boolean } = {}): Promise<Map<string, { userId: string; displayName: string; roles: string[] }>> {
  const out = new Map<string, { userId: string; displayName: string; roles: string[] }>();
  for (const u of await listUsers(options)) {
    const roles = u.grants['social'] ?? [];
    if (roles.length) out.set(u.id, { userId: u.id, displayName: u.displayName, roles: [...roles] });
  }
  return out;
}

async function displayNames(): Promise<Map<string, string>> {
  return new Map((await listUsers()).map((u) => [u.id, u.displayName]));
}

function preview(text: string | undefined | null): string | null {
  if (!text) return null;
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 140 ? flat.slice(0, 140) : flat;
}

async function channelView(row: SocialChannelRow, userId: string, admin = false): Promise<SocialChannelView> {
  const chat = socialChat();
  const channel = channelForSlug(row.slug);
  await chat.membershipStore.hydrate(channel);
  const members = chat.membershipStore.activeMembers(channel);
  const mine = members.find((m) => m.userId === userId) ?? null;
  const last = await chat.lastMessage(channel);
  // Counted the way a DM's is (socialDirectMessages): the recent window against your cursor.
  let unreadCount: number | undefined;
  if (mine && !row.archivedAt) {
    const [recent, cursors] = await Promise.all([chat.recentMessages(channel, UNREAD_WINDOW), chat.readReceiptStore.listReceipts(channel)]);
    unreadCount = unreadFor(recent, channel, userId, cursors.find((c) => c.userId === userId)?.readAt ?? null);
  }
  return {
    slug: row.slug,
    channel,
    name: row.name,
    description: row.description,
    privacy: row.privacy,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    memberCount: members.length,
    joined: !!mine,
    role: mine ? mine.role : null,
    lastMessageAt: last?.timestamp ?? null,
    lastMessagePreview: last ? (last.deletedAt ? 'Message deleted' : preview(last.message)) : null,
    handle: slugify(row.name) || row.slug,
    archivedAt: row.archivedAt ?? null,
    archivedBy: row.archivedBy ?? null,
    archiveReason: row.archiveReason ?? null,
    mayManage: admin || mine?.role === 'owner',
    // The moderation rule's channel half (lib/social-moderation.ts); your own message is the panel's to leave out.
    mayRemoveMessages: moderatorOf(admin, mine) && !row.archivedAt,
    ...(unreadCount !== undefined ? { unreadCount } : {}),
  };
}

/** A tenant admin of Social (ManageSocialConfig: community-admin; the cross-tenant admin). */
async function isSocialAdmin(req: Request): Promise<boolean> {
  return !!req.session && (await socialActionRole(req.session, 'ManageSocialConfig')) !== null;
}

/** The channel, or 404 — a private channel does not exist for a non-member. */
async function visibleChannel(slug: string, userId: string): Promise<SocialChannelRow> {
  const row = isValidSlug(slug) ? await getChannel(slug) : null;
  if (!row) throw new NotFoundError(`no channel #${slug}`);
  await socialChat().membershipStore.hydrate(channelForSlug(slug));
  if (row.privacy === 'private' && !socialChat().membershipStore.isActiveMember(channelForSlug(slug), userId)) {
    throw new NotFoundError(`no channel #${slug}`);
  }
  return row;
}

socialRouter.get('/channels', socialGate('ViewSocial'), socialHandler('get /channels', asyncHandler(async (req, res) => {
  const userId = me(req);
  const chat = socialChat();
  await chat.ready;
  const directory = await listChannels();
  await Promise.all(directory.map(row => chat.membershipStore.hydrate(channelForSlug(row.slug))));
  const rows = directory.filter((r) => r.privacy === 'public' || chat.membershipStore.isActiveMember(channelForSlug(r.slug), userId));
  const admin = await isSocialAdmin(req);
  const channels = await Promise.all(rows.map((r) => channelView(r, userId, admin)));
  channels.sort((a, b) => Number(b.joined) - Number(a.joined) || a.name.localeCompare(b.name));
  res.json({ channels });
})));

// Opening a channel you are in moves your read cursor to now and clears its bell
// items (CM-6), as POST /dms/read does for a direct message.
socialRouter.post('/channels/:slug/read', socialGate('ViewSocial'), socialHandler('post /channels/:slug/read', asyncHandler(async (req, res) => {
  const userId = me(req);
  await socialChat().ready;
  const row = await visibleChannel(String(req.params['slug']), userId);
  const channel = channelForSlug(row.slug);
  if (!socialChat().membershipStore.isActiveMember(channel, userId)) throw new NotFoundError(`you are not in #${row.slug}`);
  const now = clock.nowIso();
  await socialChat().readReceiptStore.advance({ channel, userId, readAt: now, updatedAt: now });
  void resolveConversationItems(userId, channel, now);
  res.json({ channel, readAt: now });
})));

socialRouter.post('/channels', socialGate('ManageChannels'), socialHandler('post /channels', asyncHandler(async (req, res) => {
  const userId = me(req);
  // The workspace's setting (S-2, CM-9): a curated workspace keeps channel creation to Social admins.
  if ((await readSocialSettings()).channelCreation === 'admins' && await socialActionRole(req.session!, 'ManageSocialConfig') === null) {
    throw new AppError(403, 'In this workspace only a community admin creates channels. Ask one to create it.');
  }
  const body = (req.body ?? {}) as { name?: unknown; description?: unknown; privacy?: unknown };
  const name = typeof body.name === 'string' ? body.name.trim().replace(/^#/, '') : '';
  if (!name || name.length > NAME_MAX) throw new ValidationError(`a channel needs a name of 1–${NAME_MAX} characters`);
  const slug = slugify(name);
  if (!isValidSlug(slug)) throw new ValidationError('a channel name needs at least one letter or digit');
  const description = typeof body.description === 'string' && body.description.trim() ? body.description.trim().slice(0, DESCRIPTION_MAX) : null;
  const privacy: SocialChannelPrivacy = body.privacy === 'private' ? 'private' : 'public';
  let row: SocialChannelRow;
  try {
    row = await createChannel({ slug, name, description, privacy, createdBy: userId });
  } catch (err) {
    if (err instanceof DuplicateChannelError) { res.status(409).json({ error: err.message, slug }); return; }
    throw err;
  }
  const chat = socialChat();
  const channel = channelForSlug(slug);
  // The owner row closes the channel: from here on the gateway (and the
  // library's own membership gate) admit members only.
  await chat.membershipStore.putMember({ channel, userId, role: 'owner', addedBy: userId, addedAt: clock.nowIso(), historyFrom: null, removedAt: null });
  await chat.conversations.recordJoin(channel, userId).catch(() => undefined);
  res.status(201).json({ channel: await channelView(row, userId) });
})));

socialRouter.get('/channels/:slug', socialGate('ViewSocial'), asyncHandler(async (req, res) => {
  const userId = me(req);
  const chat = socialChat();
  await chat.ready;
  const row = await visibleChannel(String(req.params['slug']), userId);
  const channel = channelForSlug(row.slug);
  const names = await displayNames();
  const members = await channelMembers(row.slug);
  const recent = (await chat.chatStore.listMessages(channel, RECENT_LIMIT))
    .filter((m) => !m.deletedAt)
    .map((m) => ({
      id: m.id,
      userId: m.userId ?? null,
      displayName: typeof m.metadata?.['displayName'] === 'string' ? m.metadata['displayName'] : names.get(m.userId ?? '') ?? m.userId ?? 'Unknown',
      message: m.message,
      timestamp: m.timestamp,
    }));
  res.json({ channel: await channelView(row, userId, await isSocialAdmin(req)), members, recent });
}));

socialRouter.post('/channels/:slug/join', socialGate('PostMessage'), socialHandler('post /channels/:slug/join', asyncHandler(async (req, res) => {
  const userId = me(req);
  const chat = socialChat();
  await chat.ready;
  const slug = String(req.params['slug']);
  const row = isValidSlug(slug) ? await getChannel(slug) : null;
  if (!row) throw new NotFoundError(`no channel #${slug}`);
  const channel = channelForSlug(slug);
  const existing = await chat.membershipStore.getMember(channel, userId);
  if (!existing?.removedAt && existing) { res.json({ channel: await channelView(row, userId) }); return; }
  // A private channel does not exist for a non-member (the same 404 the read gives).
  if (row.privacy === 'private') throw new NotFoundError(`no channel #${slug}`);
  if (row.archivedAt) throw new AppError(409, `#${slug} is archived; nobody joins it until it is restored`);
  await chat.membershipStore.putMember({
    channel, userId, role: existing?.role ?? 'member', addedBy: userId,
    addedAt: existing?.addedAt ?? clock.nowIso(), historyFrom: existing?.historyFrom ?? null, removedAt: null,
  });
  await chat.conversations.recordJoin(channel, userId).catch(() => undefined);
  res.json({ channel: await channelView(row, userId) });
})));

socialRouter.post('/channels/:slug/leave', socialGate('ViewSocial'), socialHandler('post /channels/:slug/leave', asyncHandler(async (req, res) => {
  const userId = me(req);
  const chat = socialChat();
  await chat.ready;
  const row = await visibleChannel(String(req.params['slug']), userId);
  const channel = channelForSlug(row.slug);
  const existing = await chat.membershipStore.getMember(channel, userId);
  if (existing && !existing.removedAt) {
    refuseLastOwner(row.slug, userId, true);
    await chat.membershipStore.putMember({ ...existing, removedAt: clock.nowIso() });
  }
  // The last one out archives it (ledger S-2, CM-36).
  await archiveIfEmpty(row, userId);
  res.json({ channel: await channelView(row, userId) });
})));

// ── Managing a channel (ledger S-2, audit CM-7) ─────────────────────────────
//   PATCH /channels/:slug {name?, description?}   rename / re-describe (its owner, or a tenant admin)
//   POST  /channels/:slug/archive {reason}         close it, read-only, with a reason (the same)
//   POST  /channels/:slug/restore                  reopen it (the same)
// A channel is never deleted: records are closed with a reason. Each change is
// said in the channel itself (a notice from the server), which is also how a
// reader with the channel open hears of it without a reload.

/** The channel, when the caller may manage it: 404 as for a read, 403 when they may read but not manage. */
async function managedChannel(req: Request): Promise<{ row: SocialChannelRow; userId: string; admin: boolean }> {
  const userId = me(req);
  await socialChat().ready;
  const row = await visibleChannel(String(req.params['slug']), userId);
  const admin = await isSocialAdmin(req);
  const mine = await socialChat().membershipStore.getMember(channelForSlug(row.slug), userId);
  if (!admin && !(mine && !mine.removedAt && mine.role === 'owner')) {
    throw new AppError(403, `Only #${row.slug}'s owner or a Social admin can change it`);
  }
  return { row, userId, admin };
}

/** A line from the server in the channel: who changed what. Never fails the change it reports. */
async function channelNotice(slug: string, userId: string, text: string, notice: Record<string, unknown>): Promise<void> {
  const at = clock.nowIso();
  const names = await displayNames();
  await postThreadMessage({
    id: liveMessageId(at), clientId: 'rest', channel: channelForSlug(slug), userId, message: text, timestamp: at,
    metadata: { displayName: names.get(userId) ?? userId, channelNotice: notice },
  }).catch((error: unknown) => { console.warn('[social] channel notice failed', error); });
}

socialRouter.patch('/channels/:slug', socialGate('ViewSocial'), socialHandler('patch /channels/:slug', asyncHandler(async (req, res) => {
  const { row, userId, admin } = await managedChannel(req);
  const body = (req.body ?? {}) as { name?: unknown; description?: unknown };
  const patch: { name?: string; description?: string | null } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim().replace(/^#/, '') : '';
    if (!name || name.length > NAME_MAX) throw new ValidationError(`a channel needs a name of 1–${NAME_MAX} characters`);
    const handle = slugify(name);
    if (!isValidSlug(handle)) throw new ValidationError('a channel name needs at least one letter or digit');
    const taken = (await listChannels()).find((c) => c.slug !== row.slug && (c.slug === handle || slugify(c.name) === handle));
    if (taken) { res.status(409).json({ error: `a channel named #${handle} already exists`, slug: taken.slug }); return; }
    patch.name = name;
  }
  if (body.description !== undefined) {
    if (body.description !== null && typeof body.description !== 'string') throw new ValidationError('description must be text');
    const text = typeof body.description === 'string' ? body.description.trim() : '';
    if (text.length > DESCRIPTION_MAX) throw new ValidationError(`a description is at most ${DESCRIPTION_MAX} characters`);
    patch.description = text || null;
  }
  if (patch.name === undefined && patch.description === undefined) throw new ValidationError('nothing to change: send a name or a description');
  if (row.archivedAt) throw new AppError(409, `#${row.slug} is archived; restore it first`);
  const updated = await updateChannel(row.slug, patch);
  if (!updated) throw new NotFoundError(`no channel #${row.slug}`);
  if (patch.name !== undefined && patch.name !== row.name) {
    await channelNotice(row.slug, userId, `renamed the channel to #${slugify(patch.name)}`, { kind: 'renamed', from: row.name, to: patch.name });
  } else if (patch.description !== undefined && patch.description !== row.description) {
    await channelNotice(row.slug, userId, patch.description ? `changed the description to "${patch.description}"` : 'cleared the description', { kind: 'described' });
  }
  res.json({ channel: await channelView(updated, userId, admin) });
})));

socialRouter.post('/channels/:slug/archive', socialGate('ViewSocial'), socialHandler('post /channels/:slug/archive', asyncHandler(async (req, res) => {
  const { row, userId, admin } = await managedChannel(req);
  const reason = typeof (req.body as { reason?: unknown } | undefined)?.reason === 'string' ? String((req.body as { reason: string }).reason).trim() : '';
  if (reason.length < 3 || reason.length > DESCRIPTION_MAX) throw new ValidationError(`say why it is being archived (3–${DESCRIPTION_MAX} characters)`);
  if (row.archivedAt) { res.json({ channel: await channelView(row, userId, admin) }); return; }
  // The notice goes first, while the channel still takes writes; then the channel closes.
  await channelNotice(row.slug, userId, `archived the channel: ${reason}`, { kind: 'archived', reason });
  const updated = await setChannelArchived(row.slug, { by: userId, reason });
  if (!updated) throw new NotFoundError(`no channel #${row.slug}`);
  // Nobody publishes on it now: drop every cached positive verdict for its frames.
  invalidateChannel(channelForSlug(row.slug), 'social-channel-archived');
  res.json({ channel: await channelView(updated, userId, admin) });
})));

socialRouter.post('/channels/:slug/restore', socialGate('ViewSocial'), socialHandler('post /channels/:slug/restore', asyncHandler(async (req, res) => {
  const { row, userId, admin } = await managedChannel(req);
  if (!row.archivedAt) { res.json({ channel: await channelView(row, userId, admin) }); return; }
  const updated = await setChannelArchived(row.slug, null);
  if (!updated) throw new NotFoundError(`no channel #${row.slug}`);
  invalidateChannel(channelForSlug(row.slug), 'social-channel-restored');
  await channelNotice(row.slug, userId, 'restored the channel', { kind: 'restored' });
  res.json({ channel: await channelView(updated, userId, admin) });
})));

// ── A channel's members (ledger S-2, audit CM-24, CM-36) ────────────────────
//   POST   /channels/:slug/members {userIds}   add people (its owner, or a Social admin)
//   DELETE /channels/:slug/members/:userId     remove one (the same)
//   POST   /channels/:slug/owner {userId}      hand ownership to a member (the same)
// The membership store's writes reach the gateway's invalidation seam, so a
// removed member's cached verdicts go at once. The library's own addMembers and
// removeMember frames are refused on these channels (lib/social-channel-membership.ts):
// they skip the archive of an emptied channel and the routes' admin rule. An owner's
// hand-over is the library's transferOwnership (lib/social-chat.ts transferChannelOwnership).

/** The channel's current members, owners first, by name. */
async function channelMembers(slug: string) {
  const names = await displayNames();
  return socialChat().membershipStore.activeMembers(channelForSlug(slug))
    .map((m) => ({ userId: m.userId, displayName: names.get(m.userId) ?? m.userId, role: m.role, addedAt: m.addedAt }))
    .sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner') || a.displayName.localeCompare(b.displayName));
}

/** Refuses to let `userId` go when they are the channel's only owner and anyone else remains. */
function refuseLastOwner(slug: string, userId: string, leaving: boolean): void {
  const members = socialChat().membershipStore.activeMembers(channelForSlug(slug));
  const owners = members.filter((m) => m.role === 'owner');
  if (owners.length === 1 && owners[0]!.userId === userId && members.length > 1) {
    throw new AppError(409, leaving
      ? `You are #${slug}'s only owner: hand ownership to another member before you leave`
      : `That is #${slug}'s only owner: they hand ownership to another member first`);
  }
}

/** A channel whose last member has gone is archived rather than left listed with nobody in it (CM-36). */
async function archiveIfEmpty(row: SocialChannelRow, userId: string): Promise<void> {
  if (row.archivedAt || socialChat().membershipStore.activeMembers(channelForSlug(row.slug)).length > 0) return;
  await setChannelArchived(row.slug, { by: userId, reason: 'last member left' });
  invalidateChannel(channelForSlug(row.slug), 'social-channel-archived');
}

socialRouter.post('/channels/:slug/members', socialGate('ViewSocial'), socialHandler('post /channels/:slug/members', asyncHandler(async (req, res) => {
  const { row, userId } = await managedChannel(req);
  const raw = (req.body as { userIds?: unknown } | undefined)?.userIds;
  const ids = Array.isArray(raw) ? [...new Set(raw.filter((u): u is string => typeof u === 'string' && u.length > 0))] : [];
  if (ids.length === 0 || ids.length > 50) throw new ValidationError('name between 1 and 50 people to add (userIds)');
  if (row.archivedAt) throw new AppError(409, `#${row.slug} is archived; restore it first`);
  const names = await displayNames();
  const unknown = ids.filter((id) => !names.has(id));
  if (unknown.length) throw new ValidationError(`no such person: ${unknown.join(', ')}`);
  const chat = socialChat();
  const channel = channelForSlug(row.slug);
  const added: string[] = [];
  for (const id of ids) {
    const existing = await chat.membershipStore.getMember(channel, id);
    if (existing && !existing.removedAt) continue;
    await chat.membershipStore.putMember({ channel, userId: id, role: 'member', addedBy: userId, addedAt: clock.nowIso(), historyFrom: null, removedAt: null });
    await chat.conversations.recordJoin(channel, id).catch(() => undefined);
    added.push(id);
  }
  if (added.length) {
    await channelNotice(row.slug, userId, `added ${added.map((id) => names.get(id) ?? id).join(', ')}`, { kind: 'members-added', userIds: added });
  }
  res.json({ members: await channelMembers(row.slug) });
})));

socialRouter.delete('/channels/:slug/members/:userId', socialGate('ViewSocial'), socialHandler('delete /channels/:slug/members/:userId', asyncHandler(async (req, res) => {
  const { row, userId } = await managedChannel(req);
  const target = String(req.params['userId']);
  const chat = socialChat();
  const channel = channelForSlug(row.slug);
  const existing = await chat.membershipStore.getMember(channel, target);
  if (!existing || existing.removedAt) throw new NotFoundError(`that person is not in #${row.slug}`);
  refuseLastOwner(row.slug, target, target === userId);
  const names = await displayNames();
  // The notice goes first, while the person is still a member (their client hears it before the channel closes to them).
  await channelNotice(row.slug, userId, target === userId ? 'left the channel' : `removed ${names.get(target) ?? target}`, { kind: 'member-removed', userId: target });
  await chat.membershipStore.putMember({ ...existing, removedAt: clock.nowIso() });
  await archiveIfEmpty(row, userId);
  res.json({ members: await channelMembers(row.slug) });
})));

socialRouter.post('/channels/:slug/owner', socialGate('ViewSocial'), socialHandler('post /channels/:slug/owner', asyncHandler(async (req, res) => {
  const { row, userId } = await managedChannel(req);
  const to = (req.body as { userId?: unknown } | undefined)?.userId;
  const chat = socialChat();
  const channel = channelForSlug(row.slug);
  const target = typeof to === 'string' ? await chat.membershipStore.getMember(channel, to) : null;
  if (!target || target.removedAt) throw new ValidationError(`ownership goes to a current member of #${row.slug}`);
  if (target.role === 'owner') throw new ValidationError('they already own it');
  if (row.archivedAt) throw new AppError(409, `#${row.slug} is archived; restore it first`);
  const names = await displayNames();
  const mine = await chat.membershipStore.getMember(channel, userId);
  const toName = names.get(target.userId) ?? target.userId;
  if (mine && !mine.removedAt && mine.role === 'owner') {
    // An owner hands it over and stays as a member. With the gateway on, the library's
    // transferOwnership writes the rows, its own membership line and the roster; the
    // portal adds no second notice. Without it the rows are written here and the line is ours.
    const via = await transferChannelOwnership(channel, userId, target.userId, { actorName: names.get(userId) ?? userId, name: toName });
    if (via === 'rows') await channelNotice(row.slug, userId, `handed ownership of the channel to ${toName}`, { kind: 'owner-handed', from: userId, to: target.userId });
  } else {
    // A Social admin who does not own the channel only adds an owner; the library's
    // transferOwnership needs an owner to act, so this stays the portal's write and line.
    await chat.membershipStore.putMember({ ...target, role: 'owner' });
    await channelNotice(row.slug, userId, `made ${toName} an owner of the channel`, { kind: 'owner-added', by: userId, to: target.userId });
  }
  res.json({ members: await channelMembers(row.slug) });
})));

// ── A moderator removes someone else's message (ledger S-2, audit CM-8, CM-25) ──
//   POST /channels/:slug/messages/:messageId/remove {reason}  a Social admin or the channel's owner
//   GET  /channels/:slug/removals                              the reasons you may read in this channel
//   GET  /moderation                                           the tenant's moderation log (Social admins)
// The rule and the removal are lib/social-moderation.ts (the gateway's removeMessage frame asks the same).
// The message shows who removed it and when to everyone; the reason only to its author and the channel's moderators.

socialRouter.post('/channels/:slug/messages/:messageId/remove', socialGate('ViewSocial'), socialHandler('post /channels/:slug/messages/:messageId/remove', asyncHandler(async (req, res) => {
  const slug = String(req.params['slug']);
  if (!isValidSlug(slug)) throw new NotFoundError(`no channel #${slug}`);
  const result = await removeAsModerator(req.session!, channelForSlug(slug), String(req.params['messageId']), (req.body as { reason?: unknown } | undefined)?.reason);
  if (!result.ok) { res.status(result.status).json({ error: result.error }); return; }
  const names = await displayNames();
  res.json({ removal: await moderationView(result.entry, names) });
})));

/**
 * One log row as the page shows it: what happened (`kind`), where by its CURRENT name (a channel's
 * name, not its old slug; a team's name), whom it was done to and by whom (S-2).
 */
async function moderationView(row: SocialModerationRow, names: Map<string, string>) {
  const kind = row.kind ?? 'message-removed';
  const slug = slugForChannel(row.channel);
  const where = kind === 'team-member-removed' ? (knownTeamName(row.detail ?? '') ?? 'a team')
    : kind === 'setting-changed' ? 'This workspace'
    : kind === 'recording-shared' || kind === 'recording-share-revoked' ? (row.detail || 'A recording')
    : slug ? `#${slugify((await getChannel(slug))?.name ?? '') || slug}` : row.channel;
  return { id: row.id, kind, channel: row.channel, slug, where, messageId: row.messageId,
    authorId: row.authorId, authorName: names.get(row.authorId) ?? row.authorId,
    subjectName: kind === 'setting-changed' ? (row.detail ?? '')
      : kind === 'recording-shared' ? 'A guest link' : kind === 'recording-share-revoked' ? `A guest link shared by ${names.get(row.authorId) ?? 'someone'}`
      : names.get(row.authorId) ?? row.authorId,
    moderatorId: row.moderatorId, moderatorName: names.get(row.moderatorId) ?? row.moderatorId,
    removedAt: row.removedAt, reason: row.reason };
}

socialRouter.get('/channels/:slug/removals', socialGate('ViewSocial'), socialHandler('get /channels/:slug/removals', asyncHandler(async (req, res) => {
  const userId = me(req);
  const row = await visibleChannel(String(req.params['slug']), userId);
  const channel = channelForSlug(row.slug);
  const moderates = await moderatesChannel(req.session!, channel);
  const rows = (await listModeration({ channel })).filter((r) => moderates.ok || r.authorId === userId);
  const names = await displayNames();
  res.json({ removals: await Promise.all(rows.map((r) => moderationView(r, names))) });
})));

socialRouter.get('/moderation', socialGate('ManageSocialConfig'), socialHandler('get /moderation', asyncHandler(async (_req, res) => {
  const names = await displayNames();
  res.json({ removals: await Promise.all((await listModeration()).map((r) => moderationView(r, names))) });
})));

// ── Settings (S-2, CM-9) ─────────────────────────────────────────────────────
//   GET   /settings                       everyone with Social access reads them (the channel list's New button asks)
//   PATCH /settings {channelCreation}     Social admins; each change is a moderation-log row
socialRouter.get('/settings', socialGate('ViewSocial'), socialHandler('get /settings', asyncHandler(async (_req, res) => {
  const settings = await readSocialSettings();
  const names = await displayNames();
  res.json({ settings: { ...settings, updatedByName: settings.updatedBy ? names.get(settings.updatedBy) ?? settings.updatedBy : null } });
})));

socialRouter.patch('/settings', socialGate('ManageSocialConfig'), socialHandler('patch /settings', asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { channelCreation?: unknown; reason?: unknown };
  const value = body.channelCreation;
  if (typeof value !== 'string' || !(CHANNEL_CREATION_VALUES as readonly string[]).includes(value)) {
    throw new ValidationError(`channelCreation is one of ${CHANNEL_CREATION_VALUES.join(', ')}`);
  }
  const userId = me(req);
  const before = await readSocialSettings();
  const settings = before.channelCreation === value ? before : await writeChannelCreation(value as ChannelCreation, userId);
  if (before.channelCreation !== value) {
    const reason = typeof body.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim().slice(0, MODERATION_REASON_MAX) : '';
    await recordModeration({ channel: 'social:settings', messageId: '', authorId: userId, moderatorId: userId, reason,
      kind: 'setting-changed', detail: `Who creates channels: ${value === 'admins' ? 'community admins only' : 'moderators and admins'}` });
  }
  const names = await displayNames();
  res.json({ settings: { ...settings, updatedByName: settings.updatedBy ? names.get(settings.updatedBy) ?? settings.updatedBy : null } });
})));

export async function socialDirectMessages(userId: string, names: Map<string, string>, limit = Infinity,
  fences?: Set<SocialMembershipProof>, bounds?: { hasMore: boolean }) {
  const chat = socialChat();
  // The person's own mute and hide (S-10, CM-33): a hidden DM is left out until a newer message arrives.
  const prefs = await dmPreferencesFor(userId);
  const indexed = (await chat.conversations.listForUser(userId))
    .filter((r) => r.channel.startsWith(SOCIAL_DM_PREFIX) && (dmMembers(r.channel) ?? []).includes(userId))
    .filter((r) => dmVisible(prefs.get(r.channel), r.lastMessageAt))
    .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '') || a.channel.localeCompare(b.channel));
  if (bounds) bounds.hasMore = indexed.length > limit;
  const rows = indexed.slice(0, limit);
  const results = await Promise.allSettled(rows.map(async (r) => {
    const proof = await currentSocialMembershipProof(r.channel, userId);
    let retained = false;
    try {
      if (!proof.allows()) return null;
      const [recent, cursors] = await Promise.all([chat.recentMessages(r.channel, UNREAD_WINDOW), chat.readReceiptStore.listReceipts(r.channel)]);
      if (!proof.allows()) return null;
      if (fences) { fences.add(proof); retained = true; }
      const readAt = cursors.find((c) => c.userId === userId)?.readAt ?? null;
      return {
        channel: r.channel,
        peers: (dmMembers(r.channel) ?? []).filter((u) => u !== userId).map((u) => ({ userId: u, displayName: names.get(u) ?? 'A former member', ...(names.has(u) ? {} : { former: true }) })), // someone who left the tenant is never shown by id
        lastMessageAt: r.lastMessageAt,
        lastMessagePreview: r.lastMessagePreview,
        lastMessageUserId: r.lastMessageUserId,
        // Counted from the messages and your cursor (capped at the window read); a muted DM counts nothing.
        unreadCount: prefs.get(r.channel)?.muted ? 0 : unreadFor(recent, r.channel, userId, readAt),
        muted: prefs.get(r.channel)?.muted ?? false,
      };
    } finally { if (!retained) proof.dispose(); }
  }));
  const failure = results.find(result => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
  return results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
    .sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? ''));
}
socialRouter.get('/dms', socialGate('ViewSocial'), socialHandler('get /dms', asyncHandler(async (req, res) => {
  const directory = await listUsers();
  const names = new Map(directory.map((u) => [u.id, u.displayName]));
  // Direct messages are listed under the session's own id: a clone reads its copies of its persona's (lib/clone-dms.ts).
  const conversations = await socialDirectMessages(req.session?.sub ?? '', names);
  res.json({ conversations: withPeerAvatars(conversations, await userAvatars(directory)) });
})));

/**
 * Where to post for a spoken name (voice navigator, spec §4 `send_chat_message`): a team → its first channel
 * (the General it is created with), a channel → its directory row, a person → the name of the caller's own DM
 * with them. A read, nothing more (G14): the DM's membership is written only when the user confirms, by
 * POST /dms, so a cancelled or ambiguous "message Ada" leaves no conversation behind. Tenant-scoped by the
 * sources: the caller's teams, the channels they may see, the social roster. Nothing fits → 404 with
 * `match: null`; several fit → 200, `match: null` and the candidates. A channel match says `joined` (G46: the voice refuses a non-member's post before its card).
 */
socialRouter.get('/resolve', socialGate('ViewSocial'), socialHandler('get /resolve', asyncHandler(async (req, res) => {
  const kind = String(req.query['kind'] ?? '');
  const name = typeof req.query['name'] === 'string' ? req.query['name'] : '';
  if (kind !== 'team' && kind !== 'channel' && kind !== 'person') throw new ValidationError('kind is team, channel or person');
  if (!name.trim() || name.length > NAME_MAX) throw new ValidationError(`name is 1–${NAME_MAX} characters`);
  type Target = ResolveRow & { channelId: string; channel: string; joined?: boolean };
  let rows: Target[] = [];
  if (kind === 'team') {
    for (const team of await listTeams(sessionOf(req))) {
      const first = team.channels.find((c) => c.channelPrivacy !== 'private') ?? team.channels[0];
      if (first) rows.push({ id: team.teamId, name: team.name, slug: team.slug, channelId: first.roomId, channel: teamChannelConversation(team.slug, first.slug) });
    }
  } else if (kind === 'channel') {
    const userId = me(req);
    const chat = socialChat();
    await chat.ready;
    const directory = await listChannels();
    await Promise.all(directory.map((row) => chat.membershipStore.hydrate(channelForSlug(row.slug))));
    rows = directory.filter((r) => r.privacy === 'public' || chat.membershipStore.isActiveMember(channelForSlug(r.slug), userId))
      .map((r) => ({ id: r.slug, name: r.name, slug: r.slug, channelId: r.slug, channel: channelForSlug(r.slug), joined: chat.membershipStore.isActiveMember(channelForSlug(r.slug), userId) }));
  } else {
    const self = req.session?.sub ?? '';
    let roster;
    try { roster = await socialRoster({ authoritative: true }); }
    catch { throw new AppError(503, 'The identity store is unavailable'); }
    // Only the caller's own pair: the channel is always [caller, person]. Self and the operator account are not contacts.
    rows = [...roster.values()].filter((p) => p.userId !== self && !(p.roles.length === 1 && p.roles[0] === 'admin'))
      .map((p) => { const channel = dmChannelFor([self, p.userId]); return { id: p.userId, name: p.displayName, channelId: channel, channel }; });
  }
  const { match, candidates } = resolveByName(rows, name);
  const body = { kind, match: match ? { id: match.id, name: match.name, channelId: match.channelId, channel: match.channel, ...(match.joined !== undefined ? { joined: match.joined } : {}) } : null, candidates };
  res.status(candidates.length ? 200 : 404).json(body);
})));

/** DM rows with each peer's avatar (null → initials); the rows are otherwise unchanged. */
function withPeerAvatars<Row extends { peers: Array<{ userId: string; displayName: string }> }>(
  rows: Row[], avatars: Map<string, string | null>,
): Array<Row & { peers: Array<{ userId: string; displayName: string; avatarUrl: string | null }> }> {
  return rows.map((row) => ({ ...row, peers: row.peers.map((peer) => ({ ...peer, avatarUrl: avatars.get(peer.userId) ?? null })) }));
}

/** The body's `channel` as one of the caller's own DMs: a sorted, distinct DM that names them (else 400 / 404). */
function ownDmChannel(req: Request, userId: string): string {
  const channel = typeof (req.body as { channel?: unknown } | undefined)?.channel === 'string' ? String((req.body as { channel: string }).channel) : '';
  const ids = dmMembers(channel);
  if (!ids || new Set(ids).size < 2 || dmChannelFor(ids) !== channel) throw new ValidationError('name a sorted, distinct DM (channel: social:dm:<ids>)');
  // A DM that does not name you does not exist for you.
  if (!ids.includes(userId)) throw new NotFoundError('no such conversation');
  return channel;
}

socialEmbedRouter.post('/dms/read', socialGate('ViewSocial'), asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const userId = session.sub; // a clone's DMs are its own copies (lib/clone-dms.ts)
  const channel = ownDmChannel(req, userId);
  const membership = await currentSocialMembershipProof(channel, userId);
  try {
    if (!membership.allows()) throw new NotFoundError('no such conversation');
    await currentSocialActionSession(session, 'ViewSocial');
    if (!membership.allows()) throw new NotFoundError('no such conversation');
    const now = clock.nowIso();
    await socialChat().readReceiptStore.advance({ channel, userId, readAt: now, updatedAt: now });
    // Reading the conversation clears its bell items (S-1, CM-29), as a socket read does.
    void resolveConversationItems(userId, channel, now);
    res.json({ channel, readAt: now });
  } finally { membership.dispose(); }
}));

/** Your own mute and hide for your DMs (S-10, CM-33): only the DMs you changed; anything else reads as shown and not muted. */
socialEmbedRouter.get('/dms/preferences', socialGate('ViewSocial'), asyncHandler(async (req, res) => {
  const userId = sessionOf(req).sub;
  const preferences = (await dmPreferenceStore().listForUser(userId))
    .filter((p) => (dmMembers(p.channel) ?? []).includes(userId))
    .map((p) => ({ channel: p.channel, muted: p.muted, hidden: !!p.hiddenAt, hiddenAt: p.hiddenAt }));
  res.set('Cache-Control', 'no-store');
  res.json({ preferences });
}));

/**
 * Mute or hide one of your own DMs (S-10, CM-33). `muted`: no bell item and no unread count for you;
 * `hidden`: it leaves your list until a new message arrives (or you open it again). Only ever the
 * caller's own row; the other person sees nothing of it.
 */
socialEmbedRouter.patch('/dms/preferences', socialGate('ViewSocial'), asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const userId = session.sub;
  const channel = ownDmChannel(req, userId);
  const body = (req.body ?? {}) as { muted?: unknown; hidden?: unknown };
  const patch: DmPreferencePatch = {};
  if (body.muted !== undefined) {
    if (typeof body.muted !== 'boolean') throw new ValidationError('muted is true or false');
    patch.muted = body.muted;
  }
  if (body.hidden !== undefined) {
    if (typeof body.hidden !== 'boolean') throw new ValidationError('hidden is true or false');
    patch.hiddenAt = body.hidden ? clock.nowIso() : null;
  }
  if (patch.muted === undefined && body.hidden === undefined) throw new ValidationError('say muted, hidden or both');
  const membership = await currentSocialMembershipProof(channel, userId);
  try {
    if (!membership.allows()) throw new NotFoundError('no such conversation');
    await currentSocialActionSession(session, 'ViewSocial');
    if (!membership.allows()) throw new NotFoundError('no such conversation');
    const now = clock.nowIso();
    const p = await dmPreferenceStore().set(userId, channel, patch, now);
    // Muting clears the DM's bell items, as reading it does: nothing it raised stays asking for attention.
    if (patch.muted) void resolveConversationItems(userId, channel, now);
    res.json({ preference: { channel, muted: p.muted, hidden: !!p.hiddenAt, hiddenAt: p.hiddenAt } });
  } finally { membership.dispose(); }
}));

socialRouter.get('/people', socialGate('ViewSocial'), socialHandler('get /people', asyncHandler(async (req, res) => {
  const directory = await listUsers();
  const avatars = await userAvatars(directory);
  // The cross-tenant platform operator (`admin`, a service account) holds a Social grant so it can administer the
  // tenant, but it is not a member of the community: a contact list is the people one can talk to.
  const people = [...(await socialRoster()).values()].filter((p) => !(p.roles.length === 1 && p.roles[0] === 'admin'))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((person) => ({ ...person, avatarUrl: avatars.get(person.userId) ?? null }));
  res.json({ people, selfId: me(req) });
})));

// ── Rooms, teams, recordings, calls (phase S2) ──────────────────────────────

const sessionOf = (req: Request): Session => req.session as Session;
const source = () => socialPlatformBackend();

function optionalDescription(raw: unknown): { description?: string } {
  return typeof raw === 'string' && raw.trim() ? { description: raw.trim().slice(0, DESCRIPTION_MAX) } : {};
}

socialRouter.get('/rooms', socialGate('ViewSocial'), socialHandler('get /rooms', asyncHandler(async (req, res) => {
  const { rooms, cursor } = await listRoomsPage(sessionOf(req), typeof req.query['cursor'] === 'string' ? req.query['cursor'] : undefined);
  const open = rooms.filter((r) => r.visibility === 'org').length;
  res.json({ source: source(), rooms, ...(cursor ? { cursor } : {}), counts: { total: rooms.length, open, private: rooms.length - open } });
})));

socialRouter.post('/rooms', socialGate('ManageChannels'), socialHandler('post /rooms', asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { name?: unknown; description?: unknown; visibility?: unknown; settings?: unknown };
  const name = requiredName(body.name, 'room');
  const room = await createRoom(sessionOf(req), { name, ...optionalDescription(body.description), visibility: body.visibility === 'private' ? 'private' : 'org', settings: roomSettings(body.settings) });
  res.status(201).json({ room });
})));

socialRouter.get('/rooms/:slug', socialGate('ViewSocial'), socialHandler('get /rooms/:slug', asyncHandler(async (req, res) => {
  res.json({ room: await getRoom(sessionOf(req), String(req.params['slug'])) });
})));

socialRouter.get('/rooms/:slug/activity', socialGate('ViewSocial'), socialHandler('get /rooms/:slug/activity', asyncHandler(async (req, res) => {
  res.json(await roomActivity(sessionOf(req), String(req.params['slug']), typeof req.query['cursor'] === 'string' ? req.query['cursor'] : undefined));
})));

socialRouter.patch('/rooms/:slug', socialGate('ManageChannels'), socialHandler('patch /rooms/:slug', asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { settings?: unknown; plan?: unknown };
  res.json({ room: await updateRoom(sessionOf(req), String(req.params['slug']), { settings: roomSettings(body.settings), ...(body.plan === undefined ? {} : { plan: body.plan }) }) });
})));

socialRouter.get('/teams', socialGate('ViewSocial'), socialHandler('get /teams', asyncHandler(async (req, res) => {
  const teams = await listTeams(sessionOf(req));
  res.json({ source: source(), teams, counts: { total: teams.length, channels: teams.reduce((n, t) => n + t.channels.length, 0) } });
})));

socialRouter.post('/teams', socialGate('ManageTeams'), socialHandler('post /teams', asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { name?: unknown; description?: unknown; visibility?: unknown };
  const session = sessionOf(req);
  const team = await createTeam(session, {
    name: requiredName(body.name, 'team'), ...optionalDescription(body.description),
    visibility: body.visibility === 'private' ? 'private' : 'org', ...(session.name ? { byName: session.name } : {}),
  });
  res.status(201).json({ team });
})));

socialRouter.get('/teams/:teamId', socialGate('ViewSocial'), socialHandler('get /teams/:teamId', asyncHandler(async (req, res) => {
  const detail = await getTeam(sessionOf(req), String(req.params['teamId']));
  const names = await displayNames();
  res.json({ ...detail, members: detail.members.map((m) => ({ ...m, displayName: names.get(m.userId) ?? m.userId })) });
})));

// Personal team actions (your pin, leaving yourself) read the gate's session:
// `socialGate` has already resolved this request's CURRENT directory grants,
// epoch and actor and asked ViewSocial against the granted Social roles — on
// this mount and on the plane alike.
socialRouter.patch('/teams/:teamId/me', socialGate('ViewSocial'), socialHandler('patch /teams/:teamId/me', asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const body: unknown = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).length !== 1 || typeof (body as { favorite?: unknown }).favorite !== 'boolean') {
    throw new ValidationError('send only favorite (boolean)');
  }
  const member = await setTeamFavorite(session, String(req.params['teamId']), (body as { favorite: boolean }).favorite);
  res.json({ member });
})));

socialRouter.post('/teams/:teamId/members', socialGate('ManageTeams'), socialHandler('post /teams/:teamId/members', asyncHandler(async (req, res) => {
  const userId = typeof (req.body as { userId?: unknown } | undefined)?.userId === 'string' ? String((req.body as { userId: string }).userId).trim() : '';
  if (!userId) throw new ValidationError('name the person to add (userId)');
  // Only people who may stand in this tenant: a team is not a way in.
  const peer = (await socialRoster()).get(userId);
  if (!peer) throw new NotFoundError(`${userId} is not in this workspace`);
  const member = await addTeamMember(sessionOf(req), String(req.params['teamId']), userId, peer.displayName);
  res.status(201).json({ member: { ...member, displayName: peer.displayName } });
})));

socialRouter.delete('/teams/:teamId/members/:userId', socialGate(teamMemberAction), socialHandler('delete /teams/:teamId/members/:userId', asyncHandler(async (req, res) => {
  const userId = String(req.params['userId']);
  const session = sessionOf(req);
  const raw = (req.body as { reason?: unknown } | undefined)?.reason;
  const reason = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (reason.length > MODERATION_REASON_MAX) throw new ValidationError(`keep the reason under ${MODERATION_REASON_MAX} characters`);
  const removal = await removeTeamMember(session, String(req.params['teamId']), userId);
  // Someone removed by the team's owner is told, the team's channel says so, and the log keeps it (S-2, CM-31).
  if (userId !== session.sub) await announceTeamRemoval(session.sub, userId, removal, reason || null);
  res.status(204).end();
})));

/** The notice in the team's first channel, the removed person's bell item and the log row. None of them fails the removal. */
async function announceTeamRemoval(managerId: string, removedId: string, removal: TeamRemoval, reason: string | null): Promise<void> {
  const names = await displayNames();
  const at = clock.nowIso();
  const removedName = names.get(removedId) ?? removedId;
  const channel = removal.firstChannelSlug ? teamChatChannel(removal.teamSlug, removal.firstChannelSlug) : null;
  if (channel) {
    await postThreadMessage({
      id: liveMessageId(at), clientId: 'rest', channel, userId: managerId, message: `removed ${removedName} from the team`, timestamp: at,
      metadata: { displayName: names.get(managerId) ?? managerId, channelNotice: { kind: 'team-member-removed', userId: removedId } },
    }).catch((error: unknown) => { console.warn('[social] team notice failed', error); });
  }
  await notifySocialTeamRemoval({ teamId: removal.teamId, teamName: removal.teamName, removedId, managerId, reason, at });
  await recordModeration({ channel: channel ?? `social:team:${removal.teamSlug}`, messageId: '', authorId: removedId, moderatorId: managerId,
    reason: reason ?? '', kind: 'team-member-removed', detail: removal.teamId, removedAt: at })
    .catch((error: unknown) => { console.warn('[social] team removal log failed', error); });
}

/** `social:team:<team>:<channel>`, as the portal names a team channel (socialPlatform.ts teamChannelName). */
function teamChatChannel(teamSlug: string, channelSlug: string): string {
  const bare = channelSlug.startsWith(`${teamSlug}-`) ? channelSlug.slice(teamSlug.length + 1) : channelSlug;
  return `social:team:${teamSlug}:${bare || channelSlug}`;
}

socialRouter.get('/recordings', socialGate('ViewSocial'), socialHandler('get /recordings', asyncHandler(async (req, res) => {
  const recordings = await listRecordings(sessionOf(req));
  res.json({ source: source(), recordings, counts: { total: recordings.length, ready: recordings.filter((r) => r.stage === 'ready').length } });
})));

socialRouter.get('/recordings/:recordingId/playback', socialGate('ViewSocial'), socialHandler('get /recordings/:recordingId/playback', asyncHandler(async (req, res) => {
  res.json(await recordingPlayback(sessionOf(req), String(req.params['recordingId'])));
})));

socialRouter.get('/recordings/:recordingId/transcript', socialGate('ViewSocial'), socialHandler('get /recordings/:recordingId/transcript', asyncHandler(async (req, res) => {
  const transcript = await recordingTranscript(sessionOf(req), String(req.params['recordingId']));
  res.status(transcript.status === 'ready' ? 200 : 202).json(transcript);
})));

// ── Guest links to one recording (ledger S-12, audit AU-12) ──
// A link opens one recording and its transcript for someone with no account (routes/recording-share.ts, the page
// /shared/recording#<token>). Minting, listing and revoking are ManageRecordings, on a recording the caller was on.
// The token is shown once, in the mint's answer; the list never carries it. Each mint and revoke is a row in the
// Social moderation log, so a Social admin reads who shared what and who withdrew it.
export const RECORDING_SHARE_PATH = '/shared/recording';

function shareView(row: SocialRecordingShareRow, names: Map<string, string>) {
  return { id: row.id, createdAt: row.createdAt, createdByName: names.get(row.createdBy) ?? 'Someone', expiresAt: row.expiresAt,
    openCount: row.openCount, lastOpenedAt: row.lastOpenedAt };
}

/** A direct call's recording (ledger B-13): both people on it are told of a guest link, and either may see and revoke it. */
const isDirectRecording = (row: SocialRecordingRow): boolean => row.lobbyName.startsWith(SOCIAL_DM_PREFIX);
const mayCreateShares = async (session: Session): Promise<boolean> => (await socialActionRole(session, 'ManageRecordings')) !== null;
/** Listing and revoking: ManageRecordings, or either person on a direct call (the one who did not share must be able to undo it). */
const NO_SHARE_ROLE = 'Managing guest links needs a moderator or admin role in Social.';
async function managedRecording(req: Request): Promise<{ session: Session; row: SocialRecordingRow; canCreate: boolean }> {
  const canCreate = await mayCreateShares(req.session!);
  let found;
  try { found = await sharedRecording(req); } catch (error) {
    // Without the role, a recording you were not on is the role's refusal, as before direct calls had their own rule.
    if (!canCreate && error instanceof NotFoundError) throw new AppError(403, NO_SHARE_ROLE);
    throw error;
  }
  if (!canCreate && !isDirectRecording(found.row)) throw new AppError(403, NO_SHARE_ROLE); // either person on a direct call may
  return { ...found, canCreate };
}

/**
 * The notice a direct call's guest link leaves in the direct message itself (ledger B-13, the owner's decision): who shared the
 * recording, with whom, until when, and that either person can revoke it in Recordings. Posted as the sharer, so it reads as theirs
 * and unhides a hidden conversation like any message. Nothing is shared silently: a notice that cannot be posted undoes the link.
 */
async function postShareNotice(session: Session, row: SocialRecordingRow, sharedWith: string, expiresAt: string, shareId: string): Promise<void> {
  const members = dmMembers(row.lobbyName);
  if (!members) throw new AppError(409, 'This call is not a direct message.');
  const channel = dmChannelFor(members);
  const at = clock.nowIso();
  const until = new Date(expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const callDay = new Date(row.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  await postThreadMessage({
    id: liveMessageId(at), clientId: 'rest', channel, userId: session.sub, timestamp: at,
    message: `I shared the recording and transcript of our call on ${callDay} with ${sharedWith}, as a guest link that works until ${until}. Either of us can revoke it in Recordings.`,
    metadata: { displayName: session.name, recordingShare: { recordingId: row.recordingId, shareId, sharedWith, expiresAt } },
  });
}

async function sharedRecording(req: Request) {
  const session = req.session!;
  const recordingId = String(req.params['recordingId']);
  const row = await recordingFor(session, recordingId);
  if (!row) throw new NotFoundError(`no recording ${recordingId}`);
  return { session, row };
}

socialRouter.get('/recordings/:recordingId/shares', socialGate('ViewSocial'), socialHandler('get /recordings/:recordingId/shares', asyncHandler(async (req, res) => {
  const { row, canCreate } = await managedRecording(req);
  const names = await displayNames();
  res.json({ canCreate, direct: isDirectRecording(row), shares: (await sharesForRecording(row.recordingId)).filter((s) => shareLive(s)).map((s) => shareView(s, names)) });
})));

socialRouter.post('/recordings/:recordingId/shares', socialGate('ManageRecordings'), socialHandler('post /recordings/:recordingId/shares', asyncHandler(async (req, res) => {
  const { session, row } = await sharedRecording(req);
  // A guest reads as the person who shared, so a link is never minted under someone else's name.
  if (session.act) throw new AppError(403, 'Stop viewing as someone else to share a recording.');
  const days = (req.body as { days?: unknown } | undefined)?.days ?? DEFAULT_SHARE_DAYS;
  if (typeof days !== 'number' || !(SHARE_DAYS as readonly number[]).includes(days)) throw new ValidationError(`days is one of ${SHARE_DAYS.join(', ')}`);
  if (row.stage === 'failed') throw new AppError(409, 'This recording failed to save, so there is nothing to share.');
  const now = clock.now().getTime();
  const recordingEnds = row.expiresAt ? Date.parse(row.expiresAt) : Infinity;
  if (recordingEnds <= now) throw new AppError(409, 'This recording has expired.');
  const live = (await sharesForRecording(row.recordingId)).filter((s) => shareLive(s));
  if (live.length >= MAX_LIVE_SHARES) throw new AppError(409, `This recording already has ${MAX_LIVE_SHARES} live links. Revoke one first.`);
  const rawWith = (req.body as { sharedWith?: unknown } | undefined)?.sharedWith;
  const sharedWith = typeof rawWith === 'string' ? rawWith.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  if (isDirectRecording(row) && !sharedWith) throw new ValidationError('Say who the link is for: the other person on the call is told.');
  const expiresAt = new Date(Math.min(now + days * 86_400_000, recordingEnds)).toISOString();
  const { row: share, token } = await createShare({ recordingId: row.recordingId, createdBy: session.sub, expiresAt });
  if (isDirectRecording(row)) {
    try { await postShareNotice(session, row, sharedWith, expiresAt, share.id); } catch (error) {
      await revokeShare(row.recordingId, share.id, session.sub).catch(() => null);
      console.warn('[social] recording share notice not posted; link revoked', (error as Error).message);
      throw new AppError(503, 'The other person on the call could not be told, so no link was made. Try again.');
    }
  }
  const title = await recordingTitle(session, row);
  await recordModeration({ channel: `social:recording:${row.recordingId}`, messageId: share.id, authorId: session.sub, moderatorId: session.sub,
    reason: '', kind: 'recording-shared', detail: sharedWith ? `${title} · with ${sharedWith}` : title });
  const names = await displayNames();
  res.status(201).json({ share: shareView(share, names), link: `${RECORDING_SHARE_PATH}#${token}` });
})));

socialRouter.delete('/recordings/:recordingId/shares/:shareId', socialGate('ViewSocial'), socialHandler('delete /recordings/:recordingId/shares/:shareId', asyncHandler(async (req, res) => {
  const { session, row } = await managedRecording(req);
  const before = (await sharesForRecording(row.recordingId)).find((s) => s.id === String(req.params['shareId']));
  if (!before) throw new NotFoundError('no such link');
  const share = await revokeShare(row.recordingId, before.id, session.sub);
  if (!share) throw new NotFoundError('no such link');
  if (!before.revokedAt) {
    // B-13: on a direct call the revoke is said in the conversation too, so whoever shared it knows the link is gone.
    if (isDirectRecording(row)) {
      const members = dmMembers(row.lobbyName);
      const at = clock.nowIso();
      const whose = before.createdBy === session.sub ? 'my' : 'the';
      if (members) await postThreadMessage({ id: liveMessageId(at), clientId: 'rest', channel: dmChannelFor(members), userId: session.sub, timestamp: at,
        message: `I revoked ${whose} guest link to our call's recording. Nobody outside can open it with that link now.`,
        metadata: { displayName: session.name, recordingShare: { recordingId: row.recordingId, shareId: before.id, revoked: true } } })
        .catch((error: Error) => console.warn('[social] revoke notice not posted', error.message));
    }
    await recordModeration({ channel: `social:recording:${row.recordingId}`, messageId: share.id, authorId: before.createdBy, moderatorId: session.sub,
      reason: '', kind: 'recording-share-revoked', detail: await recordingTitle(session, row) });
  }
  const names = await displayNames();
  res.json({ share: shareView(share, names) });
})));

socialRouter.delete('/recordings/:recordingId', socialGate('ManageRecordings'), socialHandler('delete /recordings/:recordingId', asyncHandler(async (req, res) => {
  await deleteRecording(sessionOf(req), String(req.params['recordingId']));
  emitSocialWorkGraphEvent({ conversationId: null, cause: 'recording' });
  res.status(204).end();
})));

socialRouter.get('/calls', socialGate('ViewSocial'), socialHandler('get /calls', asyncHandler(async (req, res) => {
  const calls = await listCalls(sessionOf(req));
  res.json({ source: source(), calls: await withCallAvatars(calls), counts: { total: calls.length, missed: calls.filter((c) => c.outcome === 'missed' && c.direction === 'incoming').length } });
})));

// ── Shared work (the ONE shared-work notion) ─
//
//   GET /conversations/:id/shared-work   everything shared INTO this conversation as THIS reader may see it
//                                        (lib/work-graph/shared-work.ts `sharedWorkInConversation`): page
//                                        references, deck shares, files and sharing grants, each folded
//                                        through the reader's current authority; a non-member (or a malformed
//                                        name) is the uniform 404. `:id` is the chat channel name, URL-encoded.

socialRouter.get('/conversations/:id/shared-work', socialGate('ViewSocial'), socialHandler('get /conversations/:id/shared-work', asyncHandler(async (req, res) => {
  const session = sessionOf(req);
  const id = String(req.params['id'] ?? '');
  if (!SOCIAL_CONVERSATION_ID.test(id)) throw new NotFoundError('no such conversation');
  const body = await sharedWorkInConversation(session, id);
  if (!body) throw new NotFoundError('no such conversation');
  // The reads can outlive revocation: recheck before answering.
  await currentSocialActionSession(session, 'ViewSocial');
  res.set('Cache-Control', 'no-store');
  res.json(body);
})));

// ── The cross-tenant half: bindings and opening a DM (lane E) ──────────────

/** The tenant each context kind lives in. A kind not listed here cannot be bound. */
/** `assessment-team` is an assessment team (`TEAM-…`), `pipeline` a pipelines definition id — the plane's "My teams" / "My pipelines". `team` is an org-graph team (`teams.id`, GET /api/graph/teams?scope=mine) — the Communication plane's "My org teams" bind here. */
export const BINDING_CONTEXT_TENANT: Readonly<Record<string, string>> = { initiative: 'orgiq', document: 'assessment', team: 'orgiq', 'assessment-team': 'assessment', pipeline: 'pipelines' };
const CONTEXT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/** A pipeline definition id is `bot:<uuid>` / `assessment:<name>` / `runbook:<id>` / `agent:<id>`. */
const PIPELINE_CONTEXT_ID = /^[a-z][a-z-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

function bindingContext(raw: unknown): BindingContext {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const cut = text.indexOf(':');
  const kind = cut > 0 ? text.slice(0, cut) : '';
  const id = cut > 0 ? text.slice(cut + 1) : '';
  const tenant = BINDING_CONTEXT_TENANT[kind];
  if (!tenant || !(kind === 'pipeline' ? PIPELINE_CONTEXT_ID : CONTEXT_ID).test(id)) {
    throw new ValidationError(`name the context as ?context=<kind>:<id>, kind one of ${Object.keys(BINDING_CONTEXT_TENANT).join(', ')}`);
  }
  return { tenant, kind, id };
}

const hasGrant = (session: Session, tenant: string) => (session.grants?.[tenant]?.length ?? 0) > 0;
/** The context's tenant, for the bindings gate (a malformed context is the route's 400). */
const contextTenant = (req: Request): string => bindingContext(req.query['context']).tenant;

/** Small grant-gated workspace for the shell; the source session stays put. */
socialEmbedRouter.get('/embedded', socialGate('ViewSocial'), asyncHandler(async (req, res) => {
  const fences = new Set<SocialMembershipProof>();
  try {
    const gate = { session: sessionOf(req) };
    let directory;
    try { directory = await listUsers({ authoritative: true }); }
    catch { throw new AppError(503, 'The identity store is unavailable'); }
    const names = new Map(directory.map(user => [user.id, user.displayName]));
    const roster = directory.filter(user => (user.grants.social?.length ?? 0) > 0)
      .map(user => ({ userId: user.id, displayName: user.displayName, roles: [...user.grants.social!] }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
    await socialChat().ready;
    const bounds = { hasMore: false };
    const conversations = await socialDirectMessages(gate.session.sub, names, 50, fences, bounds);
    // Directory/chat reads can outlive revocation. No roster or message preview
    // escapes unless the requesting source/actor and read action remain current.
    const current = await currentSocialActionSession(gate.session, 'ViewSocial');
    const canSend = (await socialActionRole(current, 'PostMessage')) !== null;
    const source = { userId: current.sub, tenant: current.tenant, role: current.role, epoch: current.epoch ?? 0,
      actor: current.act ? { userId: current.act.sub, epoch: current.act.epoch ?? 0 } : null };
    const authorityKey = createHash('sha256').update(JSON.stringify(source)).digest('hex');
    res.set('Cache-Control', 'no-store');
    const allowedChannels = new Set([...fences].filter(proof => proof.allows()).map(proof => proof.channel));
    const visibleConversations = conversations.filter(row => allowedChannels.has(row.channel));
    // Keep returned conversation peers in the bounded picker whenever possible.
    // The metadata makes any omitted roster/index entries explicitly unknown,
    // rather than evidence that a previously selected person was revoked.
    const peerIds = new Set(visibleConversations.flatMap(row => row.peers.map(peer => peer.userId)));
    const priority = roster.filter(person => peerIds.has(person.userId));
    const avatars = await userAvatars(directory);
    const people = [...priority, ...roster.filter(person => !peerIds.has(person.userId))].slice(0, 500)
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId))
      .map(person => ({ ...person, avatarUrl: avatars.get(person.userId) ?? null }));
    res.json({ me: { userId: current.sub, displayName: current.name ?? current.sub, avatarUrl: avatars.get(current.sub) ?? null }, canSend, people,
      peopleTotal: roster.length, peopleHasMore: roster.length > people.length,
      conversations: withPeerAvatars(visibleConversations, avatars), conversationsHasMore: bounds.hasMore, authorityKey, source });
  } finally { for (const proof of fences) proof.dispose(); }
}));

/**
 * Where this person may post a shared file from any tenant: the channels they
 * are an ACTIVE member of (a public channel they have not joined is excluded,
 * so "members can download" names people who actually see it) and their DMs.
 * Grant-gated like /embedded; the browser still sends through the gateway,
 * whose channel guard is the authority at upload and publish time.
 */
socialEmbedRouter.get('/share-destinations', socialGate(['ViewSocial', 'PostMessage']), asyncHandler(async (req, res) => {
  const gate = { session: sessionOf(req) };
  const userId = recordUserId(gate.session.sub);
  const chat = socialChat();
  await chat.ready;
  const directory = await listChannels();
  await Promise.all(directory.map(row => chat.membershipStore.hydrate(channelForSlug(row.slug))));
  const channels = directory.filter(row => chat.membershipStore.isActiveMember(channelForSlug(row.slug), userId))
    .map(row => ({ channel: channelForSlug(row.slug), slug: row.slug, name: row.name, privacy: row.privacy,
      memberCount: chat.membershipStore.activeMembers(channelForSlug(row.slug)).length }))
    .sort((a, b) => a.name.localeCompare(b.name));
  let names: Map<string, string>;
  try { names = new Map((await listUsers({ authoritative: true })).map(user => [user.id, user.displayName])); }
  catch { throw new AppError(503, 'The identity store is unavailable'); }
  const fences = new Set<SocialMembershipProof>();
  let dms;
  try {
    dms = await socialDirectMessages(gate.session.sub, names, 50, fences, { hasMore: false });
    const allowed = new Set([...fences].filter(proof => proof.allows()).map(proof => proof.channel));
    dms = dms.filter(row => allowed.has(row.channel));
  } finally { for (const proof of fences) proof.dispose(); }
  await currentSocialActionSession(gate.session, 'PostMessage');
  res.set('Cache-Control', 'no-store');
  res.json({ channels, conversations: dms.map(row => ({ channel: row.channel, peers: row.peers })) });
}));

export interface SocialBindingView {
  context: string;
  tenant: string;
  binding: (SocialBindingRow & { slug: string | null; name: string; privacy: SocialChannelPrivacy | null }) | null;
  /** The caller is an active member of the bound channel (the gateway admits members only). */
  joined: boolean;
  /** The caller may bind/unbind here (ManageChannels in social + a grant in the context's tenant). */
  canManage: boolean;
  /** What the caller could bind to (public channels + private ones they are in); only when canManage. */
  choices: Array<{ channel: string; slug: string; name: string; privacy: SocialChannelPrivacy }>;
}

async function bindingView(c: BindingContext, session: Session): Promise<SocialBindingView> {
  const chat = socialChat();
  await chat.ready;
  const row = await getBinding(c);
  const slug = row ? slugForChannel(row.channel) : null;
  const dir = slug ? await getChannel(slug) : null;
  if (row) await chat.membershipStore.hydrate(row.channel);
  // A private channel the caller is not in reads as "bound, but not to you".
  const visible = !!row && (!dir || dir.privacy === 'public' || chat.membershipStore.isActiveMember(row.channel, session.sub));
  const canManage = (await socialActionRole(session, 'ManageChannels')) !== null && hasGrant(session, c.tenant);
  const directory = canManage ? await listChannels() : [];
  await Promise.all(directory.map(row => chat.membershipStore.hydrate(channelForSlug(row.slug))));
  const choices = canManage
    ? directory
      .filter((r) => r.privacy === 'public' || chat.membershipStore.isActiveMember(channelForSlug(r.slug), session.sub))
      .map((r) => ({ channel: channelForSlug(r.slug), slug: r.slug, name: r.name, privacy: r.privacy }))
      .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  return {
    context: `${c.kind}:${c.id}`,
    tenant: c.tenant,
    binding: row && visible ? { ...row, slug, name: dir?.name ?? slug ?? row.channel, privacy: dir?.privacy ?? null } : null,
    joined: !!row && visible && chat.membershipStore.isActiveMember(row.channel, session.sub),
    canManage,
    choices,
  };
}

socialEmbedRouter.get('/bindings', socialGate('ViewSocial', { grantIn: contextTenant }), asyncHandler(async (req, res) => {
  const c = bindingContext(req.query['context']);
  res.json(await bindingView(c, sessionOf(req)));
}));

socialEmbedRouter.put('/bindings', socialGate('ManageChannels', { grantIn: contextTenant }), asyncHandler(async (req, res) => {
  const c = bindingContext(req.query['context']);
  const gate = { session: sessionOf(req) };
  const channel = typeof (req.body as { channel?: unknown } | undefined)?.channel === 'string' ? String((req.body as { channel: string }).channel).trim() : '';
  const slug = slugForChannel(channel);
  if (!slug) throw new ValidationError('bind a channel by name (channel: social:ch:<slug>)');
  const chat = socialChat();
  await chat.ready;
  const dir = await getChannel(slug);
  await chat.membershipStore.hydrate(channel);
  // A private channel does not exist for a non-member (the directory's rule).
  if (!dir || (dir.privacy === 'private' && !chat.membershipStore.isActiveMember(channel, gate.session.sub))) {
    throw new NotFoundError(`no channel #${slug}`);
  }
  await putBinding(c, channel, gate.session.sub);
  res.json(await bindingView(c, gate.session));
}));

socialEmbedRouter.delete('/bindings', socialGate('ManageChannels', { grantIn: contextTenant }), asyncHandler(async (req, res) => {
  const c = bindingContext(req.query['context']);
  await deleteBinding(c);
  res.json(await bindingView(c, sessionOf(req)));
}));

// Opening a DM is grant-gated rather than tenant-gated so Search's people →
// Message works from an orgiq session holding a social grant (design §4.6);
// for a session standing in social the outcome is the one the tenant-gated
// route gave. The DM itself is only ever read and written in the social shell.
socialEmbedRouter.post('/dms', socialGate('PostMessage'), asyncHandler(async (req, res) => {
  const gate = { session: sessionOf(req) };
  const userId = gate.session.sub; // a clone opens its own DMs (lib/clone-dms.ts)
  const target = typeof (req.body as { userId?: unknown } | undefined)?.userId === 'string' ? String((req.body as { userId: string }).userId).trim() : '';
  if (!target) throw new ValidationError('name the person to message (userId)');
  if (target === userId) throw new ValidationError('a direct message needs someone other than you');
  let roster;
  try { roster = await socialRoster({ authoritative: true }); }
  catch { throw new AppError(503, 'The identity store is unavailable'); }
  const peer = roster.get(target);
  if (!peer) throw new NotFoundError(`${target} is not in this workspace`);
  const channel = dmChannelFor([userId, target]);
  const chat = socialChat();
  await currentSocialActionSession(gate.session, 'PostMessage');
  // Only the opener's row (CM-32): the other person's list gains the DM with its first message, which
  // indexes both members (lib/social-chat.ts recordDmMessage). Opening a DM you hid shows it again.
  await chat.conversations.recordJoin(channel, userId).catch(() => undefined);
  const hidden = (await dmPreferencesFor(userId)).get(channel)?.hiddenAt;
  if (hidden) await dmPreferenceStore().set(userId, channel, { hiddenAt: null }, clock.nowIso()).catch(() => undefined);
  res.json({ channel, peers: [{ userId: peer.userId, displayName: peer.displayName }] });
}));

// A moderator removes someone else's message (ledger S-2, audit CM-8, CM-25).
//
// Who may: a Social admin (a holder of ManageSocialConfig) or the channel's
// active owner, on a `social:ch:` channel they can read (a session without a
// Social grant, a non-member of a private channel and an ordinary member are
// refused), never on their own message (the author deletes their own), and not
// on an archived channel (read-only until restored).
//
// One rule, two doors: the portal's route (`POST /api/social/channels/:slug/
// messages/:messageId/remove`, routes/social.ts) and the chat library's
// `removeMessage` frame, whose host hook `authorizeModeration` asks the same
// rule (lib/realtime-gateway.ts). On Social channels the frame is answered here
// rather than by the library (lib/social-channel-membership.ts), because the
// library would put the reason on the message, which every reader receives;
// here the reason goes only to the moderation log, read by the author and the
// channel's moderators (`GET .../removals`) and by Social admins (`GET /moderation`).

import type { ChatMessage, ChatModerationRequest } from '@connorhoehn/realtime-modules/chat';
import { getChannel } from '../providers/social-channels.js';
import { recordModeration, type SocialModerationRow } from '../providers/social-moderation.js';
import { getLivePrincipal, socialActionRole } from './live-principal.js';
import type { Session } from './session.js';
import { notifySocialMessageRemoved } from './social-notify.js';
import { removeThreadMessageAsModerator, slugForChannel, slugify, socialChat, SOCIAL_CHANNEL_PREFIX } from './social-chat.js';

export const MODERATION_REASON_MAX = 500;

export type ModerationRefusal = { ok: false; status: 400 | 403 | 404 | 409; error: string };

/** Who moderates a channel: a Social admin, or its active owner (the channel read's `mayRemoveMessages` asks this too). */
export function moderatorOf(admin: boolean, member: { role?: string | null; removedAt?: string | null } | null | undefined): boolean {
  return admin || (!!member && !member.removedAt && member.role === 'owner');
}

/** May `session` moderate channel `channel` at all (admin or active owner, and able to read it)? */
export async function moderatesChannel(session: Session, channel: string): Promise<{ ok: true; admin: boolean } | ModerationRefusal> {
  const slug = channel.startsWith(SOCIAL_CHANNEL_PREFIX) ? slugForChannel(channel) : null;
  const row = slug ? await getChannel(slug) : null;
  if (!slug || !row) return { ok: false, status: 404, error: 'no such channel' };
  if (await socialActionRole(session, 'ViewSocial') === null) return { ok: false, status: 403, error: 'no Social access' };
  const members = socialChat().membershipStore;
  await members.hydrate(channel);
  const mine = await members.getMember(channel, session.sub);
  const member = !!mine && !mine.removedAt;
  if (row.privacy === 'private' && !member) return { ok: false, status: 404, error: `no channel #${slug}` };
  const admin = await socialActionRole(session, 'ManageSocialConfig') !== null;
  if (!moderatorOf(admin, mine)) {
    return { ok: false, status: 403, error: `Only #${slug}'s owner or a Social admin can remove someone else's message` };
  }
  return { ok: true, admin };
}

/** The whole rule for one message (`authorizeModeration` and the route both ask this). */
export async function mayRemoveMessage(session: Session, channel: string, message: Pick<ChatMessage, 'userId' | 'deletedAt'>): Promise<true | ModerationRefusal> {
  const moderates = await moderatesChannel(session, channel);
  if (!moderates.ok) return moderates;
  if (message.userId === session.sub) return { ok: false, status: 400, error: 'that is your own message: delete it instead' };
  const row = await getChannel(slugForChannel(channel)!);
  if (row?.archivedAt) return { ok: false, status: 409, error: 'the channel is archived; restore it first' };
  return true;
}

/** The library's `authorizeModeration` hook: the connection's current session, then the rule. A throw is a no. */
export function socialAuthorizeModeration(ctxOf: (clientId: string) => Record<string, unknown> | null) {
  return async (request: ChatModerationRequest): Promise<boolean> => {
    const ctx = ctxOf(request.clientId);
    if (!ctx || !request.channel.startsWith(SOCIAL_CHANNEL_PREFIX)) return false;
    const principal = await getLivePrincipal(ctx as never);
    if (principal.session.sub !== request.userId) return false;
    return (await mayRemoveMessage(principal.session, request.channel, request.message)) === true;
  };
}

/** Remove `messageId` from `channel` as `session`, with a reason, and log it. */
export async function removeAsModerator(session: Session, channel: string, messageId: string, rawReason: unknown):
  Promise<{ ok: true; entry: SocialModerationRow; message: ChatMessage } | ModerationRefusal> {
  const reason = typeof rawReason === 'string' ? rawReason.replace(/\s+/g, ' ').trim() : '';
  if (!reason || reason.length > MODERATION_REASON_MAX) return { ok: false, status: 400, error: `say why, in 1–${MODERATION_REASON_MAX} characters (reason)` };
  const chat = socialChat(); await chat.ready;
  const message = chat.chatStore.getMessage ? await chat.chatStore.getMessage(channel, messageId) : null;
  // A non-reader learns nothing about the message: the channel check runs first.
  const moderates = await moderatesChannel(session, channel);
  if (!moderates.ok) return moderates;
  if (!message || message.deletedAt || message.metadata?.['deleted'] === true || message.metadata?.['channelNotice']
    || message.metadata?.['system'] === true || message.metadata?.['kind'] === 'membership') {
    return { ok: false, status: 404, error: 'no such message' };
  }
  const allowed = await mayRemoveMessage(session, channel, message);
  if (allowed !== true) return allowed;
  const removed = await removeThreadMessageAsModerator(channel, messageId, session.sub);
  if (!removed) return { ok: false, status: 404, error: 'no such message' };
  const at = (removed.metadata?.['moderation'] as { removedAt?: unknown } | undefined)?.removedAt;
  const entry = await recordModeration({ channel, messageId, authorId: message.userId ?? 'unknown', moderatorId: session.sub, reason,
    ...(typeof at === 'string' ? { removedAt: at } : {}) });
  // The author hears who removed it and why; the moderator gets nothing (S-2).
  const slug = slugForChannel(channel)!;
  const handle = slugify((await getChannel(slug))?.name ?? '') || slug;
  await notifySocialMessageRemoved({ channel, slug, handle, messageId, authorId: message.userId ?? '', moderatorId: session.sub, reason });
  return { ok: true, entry, message: removed };
}

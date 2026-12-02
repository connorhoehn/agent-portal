// A moderator removes someone else's message (ledger S-2, audit CM-8, CM-25):
// the chat panel's props, as data. Who may remove comes from the channel read
// (`mayRemoveMessages`, the server's rule); the reason comes from
// `GET .../removals`, which answers only the author and the channel's
// moderators, so a reader without the reason simply has no row for it.
// No React, so `__tests__/socialModeration.test.ts` runs under plain `node --test`.

/** One row of `GET /api/social/channels/:slug/removals` (the fields read here). */
export interface SocialRemoval {
  messageId: string;
  moderatorId: string;
  moderatorName: string;
  reason: string;
  removedAt: string;
}

interface ModeratedMessage {
  id?: string;
  userId?: string | null;
  metadata?: Record<string, unknown> | undefined;
}

const CHANNEL_PREFIX = 'social:ch:';

/** `social:ch:<slug>` → `<slug>`; DMs and team lobbies have no moderator removal. */
export function channelSlugOf(channel: string): string | null {
  return channel.startsWith(CHANNEL_PREFIX) ? channel.slice(CHANNEL_PREFIX.length) || null : null;
}

function removedBy(message: ModeratedMessage): string | null {
  const moderation = message.metadata?.['moderation'] as { removedBy?: unknown } | undefined;
  return typeof moderation?.removedBy === 'string' ? moderation.removedBy : null;
}

/** A line the server writes (a notice, a membership line, a system row) is not a message to remove. */
function isPersonMessage(message: ModeratedMessage): boolean {
  const meta = message.metadata ?? {};
  return !meta['channelNotice'] && meta['system'] !== true && meta['kind'] !== 'membership' && meta['deleted'] !== true;
}

export function moderationView({ userId, mayRemove, removals, messages = [], nameOf }: {
  userId: string;
  /** The channel read's `mayRemoveMessages`. */
  mayRemove: boolean;
  removals: readonly SocialRemoval[];
  messages?: readonly ModeratedMessage[];
  nameOf?: (userId: string) => string;
}) {
  const moderatorNames: Record<string, string> = {};
  for (const m of messages) {
    const id = removedBy(m);
    if (id && nameOf) moderatorNames[id] = nameOf(id);
  }
  for (const r of removals) moderatorNames[r.moderatorId] = r.moderatorName;
  const reasons = new Map(removals.map((r) => [r.messageId, r.reason]));
  return {
    canRemoveMessage: (message: ModeratedMessage): boolean =>
      mayRemove && !!message.id && !!message.userId && message.userId !== userId && isPersonMessage(message),
    moderatorNames,
    moderationReason: (message: ModeratedMessage): string | null => {
      const reason = message.id ? reasons.get(message.id) : undefined;
      return reason ? `Reason: ${reason}` : null;
    },
  };
}

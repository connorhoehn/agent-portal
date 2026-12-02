// The chat panel's moderator props for one Social channel (ledger S-2, audit
// CM-8, CM-25): "Remove message" for the people the channel list says may
// remove (`mayRemoveMessages`), a required reason posted to
// `POST .../messages/:id/remove`, "Removed by <name>" on a removed row, and
// the reason only where `GET .../removals` answers it (the author and the
// channel's moderators). The model is ./socialModeration.ts.

import { useCallback, useEffect, useMemo } from 'react';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { writeJson } from '../../lib/writeJson';
import { channelSlugOf, moderationView, type SocialRemoval } from './socialModeration';
import type { SocialChannel } from './socialChat';

interface Message { id?: string; userId?: string | null; metadata?: Record<string, unknown> | undefined }

export function useChannelModeration({ channel, userId, messages, nameOf, api }: {
  channel: string;
  userId: string;
  messages: readonly Message[];
  nameOf?: ((userId: string) => string) | undefined;
  /** `/api/social` or the plane's base; by default the session's tenant decides. */
  api?: string | undefined;
}) {
  const tenant = useSession().session?.tenant;
  const base = api ?? (tenant === 'social' ? '/api/social' : '/api/social/plane');
  const slug = channelSlugOf(channel);
  const list = useFetch<{ channels: SocialChannel[] }>(slug ? `${base}/channels` : null, undefined, { share: true });
  const removals = useFetch<{ removals: SocialRemoval[] }>(slug ? `${base}/channels/${encodeURIComponent(slug)}/removals` : null);
  const mayRemove = !!list.data?.channels.find((c) => c.slug === slug)?.mayRemoveMessages;
  // A row removed while open (the author's or another reader's live update): ask /removals again for its reason.
  const removedIds = messages.filter((m) => !!(m.metadata?.['moderation'])).map((m) => m.id ?? '').join(',');
  const refreshRemovals = removals.refresh;
  useEffect(() => { if (removedIds) refreshRemovals(); }, [removedIds, refreshRemovals]);
  const view = useMemo(() => moderationView({ userId, mayRemove, removals: removals.data?.removals ?? [], messages, ...(nameOf ? { nameOf } : {}) }),
    [userId, mayRemove, removals.data, messages, nameOf]);
  const onRemoveMessage = useCallback(async (message: Message, reason: string) => {
    if (!slug || !message.id) return;
    const res = await writeJson(`${base}/channels/${encodeURIComponent(slug)}/messages/${encodeURIComponent(message.id)}/remove`, 'POST', { reason });
    if (!res.ok) throw new Error(res.error ?? 'The message could not be removed.');
    refreshRemovals();
  }, [base, slug, refreshRemovals]);
  if (!slug) return {};
  return {
    canRemoveMessage: view.canRemoveMessage,
    onRemoveMessage,
    removeReasonRequired: true,
    moderatorNames: view.moderatorNames,
    moderationReason: view.moderationReason,
  };
}

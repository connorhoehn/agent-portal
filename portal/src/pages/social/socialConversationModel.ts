// The composer's command list for one reader of one conversation (pure: node-testable).

/**
 * `/agent` starts flows as the member, so it is offered only to a reader the
 * host has SAID may post here (its capabilities: PostMessage; a directory
 * listing; the server's own answer). A host that says nothing gets the list
 * without it — default closed, never `?? true` (audit A5). The same filter as
 * components/chat/chatCommandRegistry.ts `withoutAgent`, on the trigger alone.
 */
export function conversationCommands<T extends { trigger: string }>(list: readonly T[], maySend: boolean | undefined): T[] {
  return maySend === true ? [...list] : list.filter((c) => c.trigger !== '/agent');
}

/**
 * A channel notice (the server's "who changed what" line: renamed, archived,
 * members added or removed, a team removal) as one system line naming the actor
 * — "Alex Rivera renamed the channel to #launch" — never the actor's own
 * bubble (ledger S-2). Null for any message that is not a notice.
 */
export function channelNoticeLine(message: {
  content: string; displayName?: string; userId?: string; metadata?: Record<string, unknown>;
}): string | null {
  const notice = message.metadata?.['channelNotice'];
  if (!notice || typeof notice !== 'object') return null;
  const named = message.metadata?.['displayName'];
  const actor = (typeof named === 'string' && named.trim()) || message.displayName?.trim() || 'Someone';
  return `${actor} ${message.content.trim()}`;
}

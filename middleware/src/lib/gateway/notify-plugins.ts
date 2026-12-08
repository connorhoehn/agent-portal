// The gateway's socket-side notification producers,
// as router plugins over the chat service's `message` frames,
// plus the chat options that give the page discussions reader cursors and
// their "new messages" items. Who may be told is never decided here: the
// gateway's `authorize` already refused a publish by a non-member, and each
// recipient's own read is asked through lib/gateway/authority.ts (`admitReader`
// behind lib/social-notify.ts) before an item is written.
//
//   - a DM message (chat publish on `<tenant>:dm:<a>:<b>…`) → the other
//     members who have no live subscription to that channel;
//   - a channel message (chat publish on `social:ch:<slug>`) → `@<name>` in the
//     text → the mentioned members, as a `mention`; a reply in a thread → the
//     thread's people with no live subscription, as a `reply` (design §3.4
//     row 5, narrowed by S-1: plain channel traffic raises no item);
//   - a mention on a tenant discussion → the mentioned readers;
//   - a message on a page discussion → each earlier reader's "new messages",
//     made by the chat service itself (realtime-modules 0.118 `unread`) on
//     every post path; see `pageCursorChatOptions` and lib/page-thread-unread.ts.

import type { AuthorityScope, RealtimeRouter } from '@connorhoehn/realtime-modules/server';
import { parseChatPluginMessage, type ChatServiceOpts } from '@connorhoehn/realtime-modules/chat';
import { chatMessageItemId, conversationHref, notify, notifyTenantChannelMention, parseDmLobby, refreshChatMessageItems, resolveConversationItems, resolveMentions, retractChatMessageItems, withMessageAnchor } from '../social-notify.js';
import type { ChatMessage } from '@connorhoehn/realtime-modules/chat';
import { currentPageReaders, pageCursorMode, pageThreadUnread } from '../page-thread-unread.js';
import { socialChat, slugForChannel, type MirroredMembershipStore } from '../social-chat.js';
import { dmPreferencesFor } from '../social-dm-preferences.js';
import { pageCursorFamily } from '../tenant-channels.js';

/** What the producers ask of the router: the authenticated user of a
 * connection and which users hold a live, readable subscription (0.119). */
export type LiveRouter = Pick<RealtimeRouter, 'getUserIdForClient' | 'liveUsersOn'>;

function snippet(text: unknown, max = 140): string {
  const flat = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Which of `users` are watching `channel` right now: a live, READABLE
 * subscription (the router's `liveUsersOn`, peer-aware on the cluster router,
 * re-asking the channel authority per connection). Chat subscribes the bare
 * name; a `chat:`-prefixed subscription counts too. `scope` is the send's
 * operation when it is still open (0.108 plugin scope), so the probes share
 * the send's membership proof; a closed scope is never passed on. Null when
 * the router cannot answer — callers then alert everyone (conservative).
 */
export async function liveSubscribersForUsers(router: LiveRouter, channel: string, users: readonly string[], scope?: AuthorityScope): Promise<Set<string> | null> {
  if (!router.liveUsersOn) return null;
  try {
    const opts = scope?.active ? { scope } : {};
    const live = new Set(await router.liveUsersOn(channel, [...users], opts));
    const rest = users.filter(user => !live.has(user));
    if (rest.length) for (const user of await router.liveUsersOn(`chat:${channel}`, rest, opts)) live.add(user);
    return live;
  } catch { return null; }
}

export type ChatPluginArgs = { clientId: string; channelId: string; message: unknown; userId?: string; scope?: AuthorityScope };
/** The send's authority scope while it is still open, else nothing (a fresh read). */
const liveScope = (args: ChatPluginArgs): AuthorityScope | undefined => args.scope?.active ? args.scope : undefined;

/** A frame message's id, time and the message it quotes (`metadata.replyTo.messageId`, the thread it is in). */
function messageRef(message: { id?: unknown; timestamp?: unknown; metadata?: Record<string, unknown> } | undefined): { id: string | null; at: string | null; replyTo: string | null } {
  const id = typeof message?.id === 'string' && message.id ? message.id : null;
  const at = typeof message?.timestamp === 'string' && message.timestamp ? message.timestamp : null;
  return { id, at, replyTo: replyToOf(message?.metadata) };
}

function replyToOf(metadata: Record<string, unknown> | undefined): string | null {
  const reply = metadata?.['replyTo'] as { messageId?: unknown } | undefined;
  return typeof reply?.messageId === 'string' && reply.messageId ? reply.messageId : null;
}

/**
 * The people in the thread `replyTo` belongs to: the authors of its root and
 * of every message whose quote chain leads to that root, within `messages`
 * (the channel's recent history). A root older than that history counts the
 * replies that are in it.
 */
export function threadParticipants(messages: readonly Pick<ChatMessage, 'id' | 'userId' | 'metadata'>[], replyTo: string): string[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const parentOf = (id: string) => replyToOf(byId.get(id)?.metadata);
  const rootOf = (id: string) => {
    const seen = new Set<string>();
    let at = id;
    for (let parent = parentOf(at); parent && !seen.has(parent); parent = parentOf(at)) { seen.add(at); at = parent; }
    return at;
  };
  const root = rootOf(replyTo);
  const people = new Set<string>();
  for (const m of messages) if (m.userId && (m.id === root || (replyToOf(m.metadata) && rootOf(m.id) === root))) people.add(m.userId);
  return [...people];
}

/**
 * The one reading of a notify plugin's input (the library's
 * `parseChatPluginMessage`): a chat `message` frame whose server-stamped
 * sender agrees with the authenticated sender (the plugin's `userId`, else the
 * publishing connection's). Null for anything else.
 */
function chatMessageFrame(args: ChatPluginArgs, getRouter: () => LiveRouter | null) {
  const router = getRouter();
  const parsed = parseChatPluginMessage(args, { resolveUserId: clientId => router?.getUserIdForClient?.(clientId) });
  return parsed ? { ...parsed, router } : null;
}

/**
 * Row 4: a chat message on a `<tenant>:dm:<a>:<b>…` channel notifies the other
 * members who are not looking at it. The sender is the PUBLISHING CONNECTION's
 * authenticated user (the plugin's `clientId` is the publisher); the message's
 * server-stamped sender (`message.userId`, and `metadata.userId` where a
 * library version stamps it there) must agree or the frame is ignored. The
 * gateway's `authorize` already refused a publish by a non-member.
 */
export function dmNotifyPlugin(getRouter: () => LiveRouter | null) {
  return {
    name: 'social-dm-notify',
    onMessage: async (args: ChatPluginArgs) => {
      const frame = chatMessageFrame(args, getRouter);
      if (!frame || !frame.router) return;
      const { channel, router, sender, message } = frame;
      const dm = parseDmLobby(channel);
      if (!dm || !dm.members.includes(sender)) return;
      const live = await liveSubscribersForUsers(router, channel, dm.members.filter(user => user !== sender), liveScope(args));
      const unmuted = await Promise.all(dm.members.map(async (u) => !(await dmPreferencesFor(u)).get(channel)?.muted));
      // Someone who muted the DM (S-10, CM-33) gets no bell item; the message still lists for them.
      const recipients = dm.members.filter((u, i) => u !== sender && !(live?.has(u) ?? false) && unmuted[i]);
      if (!recipients.length) return;
      const name = frame.displayName ?? sender;
      const { id, at } = messageRef(message);
      const href = conversationHref(dm.tenant, channel);
      void notify(recipients, {
        ...(id ? { id: chatMessageItemId(channel, id) } : {}),
        type: 'message',
        title: `${name} sent you a message`,
        body: snippet(message.message) || 'New message',
        channel,
        payload: { tenant: dm.tenant, kind: 'message', channel, actorId: sender, actorName: name, ...(id ? { messageId: id } : {}), ...(at ? { messageAt: at } : {}) },
        // Social's DM page scrolls to the message (CM-13); a page huddle's lands on its page.
        action: { label: 'Open the conversation', href: dm.tenant === 'social' ? withMessageAnchor(href, id) : href },
      });
    },
  };
}

/**
 * Row 5: a chat message on a `social:ch:<slug>` channel. `@<display name>` in
 * the text — resolved against the social roster — sends the mentioned MEMBERS
 * a `mention` (live or not: a mention asks for attention), and a reply in a
 * thread sends that thread's people who are not looking at the channel a
 * `reply`. Plain channel traffic raises no bell item (S-1): the conversation
 * list's unread counts carry it. A mention of someone outside the channel
 * notifies nobody: the link would open a channel they cannot read. The sender
 * is the plugin's authenticated `userId` (0.99.0), falling back to the
 * publishing connection's.
 */
export function channelNotifyPlugin(getRouter: () => LiveRouter | null, members: () => MirroredMembershipStore = () => socialChat().membershipStore,
  history?: (channel: string) => Promise<readonly Pick<ChatMessage, 'id' | 'userId' | 'metadata'>[]>) {
  return {
    name: 'social-channel-notify',
    onMessage: async (args: ChatPluginArgs) => {
      const frame = chatMessageFrame(args, getRouter);
      if (!frame) return;
      const { channel, router, sender } = frame;
      const slug = slugForChannel(channel);
      if (!slug) return;
      const store = members();
      const scope = liveScope(args);
      // With the send's scope the rows are the SAME durable read its
      // authorize checks resolved (no extra membership query); a write or peer
      // hint during the send makes listMembers read fresh instead. Without one
      // (an unscoped or already-closed operation) the mirror answers, as before.
      const active = async () => scope
        ? (await store.listMembers(channel, { scope })).filter(m => !m.removedAt).map(m => m.userId)
        : store.activeMembers(channel).map(m => m.userId);
      const before = await active();
      if (!before.includes(sender)) return;
      const audience = before.filter((u) => u !== sender);
      if (!audience.length) return;
      const live = router ? await liveSubscribersForUsers(router, channel, audience, scope) : null;
      // A removal that landed while the probes ran must not still be alerted:
      // ask the operation's proof again (shared while unchanged, fresh after a
      // change) and keep only members who are still active.
      const after = scope ? new Set(await active()) : null;
      const current = after ? audience.filter(u => after.has(u)) : audience;
      if (!current.length || (after && !after.has(sender))) return;
      const { id, at, replyTo } = messageRef(frame.message);
      await notifyChannelMessage({ channel, slug, sender, name: frame.displayName ?? sender, text: frame.text, audience: current, live, messageId: id, messageAt: at, replyTo, ...(history ? { history } : {}) });
    },
  };
}

/**
 * Mentions in orgiq initiative/work, pipelines run/definition and assessment
 * document/team chat. Only `mention` items: unread message alerts are separate.
 * The sender is the authenticated plugin user (or the publishing connection).
 */
export function tenantMentionNotifyPlugin(getRouter: () => LiveRouter | null) {
  return {
    name: 'tenant-mention-notify',
    onMessage: async (args: ChatPluginArgs) => {
      const frame = chatMessageFrame(args, getRouter);
      if (!frame) return;
      const { channel, sender, text, displayName } = frame;
      if (!/^(orgiq:(initiative|work)|pipelines:(run|def)|assessment:(doc|team)):/.test(channel)) return;
      // Awaited so the send's scope is retained while the readers are asked:
      // their membership reads share the send's proof (one read per channel).
      const scope = liveScope(args);
      await notifyTenantChannelMention({ channel, sender, ...(displayName ? { senderName: displayName } : {}), text, ...(scope ? { scope } : {}) });
    },
  };
}

/**
 * Reader cursors and unread on the page discussions (lib/page-thread-unread.ts):
 * those families run in `cursorMode: 'readers'` (a cursor per current reader,
 * no member list), and the chat service makes each earlier reader's "new
 * messages" item on every post — a socket send, `appendServerMessage`, or a
 * host's `noteMessagePosted` — skipping the sender, anyone watching the thread
 * (`live`, the router's readable-subscription probe) and anyone the page's
 * read gate refuses now (`currentReaders`, asked again per recipient). Reading
 * the thread clears the item (the service's own read-receipt path).
 */
/**
 * Does a send on `channel` keep page-thread unread items (realtime-modules
 * 0.120.1 `unread.channels`)? Only a page discussion with reader cursors
 * (`pageCursorFamily`). A DM or a Social channel answers false, so its send
 * does no unread work at all: no read-receipts read, no inbox read. The chat
 * service passes the send's own channel, which the gateway's chat uses bare;
 * a `chat:`-prefixed spelling is unwrapped before matching all the same.
 */
export function pageThreadKeepsUnread(channel: string): boolean {
  const bare = channel.startsWith('chat:') ? channel.slice('chat:'.length) : channel;
  return pageCursorFamily(bare) !== null;
}

export function pageCursorChatOptions(getRouter: () => LiveRouter | null): Pick<ChatServiceOpts, 'cursorMode' | 'currentReaders' | 'unread'> {
  return {
    cursorMode: pageCursorMode,
    currentReaders: (channel, userIds, scope) => currentPageReaders(channel, userIds, scope),
    unread: {
      ...pageThreadUnread(async (channel, userIds, scope) => {
        const router = getRouter();
        return router ? liveSubscribersForUsers(router, channel, userIds, scope) : null;
      }),
      channels: pageThreadKeepsUnread,
    },
  };
}

/**
 * Who a channel message alerts (S-1, decided): a person it mentions (live or
 * not: a mention asks for attention), and a person in the thread it replies in
 * who is not looking at the channel. Plain channel traffic raises no bell item;
 * the conversation list's unread counts carry it. Each item has the message's
 * stable id and lands on the message (`?message=<id>`).
 */
export async function notifyChannelMessage(ev: {
  channel: string; slug: string; sender: string; name: string; text: string; audience: string[]; live: Set<string> | null;
  messageId?: string | null; messageAt?: string | null; replyTo?: string | null;
  /** The channel's recent history, for the thread's people (defaults to the social store's). */
  history?: (channel: string) => Promise<readonly Pick<ChatMessage, 'id' | 'userId' | 'metadata'>[]>;
}): Promise<void> {
  try {
    const href = withMessageAnchor(`/social/channels/${encodeURIComponent(ev.slug)}`, ev.messageId);
    const payload = { tenant: 'social', kind: 'message', channel: ev.channel, actorId: ev.sender, actorName: ev.name,
      ...(ev.messageId ? { messageId: ev.messageId } : {}), ...(ev.messageAt ? { messageAt: ev.messageAt } : {}) };
    const id = ev.messageId ? { id: chatMessageItemId(ev.channel, ev.messageId) } : {};
    const action = { label: 'Open the message', href };
    const body = snippet(ev.text) || 'New message';
    const mentioned = (await resolveMentions(ev.text, 'social')).filter((u) => ev.audience.includes(u));
    if (mentioned.length) {
      await notify(mentioned, { ...id, type: 'mention', title: `${ev.name} mentioned you in #${ev.slug}`, body, channel: ev.channel, payload: { ...payload, kind: 'mention' }, action });
    }
    if (!ev.replyTo) return;
    const history = ev.history ?? ((channel: string) => socialChat().recentMessages(channel, 500));
    const inThread = new Set(threadParticipants(await history(ev.channel), ev.replyTo));
    const repliedTo = ev.audience.filter((u) => inThread.has(u) && !mentioned.includes(u) && !(ev.live?.has(u) ?? false));
    if (repliedTo.length) {
      await notify(repliedTo, { ...id, type: 'reply', title: `${ev.name} replied in #${ev.slug}`, body, channel: ev.channel, payload: { ...payload, kind: 'reply' }, action });
    }
  } catch (err) {
    console.warn(`[realtime-gateway] channel notify failed: ${(err as Error).message}`);
  }
}

/**
 * Who may hold a chat message's bell item: a social channel's members (removed
 * ones too: an item outlives a removal) or a DM's named members. Other
 * conversations answer nothing here; the notify seam remembers whom it handed
 * their items to.
 */
async function chatItemAudience(channel: string, members: () => MirroredMembershipStore): Promise<string[]> {
  const dm = parseDmLobby(channel);
  if (dm) return dm.members;
  if (!slugForChannel(channel)) return [];
  try { return (await members().listMembers(channel)).map((m) => m.userId); } catch { return []; }
}

function tenantOfChannel(channel: string): string {
  return parseDmLobby(channel)?.tenant ?? channel.split(':')[0] ?? 'social';
}

/**
 * The chat service's after-the-fact hooks that keep the bell honest (S-1):
 * a read cursor that moves resolves the reader's items on that conversation
 * (CM-3, CM-29); a deleted message's items leave every bell; an edited one's
 * items carry the new text (CM-4). Fire-and-forget, like the service's hooks.
 */
export function bellChatHooks(members: () => MirroredMembershipStore = () => socialChat().membershipStore): Required<Pick<ChatServiceOpts, 'onMessageChanged' | 'onReadReceipt'>> {
  return {
    onReadReceipt: ({ channel, receipt }) => {
      void resolveConversationItems(receipt.userId, channel, receipt.readAt);
    },
    onMessageChanged: ({ channel, kind, message }) => {
      void (async () => {
        const audience = await chatItemAudience(channel, members);
        if (kind === 'deleted') await retractChatMessageItems(channel, message.id, audience);
        else await refreshChatMessageItems(channel, message.id, message.message, audience, tenantOfChannel(channel));
      })().catch((err: unknown) => console.warn(`[realtime-gateway] bell ${kind} hook failed: ${(err as Error).message}`));
    },
  };
}

/** Run `first` then `second` (either may be absent): composing a store's own hook with the bell's. */
export function bothHooks<A extends unknown[]>(first: ((...args: A) => void) | null | undefined, second: (...args: A) => void): (...args: A) => void {
  return function (this: unknown, ...args: A) {
    try { first?.apply(this, args); } finally { second(...args); }
  };
}

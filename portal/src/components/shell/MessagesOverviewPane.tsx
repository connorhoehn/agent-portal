// A read-only conversation overview. Posting belongs to the Social workspace;
// this pane never mounts a composer or creates a conversation. It opens in the
// shell's right pane beside the page (S-7, audit CM-26), never as a modal: the
// footer's Social control fills HuddleChatSplit's `after` slot through
// EmbeddedSocial's pane target.
import { useEffect, useMemo, useState } from 'react';
import { ChatSidePanelFrame, ConversationList, type ConversationItem } from '@connorhoehn/ui-components/social';
import { Avatar, Button, ChatIcon, ExternalLinkIcon, Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { relativeTime } from '../../lib/relativeTime';

export interface ConversationPreview {
  id: string;
  title: string;
  avatarUrl?: string;
  preview: string | null;
  at: string | null;
  unread: number;
}

export function MessagesOverviewPane({ open, onClose, title, context, conversations, loading, error, onOpenSocial, socialLabel = 'Open Social', accessHint, onRefresh, preferredId = null, testId }: {
  open: boolean;
  onClose(): void;
  title: string;
  context?: string;
  conversations: readonly ConversationPreview[];
  loading: boolean;
  error: string | null;
  onOpenSocial(id: string | null): void | Promise<void>;
  socialLabel?: string;
  accessHint?: string;
  onRefresh?: () => void;
  preferredId?: string | null;
  testId: string;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(preferredId);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  useEffect(() => { setSelectedId(preferredId); }, [preferredId]);
  const selected = conversations.find(row => row.id === selectedId) ?? conversations[0] ?? null;
  const items = useMemo<ConversationItem[]>(() => conversations.map(row => ({
    channel: row.id, kind: 'dm',
    peers: [{ userId: row.id, displayName: row.title, ...(row.avatarUrl ? { avatarUrl: row.avatarUrl } : {}) }],
    ...(row.preview ? { lastMessagePreview: row.preview } : {}),
    ...(row.at ? { lastMessageAt: row.at } : {}),
    unreadCount: row.unread,
  })), [conversations]);
  if (!open) return null;
  return <ChatSidePanelFrame title="Messages" subtitle={`${title} · Conversation overview`} onClose={onClose}
    closeLabel="Close conversation overview" className="min-h-0 flex-1 border-l border-border bg-surface" data-testid={`${testId}-frame`}>
    <Stack gap="none" className="min-h-0 flex-1 overflow-y-auto" role="region" aria-label="Conversation overview" data-testid={testId}>
      <Stack gap="xs" className="messages-overview-sky border-b border-border px-5 py-4">
        <Inline gap="sm" justify="end" align="center">
          {onRefresh && <Button variant="link" size="sm" className="text-xs" onClick={onRefresh} disabled={loading} data-testid="embedded-social-refresh">Refresh</Button>}
        </Inline>
        <T size="sm" tone="secondary" wrap>Catch up here. Open Social to join the conversation.</T>
        {context && <Inline gap="xs" className="mt-1"><ChatIcon size={13} /><T size="xs" weight="medium" wrap>{context}</T></Inline>}
      </Stack>
      {error && <T role="status" size="xs" tone="secondary" wrap className="px-5 pt-3">{error}</T>}
      {selected ? <Stack gap="none" className="min-h-0">
        {/* The library conversation list owns the rows, their selection and
            keyboard behaviour; each preview is a one-peer row named for it. */}
        <Stack gap="none" className="max-h-80 w-full overflow-y-auto border-b border-border" aria-label="Conversations">
          <ConversationList items={items} activeChannel={selected.id} onSelect={setSelectedId}
            emptyLabel="No recent conversations" data-testid={`${testId}-list`} />
        </Stack>
        <Stack gap="md" className="min-h-48 min-w-0 flex-1 px-5 py-5" data-testid={`${testId}-preview`}>
          <Inline gap="sm" align="center"><Avatar name={selected.title} size={32} {...(selected.avatarUrl ? { src: selected.avatarUrl } : {})} /><T size="sm" weight="semibold" wrap>{selected.title}</T></Inline>
          <Stack gap="xs" className="rounded-xl border border-border bg-surface-muted px-4 py-3">
            <T size="xs" tone="tertiary">Latest message{selected.at ? ` · ${relativeTime(selected.at)}` : ''}</T>
            <T size="sm" wrap className="whitespace-pre-wrap break-words">{selected.preview ?? 'There is no message preview for this conversation.'}</T>
          </Stack>
          <T size="xs" tone="secondary" wrap>This is a preview. Replies and the full conversation live in Social.</T>
        </Stack>
      </Stack> : <Stack gap="xs" className="px-5 py-7" data-testid={`${testId}-empty`}>
        <T size="sm" weight="semibold">{loading ? 'Loading conversations…' : error ? 'Conversations are unavailable' : 'No recent conversations'}</T>
        <T size="sm" tone="secondary" wrap>{error ? 'Try opening the workspace again.' : 'Your recent conversations will appear here. Use Social to find people and participate.'}</T>
      </Stack>}
      <Inline gap="md" justify="between" align="center" className="border-t border-border px-5 py-3">
        <T size="xs" tone="secondary" wrap className={`min-w-0 ${openError ? 'text-danger' : ''}`} {...(openError ? { role: 'alert' } : {})}>{openError ?? accessHint ?? 'Read-only overview'}</T>
        <Button size="sm" variant="primary" disabled={opening} onClick={() => {
          if (opening) return;
          setOpening(true); setOpenError(null);
          void Promise.resolve().then(() => onOpenSocial(selected?.id ?? null)).catch(cause => {
            setOpenError(cause instanceof Error ? cause.message : 'Social could not be opened.');
          }).finally(() => setOpening(false));
        }} data-testid={`${testId}-open-social`}>
          {opening ? 'Opening…' : socialLabel}<ExternalLinkIcon size={14} />
        </Button>
      </Inline>
    </Stack>
  </ChatSidePanelFrame>;
}

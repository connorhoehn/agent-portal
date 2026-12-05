// The files shared in one conversation, for the library's ChannelFilesPanel.
// The list is the BFF's (GET /api/uploads?channel=), which asks the same channel
// read authority and history floor as the download, so a reader is only ever
// shown files they could open. It refetches when the view opens and whenever a
// message carrying an attachment arrives.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ChannelFileItem } from '@connorhoehn/ui-components/social';

interface WireFile { id: string; name: string; size: number; contentType: string; url: string; uploaderName: string; sentAt: string }
interface ChatMessageLike {
  id?: string;
  attachments?: ReadonlyArray<{ id?: string; url?: string }>;
  /** The realtime-modules shape carries its files here, not in `attachments`. */
  metadata?: Record<string, unknown>;
  /** Set when the author or a moderator removed it: its files go with it. */
  deletedAt?: string;
}

export interface ChannelFilesState { files: ChannelFileItem[]; isLoading: boolean; error: string | null; refresh: () => void }

/** Which message a stored file arrived on, by the transfer id or the download URL it carries. */
export function messageIdForFile(messages: readonly ChatMessageLike[], file: Pick<WireFile, 'id' | 'url'>): string {
  const hit = messages.find(m => m.attachments?.some(a => a.url === file.url || a.id === file.id || (a.url ?? '').endsWith(`/${file.id}`)));
  return hit?.id ?? '';
}

/**
 * When the file list must be fetched again: a new message (it may carry a file),
 * a file on one, or a message removed, which takes its files with it (ledger S-2:
 * a removed file left the tab and its count stale, because a removal keeps the
 * thread's length and the hook only counted `attachments`, which the realtime
 * shape does not set).
 */
export function filesRefetchKey(messages: readonly ChatMessageLike[]): string {
  let files = 0; let removed = 0;
  for (const m of messages) {
    const inMeta = m.metadata?.['attachments'];
    files += (m.attachments?.length ?? 0) + (Array.isArray(inMeta) ? inMeta.length : 0);
    if (m.deletedAt) removed += 1;
  }
  return `${messages.length}:${files}:${removed}`;
}

export function useChannelFiles(channel: string | null, active: boolean, messages: readonly ChatMessageLike[] = []): ChannelFilesState {
  const [rows, setRows] = useState<{ channel: string; files: WireFile[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const attached = filesRefetchKey(messages);
  useEffect(() => {
    if (!channel || !active) return;
    const ctl = new AbortController();
    setLoading(true);
    fetch(`/api/uploads?channel=${encodeURIComponent(channel)}`, { credentials: 'include', signal: ctl.signal })
      .then(async res => {
        if (!res.ok) throw new Error(res.status === 403 ? 'You no longer have access to this conversation’s files.' : `Files are unavailable (${res.status}).`);
        const body = await res.json() as { files?: WireFile[] };
        setRows({ channel, files: body.files ?? [] }); setError(null);
      })
      .catch(err => { if (!ctl.signal.aborted) { setRows(null); setError(err instanceof Error ? err.message : 'Files are unavailable.'); } })
      .finally(() => { if (!ctl.signal.aborted) setLoading(false); });
    return () => ctl.abort();
  }, [channel, active, attached, tick]);
  const files = useMemo<ChannelFileItem[]>(() => rows && rows.channel === channel ? rows.files.map(f => ({
    messageId: messageIdForFile(messages, f),
    attachment: { id: f.id, name: f.name, size: f.size, contentType: f.contentType, url: f.url },
    author: f.uploaderName, sentAt: f.sentAt,
  })) : [], [rows, channel, messages]);
  const refresh = useCallback(() => setTick(n => n + 1), []);
  return { files, isLoading, error, refresh };
}

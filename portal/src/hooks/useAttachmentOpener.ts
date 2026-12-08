// Opening a shared file (S-3, CM-23). An image opens larger in the page (the
// conversation's in-page viewer, never a modal); any other file downloads
// through the authorised read, GET /api/uploads/:id, which answers only a
// reader of the conversation and only while its message stands. A refusal
// (a removed file, a reader no longer in the conversation) is said in words.
import { useCallback, useState } from 'react';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';

export interface OpenableAttachment { id: string; name: string; contentType?: string; url?: string; size?: number }

const DOWNLOAD_PATH = /^\/api\/uploads\/[^/?#]+$/;
export const isImageAttachment = (a: Pick<OpenableAttachment, 'contentType'>) => /^image\/(png|jpe?g|gif|webp|avif)$/i.test(a.contentType ?? '');

/** The same-origin download path for an attachment, or null for anything else. */
export function downloadPathOf(a: Pick<OpenableAttachment, 'id' | 'url'>): string | null {
  if (a.url) {
    try { const at = new URL(a.url, window.location.origin); if (at.origin === window.location.origin && DOWNLOAD_PATH.test(at.pathname)) return at.pathname; } catch { /* below */ }
  }
  return a.id ? `/api/uploads/${encodeURIComponent(a.id)}` : null;
}

export function refusalOf(status: number, name: string): string {
  if (status === 404) return `${name} was removed with its message.`;
  if (status === 403) return `You can no longer open ${name}.`;
  if (status === 401) return 'Your session ended. Sign in again to open this file.';
  return `${name} could not be downloaded. Try again in a moment.`;
}

export interface AttachmentOpener {
  /** The image open in the page, with the message it arrived on. */
  viewing: { attachment: OpenableAttachment; messageId: string | null } | null;
  /** Why the last open or download failed, in words. */
  error: string | null;
  open: (attachment: OpenableAttachment, messageId?: string | null) => void;
  download: (attachment: OpenableAttachment) => Promise<void>;
  close: () => void;
  dismissError: () => void;
}

export function useAttachmentOpener(): AttachmentOpener {
  const gateway = useGatewayOptional();
  const [viewing, setViewing] = useState<AttachmentOpener['viewing']>(null);
  const [error, setError] = useState<string | null>(null);
  const download = useCallback(async (attachment: OpenableAttachment) => {
    const path = downloadPathOf(attachment);
    if (!path) { setError(`${attachment.name} has no download.`); return; }
    const token = gateway?.authToken;
    const res = await fetch(path, { credentials: 'include', ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}) }).catch(() => null);
    if (!res || !res.ok) { setError(refusalOf(res?.status ?? 0, attachment.name)); return; }
    setError(null);
    const href = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = href; link.download = attachment.name; link.rel = 'noopener';
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
  }, [gateway]);
  const open = useCallback((attachment: OpenableAttachment, messageId: string | null = null) => {
    setError(null);
    if (isImageAttachment(attachment)) setViewing({ attachment, messageId });
    else void download(attachment);
  }, [download]);
  return { viewing, error, open, download, close: useCallback(() => setViewing(null), []), dismissError: useCallback(() => setError(null), []) };
}

/** The library viewer's props for this opener (ui-components `AttachmentImageViewer`, 2.559.0): the image, its source, the refusal and the actions. */
export function attachmentViewerProps(opener: AttachmentOpener, src: string | null | undefined) {
  const { viewing, error } = opener;
  return {
    image: viewing ? { name: viewing.attachment.name, messageId: viewing.messageId } : null,
    src: src ?? null,
    error: error ?? null,
    onDismissError: opener.dismissError,
    onClose: opener.close,
    ...(viewing ? { onDownload: () => { void opener.download(viewing.attachment); } } : {}),
  };
}

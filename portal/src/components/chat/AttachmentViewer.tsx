// The in-page viewer for a shared image (S-3, CM-23): the picture shown whole
// in the conversation's layout, under its header, with Download, Go to the
// message and Close. Not a modal: the thread stays where it is beneath it.
import { Button, Inline, InlineAlert, Stack, SubjectHero } from '@connorhoehn/ui-components/shared';
import type { AttachmentOpener } from '../../hooks/useAttachmentOpener';

export function AttachmentViewer({ opener, src, onGoToMessage }: {
  opener: AttachmentOpener;
  /** The image's displayable source (the download route is authenticated). */
  src: string | null | undefined;
  onGoToMessage?: (messageId: string) => void;
}) {
  const { viewing, error } = opener;
  if (!viewing && !error) return null;
  return (
    <Stack gap="sm" className="py-2" data-testid="attachment-viewer">
      {error && <InlineAlert tone="warning" onDismiss={opener.dismissError} data-testid="attachment-refused">{error}</InlineAlert>}
      {viewing && (
        <SubjectHero aspect="wide" className="w-full max-w-2xl" data-testid="attachment-viewer-image"
          content={src ? { kind: 'image', src, alt: viewing.attachment.name, label: viewing.attachment.name } : { kind: 'placeholder', text: `Loading ${viewing.attachment.name}…`, label: viewing.attachment.name }}
          actions={
            <Inline gap="sm">
              <Button size="sm" variant="secondary" onClick={() => { void opener.download(viewing.attachment); }} data-testid="attachment-viewer-download">Download</Button>
              {viewing.messageId && onGoToMessage && <Button size="sm" variant="ghost" onClick={() => { onGoToMessage(viewing.messageId!); opener.close(); }}>Go to the message</Button>}
              <Button size="sm" variant="ghost" onClick={opener.close} data-testid="attachment-viewer-close">Close</Button>
            </Inline>
          } />
      )}
    </Stack>
  );
}

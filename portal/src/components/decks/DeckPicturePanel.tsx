// The picture of the selected slide (ledger K-1): shown under the toolbar when
// the slide uses a picture layout. The file goes to the deck's own asset store
// (the deck's write rule, PNG or JPEG up to 5 MB, metadata stripped there); the
// slide then names it by asset id as an unsaved edit, the preview draws it, and
// Save keeps it. Nothing is ever at a public address: the server draws the
// picture into the slide images and reads it only for people who can open the deck.

import { useState } from 'react';
import { FileUploadDrop, InlineAlert, Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { uploadDeckImage, type DeckTenantId } from './deckApi';

export const DECK_PICTURE_MAX_BYTES = 5 * 1024 * 1024;

export interface DeckPicturePanelProps {
  tenant: DeckTenantId;
  deckId: string;
  slide: { id: string; index: number; title: string; hasPicture: boolean };
  /** The uploaded picture's asset id, to set on the slide as an unsaved edit. */
  onPicture: (slideId: string, assetId: string) => void;
  testIdPrefix: string;
}

export function DeckPicturePanel({ tenant, deckId, slide, onPicture, testIdPrefix }: DeckPicturePanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const out = await uploadDeckImage(tenant, deckId, file);
      onPicture(slide.id, out.assetId);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'The picture could not be uploaded.');
    } finally { setBusy(false); }
  };
  return (
    <Stack gap="xs" data-testid={`${testIdPrefix}-picture-panel`}>
      <Inline gap="sm" align="center" justify="between">
        <T size="sm" weight="medium">Picture for slide {slide.index + 1}{slide.title ? `: ${slide.title}` : ''}</T>
        {busy && <T size="xs" tone="secondary">Uploading…</T>}
      </Inline>
      <FileUploadDrop compact accept="image/png,image/jpeg" maxSize={DECK_PICTURE_MAX_BYTES} disabled={busy}
        label={slide.hasPicture ? 'Replace the picture' : 'Add a picture'} hint="PNG or JPEG, up to 5 MB. Only people who can open this deck see it."
        onFiles={files => { void upload(files[0]); }} onError={setError}
        data-testid={`${testIdPrefix}-picture-upload`} inputTestId={`${testIdPrefix}-picture-input`} />
      {error && <InlineAlert tone="error">{error}</InlineAlert>}
    </Stack>
  );
}

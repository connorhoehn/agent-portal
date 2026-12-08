// The private card a tenant `/deck` leaves in the requester's own thread (an
// initiative Discussion, a pipelines run thread): the same card shape as
// Social's `/deck` (pages/social/decks/SocialDeckCard) — slides to look at in
// the library's PresentationView, then Open / Revise… / Post to conversation.
// A plain `/deck` arrives as a draft (CO-6): the slides of a dry run, nothing
// stored, with Save deck; saving turns the card into the stored deck's card.
// `--save` arrives already stored. Revise… opens the deck page, whose composer
// revises it. Nothing reaches the thread until "Post to conversation" is pressed.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { PresentationView, svgDataUri, type PresentationRevision } from '@connorhoehn/ui-components/doc-editor';
import { Button, Card, InlineAlert, Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { ImageThumbnail } from '@connorhoehn/ui-components';
import type { DeckPreviewResult } from '../decks/deckApi';
import { tenantDeckAdapterOf, type TenantDeckDraft } from './tenantDeck';
import { chatDeckWarnings } from './deckWarnings';

export interface TenantDeckCardProps {
  /** The stored deck; absent while the card holds an unsaved draft. */
  deckId?: string | null;
  /** A dry run's slides, shown until Save deck stores them. */
  draft?: TenantDeckDraft | null;
  /** A held draft to read back (the card after a reload brings it from the server); ignored when `draft` is given. */
  previewId?: string | null;
  channel: string;
  instruction: string;
  /** How Nova's prose was used, when it was asked for. */
  notice?: string | null;
  /** Sends the confirmed message into the thread. Rejects when delivery fails. */
  onPost: (message: { channel: string; text: string; metadata: Record<string, unknown> }) => Promise<void>;
  onDismiss: () => void;
  bare?: boolean;
}

interface Loaded { title: string; slides: DeckPreviewResult['slides']; warnings: string[]; postWithheld: string | null }

export default function TenantDeckCard({ deckId: storedId = null, draft: givenDraft = null, previewId = null, channel, instruction, notice = null, onPost, onDismiss, bare = false }: TenantDeckCardProps) {
  const navigate = useNavigate();
  const adapter = useMemo(() => tenantDeckAdapterOf(channel), [channel]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState(false);
  const [slideIndex, setSlideIndex] = useState(1);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [heldDraft, setHeldDraft] = useState<TenantDeckDraft | null>(null);
  const draft = givenDraft ?? heldDraft;
  useEffect(() => {
    if (!adapter || givenDraft || !previewId) return;
    let live = true;
    adapter.readDraft(previewId).then(d => { if (live) setHeldDraft(d); }, (cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : 'The preview could not be read.'); });
    return () => { live = false; };
  }, [adapter, givenDraft, previewId]);
  const deckId = storedId ?? savedId;
  const unsaved = !deckId && !!draft;

  useEffect(() => {
    if (!adapter || !deckId) return;
    let live = true;
    void (async () => {
      try {
        const detail = await adapter.detail(deckId);
        if (!detail.activeRevisionId) throw new Error('The deck has no version yet.');
        const spec = await adapter.spec(deckId, detail.activeRevisionId);
        const rendered = await adapter.preview(deckId, spec);
        if (live) setLoaded({ title: detail.title, slides: rendered.slides, warnings: rendered.warnings, postWithheld: adapter.postWithheld(detail) });
      } catch (cause) { if (live) setError(cause instanceof Error ? cause.message : 'The deck could not be read.'); }
    })();
    return () => { live = false; };
  }, [adapter, deckId]);

  // A draft draws its own slides until it is saved; the stored deck's are read back from the server.
  const shown: Loaded | null = loaded ?? (unsaved && draft ? {
    title: draft.title, slides: draft.slides, warnings: draft.warnings,
    postWithheld: adapter?.postWithheld({ includesBudget: !!draft.includesBudget }) ?? null,
  } : null);
  const revision = useMemo<PresentationRevision | null>(() => (shown?.slides.length ? {
    id: 'built', label: 'Current',
    slides: shown.slides.map((slide, i) => ({
      id: slide.id, index: i + 1, title: slide.title ?? slide.id,
      preview: <ImageThumbnail src={svgDataUri(slide.svg) ?? ''} alt={`Slide ${i + 1}: ${slide.title ?? slide.id}`} size="lg" aspectRatio="video" className="w-full"
        data-testid={`tenant-deck-slide-${slide.id}`} />,
    })),
  } : null), [shown]);

  if (!adapter) return null;
  const postReason = unsaved ? null : loaded?.postWithheld ?? null;
  const save = async (): Promise<void> => {
    if (!draft) return;
    setBusy(true); setError(null);
    try { setSavedId((await adapter.save(draft.previewId)).deckId); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The deck could not be saved.'); }
    finally { setBusy(false); }
  };
  const post = async (): Promise<void> => {
    if (!loaded || !deckId) return;
    setBusy(true); setError(null);
    try {
      await onPost({ channel, text: `${loaded.title} — ${adapter.noun}: ${window.location.origin}${adapter.page(deckId)}`, metadata: {} });
      setPosted(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The deck could not be posted.'); }
    finally { setBusy(false); }
  };

  const content = (
    <Stack gap="sm">
      <T size="xs" tone="secondary" wrap data-testid="tenant-deck-instruction">{instruction}</T>
      {!shown && !error && <T size="sm" tone="secondary" data-testid="tenant-deck-loading">Loading the {adapter.noun}…</T>}
      {error && <InlineAlert tone="error" data-testid="tenant-deck-error">{error}</InlineAlert>}
      {notice && <InlineAlert tone="info" data-testid="tenant-deck-narrative">{notice}</InlineAlert>}
      {chatDeckWarnings(shown?.warnings ?? []).map(warning => <InlineAlert key={warning} tone="warning">{warning}</InlineAlert>)}
      {revision && shown && (
        <PresentationView title={shown.title} subtitle={unsaved ? `Unsaved ${adapter.noun} — only you can see it` : `Saved ${adapter.noun}`} revisions={[revision]} revisionId={revision.id}
          onRevisionChange={() => undefined} slideIndex={slideIndex} onSlideChange={setSlideIndex} maxSlideWidth={560} data-testid="tenant-deck-view" />
      )}
      {postReason && <T size="xs" tone="secondary" wrap data-testid="tenant-deck-post-withheld">{postReason}</T>}
      <Inline gap="sm" align="center">
        {unsaved ? (
          <Button variant="primary" size="sm" disabled={busy} onClick={() => { void save(); }} data-testid="tenant-deck-save">Save deck</Button>
        ) : deckId ? (
          <>
            <Button variant="secondary" size="sm" onClick={() => navigate(adapter.page(deckId))} data-testid="tenant-deck-open">Open deck</Button>
            <Button variant="secondary" size="sm" onClick={() => navigate(adapter.page(deckId))} data-testid="tenant-deck-revise">Revise…</Button>
            {loaded && !posted && !postReason && (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => { void post(); }} data-testid="tenant-deck-post">Post to conversation</Button>
            )}
          </>
        ) : null}
        {posted && <T size="sm" tone="secondary" data-testid="tenant-deck-posted">Posted to the conversation.</T>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={onDismiss} data-testid="tenant-deck-dismiss">{unsaved ? 'Discard' : 'Dismiss'}</Button>
      </Inline>
    </Stack>
  );
  return bare ? <Stack gap="none" data-testid="tenant-deck-card">{content}</Stack> : <Card padding="sm" data-testid="tenant-deck-card">{content}</Card>;
}

// A tenant `/deck` previews before it stores (ledger CO-6, audit AG-26): the
// initiative status deck and the run report deck are built once as a dry run,
// held here for the requester alone, and stored only when they press Save deck
// with the preview's id. The held build is what gets saved, so Save never asks
// the drafter again (no second spend, no different slides from the ones seen).
//
// Process memory, bounded and short-lived: a preview older than thirty minutes,
// or one pushed out by newer ones, reads as expired and the person runs /deck
// again. A held preview is the requester's own: another person's id, another
// subject or another tenant reads as missing. Once saved, the id answers with
// the deck it made, so a double click stores one deck.

import { randomUUID } from 'node:crypto';
import type { DeckSpec } from '@connorhoehn/realtime-modules/deck';
import type { NarrativeOutcome } from './deck-shared/index.js';

export type TenantDeckPreviewTenant = 'orgiq' | 'pipelines';

/** What a dry run built: everything the store needs, nothing stored. */
export interface HeldDeckBuild {
  spec: DeckSpec;
  summary: string;
  label: string;
  outcome: NarrativeOutcome;
  /** Initiative decks: whether budget figures were read into it (the caller's tier at build time). */
  includesBudget?: boolean;
  /** Initiative decks: the resolved brief, echoed back on save. */
  brief?: unknown;
}

interface Held {
  tenant: TenantDeckPreviewTenant; subjectId: string; sub: string | null;
  build: HeldDeckBuild; expiresAt: number;
  saved: { deckId: string; revisionId: string } | null;
}

export const DECK_PREVIEW_TTL_MS = 30 * 60_000;
const MAX_HELD = 200;
const held = new Map<string, Held>();
const PREVIEW_ID = /^dpv-[0-9a-f-]{36}$/;

export const isDeckPreviewId = (v: unknown): v is string => typeof v === 'string' && PREVIEW_ID.test(v);

function sweep(now: number): void {
  for (const [id, h] of held) if (h.expiresAt <= now) held.delete(id);
  while (held.size >= MAX_HELD) held.delete(held.keys().next().value as string);
}

/** Holds a dry run for its requester; returns the id Save deck sends back. */
export function holdDeckPreview(tenant: TenantDeckPreviewTenant, subjectId: string, sub: string | null, build: HeldDeckBuild, now = Date.now()): string {
  sweep(now);
  const id = `dpv-${randomUUID()}`;
  held.set(id, { tenant, subjectId, sub, build, expiresAt: now + DECK_PREVIEW_TTL_MS, saved: null });
  return id;
}

/** The held preview, if it is this requester's for this subject and has not expired. */
export function heldDeckPreview(
  tenant: TenantDeckPreviewTenant, subjectId: string, sub: string | null, previewId: string, now = Date.now(),
): { build: HeldDeckBuild; saved: { deckId: string; revisionId: string } | null } | null {
  const h = held.get(previewId);
  if (!h || h.tenant !== tenant || h.subjectId !== subjectId || h.sub !== sub) return null;
  if (h.expiresAt <= now) { held.delete(previewId); return null; }
  return { build: h.build, saved: h.saved };
}

/** Marks a held preview saved, so a repeated Save answers with the same deck. */
export function markDeckPreviewSaved(previewId: string, saved: { deckId: string; revisionId: string }): void {
  const h = held.get(previewId);
  if (h) h.saved = saved;
}

/** Tests only. */
export function clearDeckPreviews(): void { held.clear(); }

export const DECK_PREVIEW_EXPIRED = 'This preview has expired. Run /deck again to build a fresh one.';

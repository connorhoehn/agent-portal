// A tenant `/deck` previews before it stores (ledger CO-6, audit AG-26): the
// initiative status deck and the run report deck are built once as a dry run,
// held here for the requester alone, and stored only when they press Save deck
// with the preview's id. The held build is what gets saved, so Save never asks
// the drafter again (no second spend, no different slides from the ones seen).
//
// Durable since K-1's leftovers (8 December): a held preview is a completed
// flow run of kind `<tenant>.deck-preview` (lib/flow-runs, the store Social's
// `/deck --preview` runs use), scoped to the thread's channel, so a reload or a
// middleware restart brings the private card back (`GET /agent/recent` lists
// it; the card reads its slides back through `readHeldDeckPreview`). A preview
// older than thirty minutes reads as expired and the person runs /deck again.
// A held preview is the requester's own: another person's id, another subject
// or another tenant reads as missing. Once saved, the id answers with the deck
// it made, so a double click stores one deck.

import { flowRunStore, nodeId, type FlowRunRow } from './flow-runs/index.js';
import { clock } from '../mock/core/index.js';
import type { DeckSpec } from '@connorhoehn/realtime-modules/deck';
import type { NarrativeOutcome } from './deck-shared/index.js';
export type TenantDeckPreviewTenant = 'orgiq' | 'pipelines' | 'assessment';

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

export const DECK_PREVIEW_TTL_MS = 30 * 60_000;
const PREVIEW_ID = /^dpv-[0-9a-f-]{36}$/;

export const isDeckPreviewId = (v: unknown): v is string => typeof v === 'string' && PREVIEW_ID.test(v);

/** The flow-run kind a tenant's held previews are stored as. */
export const deckPreviewKind = (tenant: TenantDeckPreviewTenant): string => `${tenant}.deck-preview`;

/** The thread a tenant `/deck` runs in, which scopes its held preview (the portal's tenantDeck.ts channels). */
export function deckPreviewChannel(tenant: TenantDeckPreviewTenant, subjectId: string): string {
  return tenant === 'orgiq' ? `orgiq:initiative:${subjectId}` : tenant === 'pipelines' ? `pipelines:run:${subjectId}` : `assessment:team:${subjectId}`;
}

interface HeldResult { subjectId: string; build: HeldDeckBuild }

/** Holds a dry run for its requester; returns the id Save deck sends back. */
export async function holdDeckPreview(tenant: TenantDeckPreviewTenant, subjectId: string, sub: string | null, build: HeldDeckBuild): Promise<string> {
  const kind = deckPreviewKind(tenant);
  await flowRunStore.prune(kind, DECK_PREVIEW_TTL_MS);
  const row = await flowRunStore.create({
    tenant, kind, requestedBy: sub ?? '', scope: deckPreviewChannel(tenant, subjectId), idPrefix: 'dpv',
    input: { title: build.spec.title },
  });
  // Nothing executes a preview: it is claimed and finished at once, so the dispatcher never sees it queued for long.
  const claimed = await flowRunStore.claim({ kinds: [kind], owner: nodeId, leaseMs: 60_000, id: row.id });
  if (!claimed || !(await flowRunStore.finish(row.id, nodeId, { status: 'completed', result: { subjectId, build } satisfies HeldResult }))) {
    throw new Error('the preview could not be held');
  }
  return row.id;
}

/** The held preview, if it is this requester's for this subject and has not expired. */
export async function heldDeckPreview(
  tenant: TenantDeckPreviewTenant, subjectId: string, sub: string | null, previewId: string,
): Promise<{ build: HeldDeckBuild; saved: { deckId: string; revisionId: string } | null } | null> {
  if (!isDeckPreviewId(previewId)) return null;
  const row: FlowRunRow | null = await flowRunStore.getFor(tenant, sub ?? '', previewId);
  if (!row || row.kind !== deckPreviewKind(tenant) || row.status !== 'completed') return null;
  const held = row.result as HeldResult | null;
  if (!held || held.subjectId !== subjectId || !held.build) return null;
  const deckId = row.meta['deckId'];
  const revisionId = row.meta['savedRevision'];
  const saved = typeof deckId === 'string' && typeof revisionId === 'string' ? { deckId, revisionId } : null;
  if (!saved && clock.now().getTime() - Date.parse(row.createdAt) > DECK_PREVIEW_TTL_MS) return null;
  return { build: held.build, saved };
}

/** Marks a held preview saved, so a repeated Save answers with the same deck and a reload no longer brings its card back. */
export async function markDeckPreviewSaved(previewId: string, sub: string | null, saved: { deckId: string; revisionId: string }): Promise<void> {
  await flowRunStore.setMetaOnce(previewId, sub ?? '', 'savedRevision', saved.revisionId);
  await flowRunStore.setMetaOnce(previewId, sub ?? '', 'deckId', saved.deckId);
}

export const DECK_PREVIEW_EXPIRED = 'This preview has expired. Run /deck again to build a fresh one.';

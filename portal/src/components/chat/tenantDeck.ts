// `/deck` in the tenants' own discussions: an orgiq initiative's Discussion
// builds the initiative status deck (slice 6, /api/initiative-decks) and a
// pipelines run's thread builds the run report deck (slice 3, /api/pipelines).
// Social's `/deck` is its own flow run (pages/social/decks); these tenants build
// synchronously through the deck routes the pages already use. As in Social,
// Enter stores nothing (CO-6): the command asks the create route for a dry run
// (`dryRun`, the slides drawn, held server-side for the requester) and leaves a
// private card with the slides and Save deck; Save sends the preview's id back
// and the build that was seen is stored. `--save` stores at once.
//
// One write rule (deckWriteAuthority, mirrored by DECK_WRITE_ACTION): whoever
// may run the tenant's agent builds. A reader's `/deck` is refused with the
// reason. Budget figures stay the server's tier decision: the portal never asks
// for them, and a deck that carries them is never posted into a thread.
//
// Pure: no React, so node:test covers the routing.

import type { ChatCommand } from '@connorhoehn/ui-components/social';
import { parseDeckText } from '@connorhoehn/ui-components/doc-editor';
import { DECK_WRITE_ACTION, deckCall, deckPost, type NarrativeOutcome, type DeckSpec, type DeckPreviewResult, type DeckDetailCore, type DeckTenantId } from '../decks/deckApi.ts';
import {
  createInitiativeDeck, getInitiativeDeck, getInitiativeDeckSpec, initiativeDeckPaths, narrativeNotice as initiativeNotice, previewInitiativeDeck,
  shareWithheldReason, type InitiativeDeckDetail,
} from '../../pages/projects/decks/initiativeDecksApi.ts';
import {
  createRunDeck, getRunDeck, getRunDeckSpec, narrativeNotice as runNotice, previewRunDeck, runDeckPaths,
} from '../../pages/pipelines/decks/pipelineDecksApi.ts';
import { ASSISTANT_NAME } from '../../lib/assistantName.ts';
import { deckPaths as reviewDeckPaths, getDeck as getReviewDeck, getRevisionSpec as getReviewDeckSpec, previewDeck as previewReviewDeck } from '../../pages/assessment/decks/decksApi.ts';

export const TENANT_DECK_PIPELINE_ID = 'tenant-deck';

export interface TenantDeckAdapter {
  tenant: Extract<DeckTenantId, 'orgiq' | 'pipelines' | 'assessment'>;
  /** What the deck is called in copy. */
  noun: string;
  /** The Cedar action that builds it (DECK_WRITE_ACTION). */
  action: string;
  targetId: string;
  create(input: { title?: string; narrative: boolean }): Promise<{ deckId: string; notice: string | null }>;
  /** Builds and draws the deck, storing nothing; the server holds it for `save`. */
  dryRun(input: { title?: string; narrative: boolean }): Promise<TenantDeckDraft & { notice: string | null }>;
  /** Stores the held dry run as it was seen; a repeat answers with the same deck. */
  save(previewId: string): Promise<{ deckId: string }>;
  /** The held dry run drawn again (its card after a reload); rejects once saved or expired. */
  readDraft(previewId: string): Promise<TenantDeckDraft>;
  detail(deckId: string): Promise<DeckDetailCore & { includesBudget?: boolean }>;
  spec(deckId: string, revisionId: string): Promise<DeckSpec>;
  preview(deckId: string, spec: DeckSpec): Promise<DeckPreviewResult>;
  page(deckId: string): string;
  /** Why the deck cannot be posted into the thread, or null. */
  postWithheld(detail: { includesBudget?: boolean }): string | null;
}

/** A dry run's slides, held by the server under `previewId` until Save deck. */
export interface TenantDeckDraft {
  previewId: string; title: string; slides: DeckPreviewResult['slides']; warnings: string[];
  /** Initiative decks: budget figures were read into it, so it can never be posted into the thread. */
  includesBudget?: boolean;
}
type DryRunOut = TenantDeckDraft & { narrative?: NarrativeOutcome };

// A run id may itself contain a colon (`agent-run:<uuid>`), so the id is the rest of the channel.
const INITIATIVE = /^orgiq:initiative:([^:]+)$/;
const RUN = /^pipelines:run:(.+)$/;
const TEAM = /^assessment:team:([^:]+)$/;

const draftOf = (out: DryRunOut): TenantDeckDraft => ({
  previewId: out.previewId, title: out.title, slides: out.slides ?? [], warnings: out.warnings ?? [],
  ...(out.includesBudget ? { includesBudget: true } : {}),
});

/** The tenant deck a conversation channel builds, or null (work items, definitions, huddles, Social: no `/deck` here). */
export function tenantDeckAdapterOf(channel: string | null): TenantDeckAdapter | null {
  const initiative = channel ? INITIATIVE.exec(channel)?.[1] : undefined;
  if (initiative) {
    return {
      tenant: 'orgiq', noun: 'status deck', action: DECK_WRITE_ACTION.orgiq, targetId: initiative,
      async create(input) {
        const out = await createInitiativeDeck(initiative, { ...(input.title ? { title: input.title } : {}), ...(input.narrative ? { narrative: true } : {}) });
        return { deckId: out.deckId, notice: initiativeNotice(out.narrative) };
      },
      async dryRun(input) {
        const out = await deckPost<DryRunOut>(initiativeDeckPaths.create(initiative), { dryRun: true, ...(input.title ? { title: input.title } : {}), ...(input.narrative ? { narrative: true } : {}) });
        return { ...draftOf(out), notice: initiativeNotice(out.narrative) };
      },
      save: previewId => deckPost<{ deckId: string }>(initiativeDeckPaths.create(initiative), { previewId }),
      readDraft: async previewId => draftOf(await deckCall<DryRunOut>(`${initiativeDeckPaths.create(initiative)}/previews/${encodeURIComponent(previewId)}`)),
      detail: deckId => getInitiativeDeck(deckId) as Promise<InitiativeDeckDetail>,
      spec: getInitiativeDeckSpec, preview: previewInitiativeDeck, page: initiativeDeckPaths.page,
      postWithheld: detail => shareWithheldReason({ includesBudget: !!detail.includesBudget }),
    };
  }
  const run = channel ? RUN.exec(channel)?.[1] : undefined;
  if (run) {
    return {
      tenant: 'pipelines', noun: 'run report deck', action: DECK_WRITE_ACTION.pipelines, targetId: run,
      async create(input) {
        const out = await createRunDeck(run, { ...(input.title ? { title: input.title } : {}), ...(input.narrative ? { narrative: true } : {}) });
        return { deckId: out.deckId, notice: runNotice(out.narrative) };
      },
      async dryRun(input) {
        const out = await deckPost<DryRunOut>(runDeckPaths.create(run), { dryRun: true, ...(input.title ? { title: input.title } : {}), ...(input.narrative ? { narrative: true } : {}) });
        return { ...draftOf(out), notice: runNotice(out.narrative) };
      },
      save: previewId => deckPost<{ deckId: string }>(runDeckPaths.create(run), { previewId }),
      readDraft: async previewId => draftOf(await deckCall<DryRunOut>(`${runDeckPaths.create(run)}/previews/${encodeURIComponent(previewId)}`)),
      detail: getRunDeck, spec: getRunDeckSpec, preview: previewRunDeck, page: runDeckPaths.page,
      postWithheld: () => null,
    };
  }
  // Assessment's team page (K-1): the review deck previews first too. Its page draws the private card in its own
  // layout (DimensionMasterDetail), not in a chat thread; the adapter is the same.
  const team = channel ? TEAM.exec(channel)?.[1] : undefined;
  if (team) {
    const create = reviewDeckPaths.teamDecks(team);
    return {
      tenant: 'assessment', noun: 'review deck', action: DECK_WRITE_ACTION.assessment, targetId: team,
      async create(input) {
        const out = await deckPost<{ deckId: string }>(create, input.title ? { title: input.title } : {});
        return { deckId: out.deckId, notice: null };
      },
      async dryRun(input) {
        const out = await deckPost<DryRunOut>(create, { dryRun: true, ...(input.title ? { title: input.title } : {}) });
        return { ...draftOf(out), notice: reviewNotice(out.narrative) };
      },
      save: previewId => deckPost<{ deckId: string }>(create, { previewId }),
      readDraft: async previewId => draftOf(await deckCall<DryRunOut>(`${create}/previews/${encodeURIComponent(previewId)}`)),
      detail: deckId => getReviewDeck(deckId), spec: getReviewDeckSpec, preview: previewReviewDeck,
      page: deckId => `/assessment/decks/${encodeURIComponent(deckId)}`,
      postWithheld: () => null,
    };
  }
  return null;
}

/** The review deck's dry run always asks for prose; say so only when it could not be used. */
function reviewNotice(narrative: NarrativeOutcome | undefined): string | null {
  if (!narrative || narrative.status !== 'unavailable') return null;
  return `${ASSISTANT_NAME} could not write the prose this time, so the slides keep the scorecard's own words.`;
}

/** `save`: `--save` stores at once; otherwise the command previews (`--preview` is the default, still accepted). */
export interface TenantDeckRequest { title?: string; preview: boolean; save: boolean }

/**
 * The library grammar, as far as these tenants take it: the prompt becomes the
 * title (`#page` tokens name pages only Social cites, so they are dropped), and
 * `--from` is refused (these decks read the record, not a transcript).
 * Returns the refusal as a string.
 */
export function parseTenantDeckText(argumentText: string): TenantDeckRequest | string {
  const words = argumentText.split(/\s+/);
  const save = words.some(w => w.toLowerCase() === '--save');
  const parsed = parseDeckText(words.filter(w => w.toLowerCase() !== '--save').join(' '));
  if (parsed.from) return '/deck here builds from the record, so --from does not apply. Remove it and try again.';
  const title = parsed.prompt.split(/\s+/).filter(word => word && !word.startsWith('#')).join(' ').trim();
  return { ...(title ? { title } : {}), preview: !save, save };
}

/** Why a reader may not build, or null. */
export const deckRefusal = (adapter: TenantDeckAdapter): string =>
  adapter.tenant === 'assessment' ? 'Your role cannot build a review deck. Someone who can run the assessment agent can.'
    : `Your role cannot build ${adapter.tenant === 'orgiq' ? 'an initiative status deck' : 'a run report deck'}. ${adapter.tenant === 'orgiq' ? 'An SME or program owner can' : 'Someone who can run pipelines can'}.`;

/** The tenant `/deck`. `ctx.deckWriter` is the hook's reading of the capability (presentation only: the server decides again). */
export const tenantDeckCommand: ChatCommand = {
  trigger: '/deck',
  label: 'Build a deck from this record',
  hint: '<title> · --save',
  description: `Builds the deck from the record behind this page. Counts and figures come from the record; ${ASSISTANT_NAME} only writes prose. You see the slides first; nothing is saved until you press Save deck (add --save to store it at once). The card is private until you post it.`,
  scope: 'always',
  async run(ctx) {
    const adapter = tenantDeckAdapterOf(ctx.channel);
    if (!adapter) throw new Error('/deck is not available in this conversation.');
    if ((ctx as { deckWriter?: boolean }).deckWriter === false) throw new Error(deckRefusal(adapter));
    const request = parseTenantDeckText(ctx.argumentText);
    if (typeof request === 'string') throw new Error(request);
    const input = { ...(request.title ? { title: request.title } : {}), narrative: true };
    if (request.save) {
      const built = await adapter.create(input);
      return { kind: 'run', runId: built.deckId, pipelineId: TENANT_DECK_PIPELINE_ID, card: { notice: built.notice },
        echo: ctx.text.trim() || '/deck', visibility: 'private' };
    }
    const { notice, ...draft } = await adapter.dryRun(input);
    return { kind: 'run', runId: draft.previewId, pipelineId: TENANT_DECK_PIPELINE_ID, card: { notice, draft },
      echo: ctx.text.trim() || '/deck', visibility: 'private' };
  },
};

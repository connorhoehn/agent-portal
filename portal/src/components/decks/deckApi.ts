// The deck API client every tenant shares (assessment review decks, orgiq
// initiative decks, pipeline run decks, social /deck decks). The wire shapes
// and the routes are the same four times over; only the base path, the list
// filter and the create/revise routes differ, so a tenant file is now a
// `makeDeckApi({ base, ... })` call plus its own extras.
//
// Deliberately free of runtime imports so `node --test` can load it: the spec
// type comes from the library as a type-only import.

import type { DeckSpec } from '@connorhoehn/ui-components/doc-editor';
import { plainDeckRefusal } from './deckRefusal.ts';
import { ASSISTANT_NAME } from '../../lib/assistantName.ts';

export type { DeckSpec };

export interface DeckRevisionInfo {
  id: string;
  label: string;
  createdAt: string;
  /** The run that wrote it, or a person's id/name for a hand save. */
  producedBy: string;
  /** An archived version whose metadata survived but whose body did not. */
  specAvailable?: false;
  unavailabilityReason?: string;
}

/** pendingRun / lastRun on the deck detail: the run's state as the server last saw it. */
export interface DeckRunRef {
  runId: string;
  command: string;
  status: 'running' | 'completed' | 'failed' | string;
  summary: string;
  error: string | null;
}
export type DeckPendingRun = DeckRunRef;

/** The slice of an assessment run record the deck pages read. */
export interface DeckRunState {
  id: string;
  status: 'running' | 'completed' | 'failed' | string;
  summary?: string | null;
  error?: string | null;
  progress?: { phase?: string; detail?: string } | null;
  /** Pipelines revise runs name what they changed; assessment's do not. */
  changedSlideIds?: string[];
}

/** What every tenant's deck detail carries (the tenant adds its subject: teamId, runId, ...). */
export interface DeckDetailCore {
  id: string;
  title: string;
  /** Newest first. */
  revisions: DeckRevisionInfo[];
  activeRevisionId: string | null;
  lockedSlideIds?: string[];
  /** Present only while a generation/revise run for this deck is running. */
  pendingRun?: DeckRunRef | null;
  /** The most recent run whatever its outcome, so a failure can be shown. */
  lastRun?: DeckRunRef | null;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * The answer of a synchronous agent revise (`POST /decks/:id/revise` on orgiq
 * and Social decks): 201 when a revision was written, 200 when the same
 * `requestId` is replayed or the edit changed nothing (`revisionId: null`).
 */
export interface DeckReviseResult {
  revisionId: string | null;
  summary: string;
  changedSlideIds: string[];
  engine: 'agent' | 'fallback' | 'offline';
  replayed: boolean;
  /** Set only when the fallback answered because the spend was refused (ledger P-12). */
  reason?: string;
}

export interface DeckPreviewSlide {
  id: string;
  svg: string;
  title?: string;
  generated?: boolean;
  /** Where each editable field sits, in stage points (960 x 540): the engine's `editableRegions` (realtime-modules 0.154.0). */
  regions?: DeckEditableRegion[];
}

export interface DeckEditableRegion {
  path: string;
  kind: 'text' | 'runs' | 'icon' | 'graphic' | 'chart' | 'image' | 'figure';
  box: { x: number; y: number; w: number; h: number };
  value?: unknown;
}

/** The engine's catalogues for the editor's pickers, served with the layouts (`GET <tenant>/deck-layouts`). */
export interface DeckCatalogueEntry { name: string; label: string; category: string; keywords: readonly string[] }
export interface DeckPickerCatalogues {
  icons?: { items: DeckCatalogueEntry[]; paths: Record<string, readonly string[]> };
  graphics?: { items: DeckCatalogueEntry[] };
}

export interface DeckPreviewResult {
  slides: DeckPreviewSlide[];
  warnings: string[];
  /** The resolved theme's colours, for tinting the graphic picker's artwork (realtime-modules `graphicSvg`). */
  colors?: { background: string; text: string; accent: string; accentInk: string };
}

export interface NarrativeOutcome {
  requested: boolean;
  /** none: not asked · applied: every narrative slide used prose · partial: some kept the template · fallback: all template · unavailable: no agent reachable */
  status: 'none' | 'applied' | 'partial' | 'fallback' | 'unavailable';
  templatedSlideIds: string[];
  reason?: string;
}

/** Any non-2xx. `status` lets a caller branch; `message` is the server's own words. */
export class DeckApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'DeckApiError';
    this.status = status;
  }
}

/**
 * A save or an agent revision named a base revision that is no longer the
 * newest: 409 `{ error, activeRevisionId }`. (A locked-slide 409 has no
 * activeRevisionId and stays a plain DeckApiError.)
 */
export class DeckRevisionConflictError extends DeckApiError {
  activeRevisionId: string | null;
  constructor(message = 'A newer version of this deck exists.', activeRevisionId: string | null = null) {
    super(409, message);
    this.name = 'DeckRevisionConflictError';
    this.activeRevisionId = activeRevisionId;
  }
}

export type Fetch = typeof fetch;

/** The server's `{ error, errors?[], activeRevisionId? }` body, read defensively. */
async function errorBody(res: Response): Promise<{ message: string; activeRevisionId?: string }> {
  let message = res.status === 403 ? 'You do not have permission for this action.' : `HTTP ${res.status}`;
  let activeRevisionId: string | undefined;
  try {
    const body = (await res.json()) as { error?: unknown; errors?: unknown; activeRevisionId?: unknown; message?: unknown; reason?: unknown };
    // The server's sentence, wherever its error shape puts it ({ error }, { error: { message } }, { message }, { reason }).
    const nested = body.error && typeof body.error === 'object' ? (body.error as { message?: unknown }).message : undefined;
    const sentence = [body.error, nested, body.message, body.reason].find((v): v is string => typeof v === 'string' && !!v.trim());
    if (sentence) message = sentence.trim();
    const errors = Array.isArray(body.errors) ? body.errors.filter((e): e is string => typeof e === 'string') : [];
    // The validator's lines ("slides[1].title: required") become "Slide 2 needs a title."; anything else keeps the server's words.
    const plain = plainDeckRefusal(message, errors);
    if (plain !== message) message = plain;
    else if (errors.length > 0) message = `${message}: ${errors.join('; ')}`;
    if (typeof body.activeRevisionId === 'string') activeRevisionId = body.activeRevisionId;
  } catch { /* not JSON */ }
  return { message, ...(activeRevisionId ? { activeRevisionId } : {}) };
}

export async function deckCall<T>(url: string, init: RequestInit = {}, doFetch: Fetch = fetch): Promise<T> {
  const hasBody = init.body !== undefined;
  const res = await doFetch(url, {
    credentials: 'include',
    ...init,
    ...(hasBody ? { headers: { 'Content-Type': 'application/json' } } : {}),
  });
  if (!res.ok) {
    const { message, activeRevisionId } = await errorBody(res);
    if (res.status === 409 && activeRevisionId) throw new DeckRevisionConflictError(message, activeRevisionId);
    throw new DeckApiError(res.status, message);
  }
  return (await res.json()) as T;
}

/** POST; a body of `undefined` sends none. */
export const deckPost = <T>(url: string, body: unknown, signal?: AbortSignal, doFetch?: Fetch): Promise<T> =>
  deckCall<T>(url, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal ? { signal } : {}) }, doFetch);

export type DeckTenantId = 'assessment' | 'pipelines' | 'orgiq' | 'social';

/**
 * THE deck write rule, as the portal reads it (the server's is `deckWriteAuthority`,
 * middleware/src/lib/deck-shared/authority.ts — keep the two tables in step): a deck
 * is writable (build, save, revise, share) by whoever may run the tenant's agent.
 * Social's is the conversation's PostMessage plus current membership, which only the
 * server can see, so its pages also read the deck's `canEdit`.
 */
export const DECK_WRITE_ACTION: Readonly<Record<DeckTenantId, string>> = {
  assessment: 'RunAssessmentAgent',
  pipelines: 'RunPipeline',
  orgiq: 'DispatchAgentRun',
  social: 'PostMessage',
};

/** Whether `can` (useCapabilities) holds the tenant's deck write action. */
export const canWriteDecks = (tenant: DeckTenantId, can: (action: never) => boolean): boolean =>
  (can as (action: string) => boolean)(DECK_WRITE_ACTION[tenant]);

export interface DeckApiConfig {
  /** Which tenant's rule decides `build` / `revise` / save for these decks. */
  tenant: DeckTenantId;
  /** `/api/assessment`, `/api/initiative-decks`, `/api/pipelines`, `/api/chat`. */
  base: string;
  /** Where the deck routes sit under `base`: `/decks`, or '' when `base` is already the decks collection. */
  decksPath: string;
  /** The list route's filter query parameter: `teamId`, `runId`, `projectId`, `channel`. */
  listParam: string;
  /**
   * This tenant's decks answer `POST <deck>/revise` in the request itself (orgiq,
   * Social). Off for assessment and pipelines, whose revise starts a run the page
   * follows. Enabling it adds `paths.revise` and a working `reviseDeck`.
   */
  revise?: boolean;
}

const enc = encodeURIComponent;

/** The routes and calls every tenant has: list, detail, spec, save, preview, file. */
export function makeDeckApi<Detail extends { id: string } = DeckDetailCore>(cfg: DeckApiConfig) {
  const root = `${cfg.base}${cfg.decksPath}`;
  const paths = {
    list: (filter?: string) => `${root}${filter ? `?${cfg.listParam}=${enc(filter)}` : ''}`,
    detail: (deckId: string) => `${root}/${enc(deckId)}`,
    spec: (deckId: string, revisionId: string) => `${root}/${enc(deckId)}/revisions/${enc(revisionId)}/spec`,
    revisions: (deckId: string) => `${root}/${enc(deckId)}/revisions`,
    revise: (deckId: string) => `${root}/${enc(deckId)}/revise`,
    preview: (deckId: string) => `${root}/${enc(deckId)}/preview`,
    file: (deckId: string, revisionId: string) => `${root}/${enc(deckId)}/revisions/${enc(revisionId)}/file`,
  } as const;

  return {
    paths,
    /** The Cedar action the server's deck write rule asks; `can(writeAction)` drives build / save / revise controls. */
    writeAction: DECK_WRITE_ACTION[cfg.tenant],
    getDeck: (deckId: string, signal?: AbortSignal): Promise<Detail> =>
      deckCall(paths.detail(deckId), signal ? { signal } : {}),
    getRevisionSpec: (deckId: string, revisionId: string, signal?: AbortSignal): Promise<DeckSpec> =>
      deckCall(paths.spec(deckId, revisionId), signal ? { signal } : {}),
    /** Person edit. Rejects with `DeckRevisionConflictError` when `baseRevisionId` is stale. */
    saveRevision: (
      deckId: string, spec: DeckSpec, baseRevisionId: string | null, opts: { lockedSlideIds?: string[]; label?: string } = {},
    ): Promise<DeckRevisionInfo> => deckPost(paths.revisions(deckId), { spec, baseRevisionId, ...opts }),
    previewDeck: (deckId: string, spec: DeckSpec, signal?: AbortSignal): Promise<DeckPreviewResult> =>
      deckPost(paths.preview(deckId), { spec }, signal),
    /**
     * Instruct the agent on one slide (or the deck): one new active revision on
     * `baseRevisionId`. Rejects with `DeckRevisionConflictError` when the base is
     * stale. `requestId` makes a retry of the same request a replay, not a second edit.
     */
    /** Deletes a deck the reader built (K-1; the server refuses anyone else); its versions and pictures go with it. */
    deleteDeck: async (deckId: string, doFetch: Fetch = fetch): Promise<void> => {
      const res = await doFetch(paths.detail(deckId), { method: 'DELETE', credentials: 'include' });
      if (res.ok) return;
      const fallback = res.status === 403 ? 'Only the person who built this deck can delete it.' : 'The deck could not be deleted.';
      const { message } = await errorBody(res);
      throw new DeckApiError(res.status, message && !/^HTTP \d+$/.test(message) ? message : fallback);
    },
    reviseDeck: (
      deckId: string, input: { instruction: string; slideId?: string; baseRevisionId: string; requestId?: string },
    ): Promise<DeckReviseResult> => cfg.revise
      ? deckPost(paths.revise(deckId), input)
      : Promise.reject(new DeckApiError(404, 'The agent cannot revise these decks.')),
  };
}

/** How a narrative outcome reads; each key overrides the default sentence of that status. */
export interface NarrativeWording {
  /** A run that always asks for prose has no `requested` flag to check. Default true: nothing is said unless it was asked for. */
  requireRequested: boolean;
  applied: string;
  partial: (templated: number) => string;
  fallback: string;
  unavailable: (reason: string | undefined) => string;
}

/** One sentence for what the narrative request produced (null when none was asked); `record` names what the quotes are checked against. */
export function makeNarrativeNotice(record: string, wording: Partial<NarrativeWording> = {}): (n: NarrativeOutcome | Omit<NarrativeOutcome, 'requested'> | undefined) => string | null {
  const w: NarrativeWording = {
    requireRequested: true,
    applied: `${ASSISTANT_NAME} wrote the narrative; every claim is quoted from the ${record}.`,
    partial: (t) => `${ASSISTANT_NAME} narrative used on some slides; ${t} kept template text because its quotes did not check out.`,
    fallback: `${ASSISTANT_NAME} narrative did not check out against the ${record}, so template text was used.`,
    unavailable: (reason) => `The narrative agent was not available${reason ? ` (${reason})` : ''}; template text was used.`,
    ...wording,
  };
  return (n) => {
    if (!n || (w.requireRequested && !(n as NarrativeOutcome).requested)) return null;
    switch (n.status) {
      case 'applied': return w.applied;
      case 'partial': return w.partial(n.templatedSlideIds.length);
      case 'fallback': return w.fallback;
      case 'unavailable': return w.unavailable(n.reason);
      default: return null;
    }
  };
}

// ── templates, layouts, chart reports and edit operations (docs/deck-edit-operations.md) ──

/** Each tenant's deck prefix (`<deck>` in the contract): where `/:id/operations` and `/:id/chart-reports` sit. */
export const DECK_ROOTS: Readonly<Record<DeckTenantId, string>> = {
  orgiq: '/api/initiative-decks', assessment: '/api/assessment/decks', pipelines: '/api/pipelines/decks', social: '/api/chat/decks',
};
/** Each tenant's prefix for the template and layout reads (`<tenant>` in the contract). */
export const DECK_TENANT_BASES: Readonly<Record<DeckTenantId, string>> = {
  orgiq: '/api/initiative-decks', assessment: '/api/assessment', pipelines: '/api/pipelines', social: '/api/chat',
};
/** The tenant's own theme, as `SlidesToolbar themes` lists it after the three built-ins (`{ ref: '<tenant>' }`). */
export const DECK_TENANT_THEME_NAMES: Readonly<Record<DeckTenantId, string>> = {
  orgiq: 'Work', assessment: 'Assessment', pipelines: 'Pipelines', social: 'Social',
};

export const deckOpPaths = {
  operations: (tenant: DeckTenantId, deckId: string) => `${DECK_ROOTS[tenant]}/${enc(deckId)}/operations`,
  /** The composer's proposal: checked against the head, never saved (middleware lib/deck-shared/propose.ts). */
  proposal: (tenant: DeckTenantId, deckId: string) => `${DECK_ROOTS[tenant]}/${enc(deckId)}/operations/proposal`,
  chartReports: (tenant: DeckTenantId, deckId: string) => `${DECK_ROOTS[tenant]}/${enc(deckId)}/chart-reports`,
  templates: (tenant: DeckTenantId) => `${DECK_TENANT_BASES[tenant]}/deck-templates`,
  layouts: (tenant: DeckTenantId) => `${DECK_TENANT_BASES[tenant]}/deck-layouts`,
  /** A slide picture (K-1): POST the raw PNG or JPEG; GET `/<assetId>` reads it through the deck's read rule. */
  images: (tenant: DeckTenantId, deckId: string) => `${DECK_ROOTS[tenant]}/${enc(deckId)}/images`,
} as const;

/** What an uploaded picture answers: the id a slide's `image.assetId` names. */
export interface DeckImageUpload { assetId: string; contentType: 'image/png' | 'image/jpeg'; width: number; height: number; bytes: number }

/** Uploads a picture to the deck (the deck's write rule); the slide names it by `assetId` once saved. */
export async function uploadDeckImage(tenant: DeckTenantId, deckId: string, file: File, doFetch: Fetch = fetch): Promise<DeckImageUpload> {
  const res = await doFetch(deckOpPaths.images(tenant, deckId), { method: 'POST', credentials: 'include', headers: { 'Content-Type': file.type }, body: file });
  if (!res.ok) throw new DeckApiError(res.status, (await errorBody(res)).message);
  return (await res.json()) as DeckImageUpload;
}

export interface DeckTemplateSummary {
  id: string; title: string; description: string; audience?: string; slideCount: number; layouts: string[];
  preview: Array<{ id: string; title: string; svg: string }>;
}
export interface DeckLayoutExample { layout: string; useFor: string; capacity?: unknown; example?: { templateId: string; slideId: string; svg: string } | null }
export interface DeckChartReport { id: string; description: string; params: Array<{ name: string; required?: boolean; description?: string }>; money?: boolean }

export type DeckChartKindId = 'bar' | 'line' | 'stacked-bar' | 'pie';
export type DeckOperation =
  | { op: 'add_slide'; layout: string; after?: string; title?: string; ref?: string }
  | { op: 'remove_slide'; slideId: string }
  | { op: 'move_slide'; slideId: string; after?: string; to?: 'start' }
  | { op: 'set_title'; slideId: string; title: string }
  | { op: 'set_theme'; theme: 'product' | 'engineering' | 'plain' | { ref: string } }
  | { op: 'set_chart'; slideId: string; kind: DeckChartKindId; report: { report: string; params?: Record<string, string> } }
  | { op: 'set_style'; style: string }
  | { op: 'change_layout'; slideId: string; layout: string }
  | { op: 'set_decoration'; slideId: string; decoration: 'none' | null | { graphic: string; placement?: string } }
  | { op: 'set_fields'; slideId: string; fields: Record<string, unknown> }
  | { op: 'set_path'; slideId: string; path: string; value: unknown }
  | { op: 'set_emphasis'; slideId: string; target: 'title' | { bullet: number }; from: number; to?: number; emphasis: string | null };

export interface DeckOperationsResult {
  revision: { id: string; label: string; createdAt: string; producedBy: string };
  touchedSlideIds: string[]; findings: unknown[]; summary: string; exampleSourceSlideIds: string[];
}

export const listDeckTemplates = (tenant: DeckTenantId, signal?: AbortSignal): Promise<{ templates: DeckTemplateSummary[] }> =>
  deckCall(deckOpPaths.templates(tenant), signal ? { signal } : {});
export const listDeckLayouts = (tenant: DeckTenantId, signal?: AbortSignal): Promise<{ layouts: DeckLayoutExample[] } & DeckPickerCatalogues> =>
  deckCall(deckOpPaths.layouts(tenant), signal ? { signal } : {});
export const listChartReports = (tenant: DeckTenantId, deckId: string, signal?: AbortSignal): Promise<{ reports: DeckChartReport[] }> =>
  deckCall(deckOpPaths.chartReports(tenant, deckId), signal ? { signal } : {});
/** All or none, on the saved head. A stale base rejects with `DeckRevisionConflictError`; any other refusal with the server's sentence. */
export const applyDeckOperations = (tenant: DeckTenantId, deckId: string, body: { baseRevisionId: string; operations: DeckOperation[]; label?: string }): Promise<DeckOperationsResult> =>
  deckPost(deckOpPaths.operations(tenant, deckId), body);

/** The agent's proposed edit, checked on `baseRevisionId` and not yet saved: Apply sends `operations` unchanged. */
export interface DeckOperationsProposal {
  reply: string;
  baseRevisionId: string;
  operations: DeckOperation[];
  /** One plain line per operation ("Change slide 3 from bullets to kpi"). */
  lines: string[];
  /** A slide would be removed. */
  destructive: boolean;
  touchedSlideIds: string[];
  findings: unknown[];
  /** The validator refused the list: nothing can be applied, and this says why. */
  refusal?: { reason: string; errors?: string[] };
  engine: 'agent' | 'offline' | 'fallback';
  /** Set only when the built-in proposer answered because the spend was refused (ledger P-12): "spend refused: <why>". */
  reason?: string;
}

/** Asks the agent for operations on the saved head; nothing is saved. A stale base rejects with `DeckRevisionConflictError`. */
export const proposeDeckOperations = (tenant: DeckTenantId, deckId: string, body: { baseRevisionId: string; instruction: string; slideId?: string; previous?: { instruction: string; operations: unknown[] } }): Promise<DeckOperationsProposal> =>
  deckPost(deckOpPaths.proposal(tenant, deckId), body);

/** The layout previews `PresentationEditor layoutPreviews` / `LayoutGallery previews` take: layout → SVG source. */
export function layoutPreviewMap(layouts: readonly DeckLayoutExample[]): Record<string, string> {
  return Object.fromEntries(layouts.filter((l) => typeof l.example?.svg === 'string' && l.example.svg).map((l) => [l.layout, l.example!.svg]));
}

/** Whether a report takes a period (its params name one): the panel offers the choice only then. */
export function reportTakesPeriod(r: DeckChartReport): boolean {
  return Array.isArray(r.params) && r.params.some((p) => p?.name === 'period');
}

const REPORT_PERIOD_WORDS: Readonly<Record<string, string>> = { month: 'this month', '7d': 'the last 7 days', '30d': 'the last 30 days' };
/**
 * The title a report gives the slide it fills (middleware lib/deck-shared/reports.ts), or null when only the server
 * knows it (runs by outcome names the initiative). `period` absent is the report's default, this month.
 */
export function reportSlideTitle(reportId: string, period?: string): string | null {
  const words = REPORT_PERIOD_WORDS[period ?? 'month'] ?? REPORT_PERIOD_WORDS['month'];
  if (reportId === 'spend-by-initiative') return `Spend by initiative, ${words}`;
  if (reportId === 'spend-by-model') return `Spend by model, ${words}`;
  if (reportId === 'findings-by-severity') return 'Open findings by severity';
  if (reportId === 'jobs-by-status') return 'Agent jobs by status';
  return null;
}

/** The report panel's line about the title: filling from a report renames the slide (set_chart's rule). */
export function reportTitleNote(currentTitle: string, reportId: string, period?: string): string {
  const next = reportSlideTitle(reportId, period);
  if (next && next === currentTitle) return `The slide keeps its title, "${currentTitle}".`;
  const to = next ? `"${next}"` : "the report's title";
  return currentTitle.trim() ? `The slide's title "${currentTitle}" becomes ${to}.` : `The slide is titled ${to}.`;
}

/** What filling a chart from a report does to the slide's title, as a clause: ", renaming it from "Old" to "New"" ('' when unchanged). */
export function reportRenameClause(currentTitle: string, reportId: string, period?: string): string {
  const next = reportSlideTitle(reportId, period);
  if (next && next === currentTitle) return '';
  const to = next ? `"${next}"` : "the report's title";
  return currentTitle.trim() ? `, renaming it from "${currentTitle.replace(/["“”]/g, "'").slice(0, 80)}" to ${to}` : `, titling it ${to}`;
}

/**
 * The voice (or any caller outside the editor) wrote a revision of an open deck: the editor reloads and opens it.
 * `detail: { deckId, revisionId }` on `window`.
 */
export const DECK_REVISED_EVENT = 'portal:deck-revised';
export function announceDeckRevision(deckId: string, revisionId: string): void {
  const target = globalThis as unknown as { dispatchEvent?: (e: Event) => boolean };
  if (typeof target.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  try { target.dispatchEvent(new CustomEvent(DECK_REVISED_EVENT, { detail: { deckId, revisionId } })); } catch { /* nothing listens */ }
}

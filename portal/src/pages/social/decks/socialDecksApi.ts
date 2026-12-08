// Typed client for Social `/deck`:
// the command's run routes and the saved deck's routes, all under /api/chat
// (middleware routes/social-deck.ts). Pages and hooks never build these URLs
// themselves. Types and the error classes are the assessment deck client's
// (same wire shapes). Pure and fetch-injectable so `node --test` loads it
// without a DOM.

import type { AgentRunStatus, ChatCommand } from '@connorhoehn/ui-components/social';
import { parseDeckText } from '@connorhoehn/ui-components/doc-editor';
import {
  DeckApiError, deckCall, deckPost, makeDeckApi, makeNarrativeNotice,
  type DeckDetailCore, type DeckSpec, type Fetch, type NarrativeOutcome as DeckNarrative,
} from '../../../components/decks/deckApi.ts';
import { ASSISTANT_NAME } from '../../../lib/assistantName.ts';

export type { DeckSpec };

const BASE = '/api/chat';
const api = makeDeckApi<SocialDeckDetail>({ tenant: 'social', base: BASE, decksPath: '/decks', listParam: 'channel', revise: true });
export const DECK_PIPELINE_ID = 'conversation-deck';

export interface SocialDeckDetail extends DeckDetailCore {
  /** The conversation the deck was built from. */
  channel: string;
  /** A short label for it ("#general"). */
  source: string;
  ownerId: string;
  /** Only the person who built the deck edits it; members of the conversation read, download and post. */
  canEdit: boolean;
}

/** The run's narrative result: the shared outcome without `requested` (a /deck run always asks). */
export type NarrativeOutcome = Omit<DeckNarrative, 'requested'>;

export interface DeckRunResult {
  title: string;
  deckId: string | null;
  preview: boolean;
  spec: DeckSpec;
  slides: Array<{ id: string; svg: string; title?: string; generated?: boolean }>;
  warnings: string[];
  narrative: NarrativeOutcome;
  messageCount: number;
  pages: Array<{ kind: string; id: string; title: string }>;
  sourceMessageIds: string[];
}
export type DeckPhase = 'received' | 'running' | 'completed' | 'failed';
export interface DeckRunStatus {
  runId: string; channel: string; phase: DeckPhase;
  steps: Array<{ id: string; label: string; status: 'pending' | 'running' | 'completed' | 'failed' }>;
  error: string | null;
  /** True for `--preview`: nothing is stored until Save deck. */
  preview: boolean;
  /** The stored deck, once there is one (auto-saved, or after Save deck). */
  deckId: string | null;
  result: DeckRunResult | null;
  updatedAt?: string;
}
export interface SavedDeck { deckId: string; revisionId: string; created: boolean }
export interface DeckPostMessage {
  channel: string; deckId: string; revisionId: string; fileName: string; fileUrl: string;
  text: string; metadata: Record<string, unknown>;
}

export const socialDeckPaths = {
  run: `${BASE}/commands/deck/run`,
  status: (runId: string) => `${BASE}/commands/deck/runs/${encodeURIComponent(runId)}`,
  saveRun: (runId: string) => `${BASE}/commands/deck/runs/${encodeURIComponent(runId)}/save`,
  ...api.paths,
  post: (deckId: string) => `${BASE}/decks/${encodeURIComponent(deckId)}/post`,
  page: (deckId: string) => `/social/decks/${encodeURIComponent(deckId)}`,
} as const;

export const startDeck = (channel: string, argumentText: string, doFetch?: Fetch):
  Promise<{ runId: string; pipelineId: string; card: Record<string, unknown> }> => deckPost(socialDeckPaths.run, { channel, text: argumentText }, undefined, doFetch);
export const fetchDeckStatus = (runId: string, signal?: AbortSignal, doFetch?: Fetch): Promise<DeckRunStatus> =>
  deckCall(socialDeckPaths.status(runId), signal ? { signal } : {}, doFetch);
export const saveDeckRun = (runId: string, doFetch?: Fetch): Promise<SavedDeck> => deckPost(socialDeckPaths.saveRun(runId), undefined, undefined, doFetch);
export const requestDeckPost = (deckId: string, doFetch?: Fetch): Promise<DeckPostMessage> => deckPost(socialDeckPaths.post(deckId), undefined, undefined, doFetch);

/** From an example (docs/deck-edit-operations.md): Social's one direct create, on a conversation. */
/** The chat channel id the create route wants (`social:ch:<slug>`), from a picker slug or an id already in that form. */
export const socialChatChannel = (slugOrId: string): string => (slugOrId.startsWith('social:ch:') ? slugOrId : `social:ch:${slugOrId}`);
/** A conversation's slug, from either form. */
export const socialChannelSlug = (slugOrId: string): string => slugOrId.replace(/^social:ch:/, '');
export const createSocialDeckFromTemplate = (channel: string, input: { templateId: string; title?: string }, doFetch?: Fetch): Promise<{ deckId: string; revisionId: string }> =>
  deckPost(`${BASE}/decks`, { channel: socialChatChannel(channel), ...input }, undefined, doFetch);
/** The new-deck page, for one conversation (or none: the page asks). */
/** A row of the /social/decks list: a deck the reader may open; `owner` says they built it and may delete it. */
export interface SocialDeckListRow {
  id: string; channel: string; source: string; title: string; headRevisionId: string | null; updatedAt: string; owner: boolean; builtBy: string;
}
/** CO-6: the decks the reader built plus those of conversations they are a current member of, newest first. */
export const socialDeckListPath = `${BASE}/decks?scope=readable`;
/** Deletes a deck the reader built (the server refuses anyone else); its versions go with it. */
export async function deleteSocialDeck(deckId: string, doFetch: Fetch = fetch): Promise<void> {
  const res = await doFetch(`${BASE}/decks/${encodeURIComponent(deckId)}`, { method: 'DELETE', credentials: 'include' });
  if (res.ok) return;
  let message = res.status === 403 ? 'Only the person who built this deck can delete it.' : 'The deck could not be deleted.';
  try { const body = await res.json() as { error?: unknown }; if (typeof body.error === 'string' && body.error.trim()) message = body.error.trim(); } catch { /* not JSON */ }
  throw new DeckApiError(res.status, message);
}
/** The rows whose title or conversation matches the search. */
export function filterSocialDecks(rows: readonly SocialDeckListRow[], query: string): SocialDeckListRow[] {
  const want = query.trim().toLowerCase();
  return want ? rows.filter((r) => r.title.toLowerCase().includes(want) || r.source.toLowerCase().includes(want)) : [...rows];
}

export const socialNewDeckPage = (channel?: string) => `/social/decks/new${channel ? `?channel=${encodeURIComponent(channel)}` : ''}`;
export const getSocialDeck = api.getDeck;
export const getSocialDeckSpec = api.getRevisionSpec;
export const previewSocialDeck = api.previewDeck;
/** Person edit. Rejects with `DeckRevisionConflictError` when `baseRevisionId` is stale. */
export const saveSocialDeckRevision = api.saveRevision;
/** Agent revise (the deck's owner): answered in the request; see `DeckReviseResult`. */
export const reviseSocialDeck = api.reviseDeck;

export const isTerminal = (s: Pick<DeckRunStatus, 'phase'>): boolean => s.phase === 'completed' || s.phase === 'failed';
/** The offline fallback (useFlowRun follows `social:flowrun:sdk-…` live): poll quickly, then back off; bounded. */
export const MAX_POLLS = 120;
export const pollDelayMs = (attempt: number): number => Math.min(2500, 400 + attempt * 300);

/** `--preview` anywhere in the text (the server re-reads it; this only decides what the card offers). */
export const wantsPreview = (argumentText: string): boolean => parseDeckText(argumentText).preview;

/** What `AgentRunCard` reads. */
export function deckRunStatusOf(s: DeckRunStatus): AgentRunStatus {
  const running = s.steps.find((step) => step.status === 'running');
  return {
    phase: s.phase,
    details: { steps: s.steps.map(({ id, label, status }) => ({ id, label, status })), ...(s.error ? { error: s.error } : {}) },
    ...(running ? { stepLabel: running.label } : {}),
    ...(s.phase === 'failed' ? { detail: s.error ?? 'The deck could not be built.' } : {}),
  };
}

/** One sentence for how the assistant's prose was used (null when there was none to write). */
export const narrativeNotice = makeNarrativeNotice('thread', {
  requireRequested: false,
  applied: `${ASSISTANT_NAME} wrote the slide text; every quote is a message from the thread.`,
  partial: (t) => `${ASSISTANT_NAME}'s text was used on some slides; ${t} kept plain quotes because ${ASSISTANT_NAME}'s quotes did not check out against the thread.`,
  fallback: `${ASSISTANT_NAME}'s quotes did not check out against the thread, so the slides use plain quotes.`,
  unavailable: (reason) => `${ASSISTANT_NAME} was not available${reason ? ` (${reason})` : ''}; the slides use plain quotes.`,
});

/** Save is offered only for a finished preview that has no stored deck yet. */
export const canSave = (s: DeckRunStatus): boolean => s.phase === 'completed' && s.preview && !s.deckId && !!s.result;
/** Open / Post are offered once a deck is stored. */
export const savedDeckId = (s: DeckRunStatus): string | null => (s.phase === 'completed' ? s.deckId ?? s.result?.deckId ?? null : null);

export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** Reads the stored deck's .pptx through the BFF's authorized route, as the File the attachment path uploads. */
export async function fetchDeckFile(post: Pick<DeckPostMessage, 'fileUrl' | 'fileName'>, doFetch: Fetch = fetch): Promise<File> {
  const response = await doFetch(post.fileUrl, { credentials: 'include' });
  if (!response.ok) throw new Error(response.status === 404 || response.status === 403 ? 'You can no longer open this deck.' : `The deck file could not be read (${response.status}).`);
  return new File([await response.blob()], post.fileName, { type: PPTX_MIME });
}

/** The attachment message for "Post to conversation": the BFF's text and sourceDeck, plus the uploaded file and the sender's name. */
export function postMetadata(post: DeckPostMessage, attachments: Record<string, unknown>, displayName: string): Record<string, unknown> {
  return { displayName, ...attachments, ...post.metadata };
}

/**
 * What the BFF is sent for a typed `/deck`: a preview unless the person asked to save at once (`--save`), so Enter
 * never stores a deck; the preview card's "Save deck" is the write.
 */
export function deckRequestText(argumentText: string): string {
  const words = argumentText.trim().split(/\s+/).filter(Boolean);
  const save = words.some(w => w.toLowerCase() === '--save');
  const kept = words.filter(w => !['--save', '--preview'].includes(w.toLowerCase()));
  return [...kept, ...(save ? [] : ['--preview'])].join(' ');
}

/** The named rows of a list read, or none when it fails or is not a list. */
async function namedRows(url: string, field: 'name' | 'title', doFetch: Fetch): Promise<Array<{ id: string; label: string }>> {
  try {
    const response = await doFetch(url, { credentials: 'include' });
    if (!response.ok) return [];
    const rows = await response.json() as unknown;
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((r): r is Record<string, unknown> => !!r && typeof (r as { id?: unknown }).id === 'string' && typeof (r as Record<string, unknown>)[field] === 'string')
      .map((r) => ({ id: r.id as string, label: r[field] as string }));
  } catch {
    return [];
  }
}

/**
 * CO-8: the page picker behind /deck. Typing after the trigger lists the initiatives and work items this reader can
 * open whose name matches (the library's command argument menu, a combobox), initiatives first; picking one writes its
 * name into the draft and the pick travels with the send as `argument`, so nobody types a page id. A reader with no
 * Work access gets an empty list.
 */
export async function searchDeckPages(query: string, doFetch: Fetch = fetch): Promise<Array<{ id: string; label: string; hint: string }>> {
  const want = query.replace(/--\S+/g, '').trim().toLowerCase();
  if (want.length < 2) return [];
  const [initiatives, items] = await Promise.all([
    namedRows('/api/graph/projects', 'name', doFetch),
    namedRows('/api/graph/work?limit=200', 'title', doFetch),
  ]);
  const matching = (rows: Array<{ id: string; label: string }>) => rows.filter((r) => r.label.toLowerCase().includes(want));
  return [
    ...matching(initiatives).map((r) => ({ id: `initiative:${r.id}`, label: r.label, hint: 'Initiative' })),
    ...matching(items).map((r) => ({ id: `work-item:${r.id}`, label: r.label, hint: 'Work item' })),
  ].slice(0, 8);
}

/** The request text with a picked page cited (`#initiative:<id>` or `#work-item:<id>`), once; any other argument is ignored. */
export function withPickedPage(argumentText: string, argument: { id: string } | undefined): string {
  const page = argument && /^(initiative|work-item):[A-Za-z0-9._-]+$/.test(argument.id) ? `#${argument.id}` : null;
  if (!page || argumentText.split(/\s+/).includes(page)) return argumentText;
  return `${argumentText.trim()} ${page}`.trim();
}

/** `/deck [topic] [--save]`, a page picked from its list cited — a private preview card, not a message. */
export const socialDeckCommand: ChatCommand = {
  trigger: '/deck',
  label: 'Build a presentation from this conversation',
  hint: '<what it is about> · --save',
  description: `${ASSISTANT_NAME} builds a deck from what you can read of this conversation, or from a recorded call when you pick one, and every slide cites its messages. You see the slides first; nothing is saved until you press Save deck (add --save to store it at once). To cite an initiative or a work item, type part of its name and pick it from the list.`,
  scope: 'always',
  argument: { placeholder: 'What it is about, or an initiative or work item to cite', search: (query) => searchDeckPages(query) },
  async run(ctx) {
    const started = await startDeck(ctx.channel, deckRequestText(withPickedPage(ctx.argumentText, ctx.argument)));
    return { kind: 'run', runId: started.runId, pipelineId: started.pipelineId, card: started.card,
      echo: ctx.text.trim() || '/deck', visibility: 'private' };
  },
};

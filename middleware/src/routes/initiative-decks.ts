// Orgiq initiative status decks — mounted at /api/initiative-decks behind
// requireTenant('orgiq'). Reads need a
// session; every write is decided by deckWriteAuthority alone (DispatchAgentRun +
// the initiative's own people, sweep 11), no new Cedar action:
//
//   POST /projects/:projectId        deckWriteAuthority 201 { deckId, revisionId, includesBudget, narrative, brief }
//                                    body { title?, narrative?, includeBudget?, brief? } — brief (G55, ≤ 200 chars) is
//                                    the requester's words: it picks a sprint window and steers the prose, never the facts;
//                                    with templateId: { templateId, title? } makes the deck from a template instead
//   GET  /deck-templates[/:templateId], /deck-layouts   signed-in orgiq   templates and the layout gallery
//   GET  /?projectId=                signed-in orgiq   DeckListItem[]   (budget decks only for budget readers)
//   GET  /:id                        signed-in orgiq   DeckDetail
//   GET  /:id/revisions/:rid/spec    signed-in orgiq   DeckSpec
//   POST /:id/revisions              deckWriteAuthority 201 revision summary; 409 stale base
//   POST /:id/preview                signed-in orgiq   { slides, warnings }
//   GET  /:id/revisions/:rid/file    signed-in orgiq   .pptx attachment
//   POST /:id/operations             deckWriteAuthority 201 typed edit operations (docs/deck-edit-operations.md)
//   GET  /:id/chart-reports          signed-in orgiq   the reports a chart on this deck may come from
//
// Reading a deck is tenant-open like the initiative page itself, EXCEPT a deck
// built with budget figures: that one is "not found" to anyone below the
// budgets read tier (same tier as routes/budgets.ts `readGate`). Its presence
// channel `orgiq:deck:<id>` applies the identical rule (lib/live-principal.ts).

import { Router, type Request } from 'express';
import { asyncHandler, NotFoundError } from '../lib/async-handler.js';
import { requireSession, resolveSession } from '../lib/authz.js';
import { applyDeckOperations, deckChartResolver, deckWriteAuthority, listDeckReports, makeDeckHandlers, makeTemplateHandlers, proposeDeckOperations, sendFail, type ApplyOperationsInput } from '../lib/deck-shared/index.js';
import * as decks from '../providers/initiative-decks.js';
import { stewardsInitiative } from '../lib/initiative-scope.js';
import { isDeckPreviewId } from '../lib/tenant-deck-previews.js';

export const initiativeDecksRouter: Router = Router();

const readGate = requireSession('ViewInitiativeDeck');

/** Roles that read the budgets surface outright — the shared rule lives in the provider. */
export const BUDGET_READ_ROLES: readonly string[] = decks.BUDGET_READ_ROLES;

/** The budgets read tier of this request's session. The orgiq:deck presence
 * channel (lib/live-principal.ts) asks the SAME `deckViewerFor` + `visibleDeck`. */
export const viewerOf = (req: Request): Promise<decks.DeckViewer> => decks.deckViewerFor(resolveSession(req));

/** Every write asks the ONE deck rule (lib/deck-shared/authority.ts), fresh, for the deck's own initiative. */
async function writeDeck(req: Request, deckId: string, op: 'save' | 'revise'): Promise<void> {
  // Ask the rule first, even for an unknown deck: a non-writer is 403 either way, so the
  // answer never separates a missing deck from a budget deck hidden below the read tier.
  const raw = await decks.initiativeDeckStore.getDeck(deckId);
  await deckWriteAuthority('orgiq', { tenant: 'orgiq', projectId: raw?.projectId ?? '' }, req, op);
  if (!await decks.visibleDeck(deckId, await viewerOf(req))) throw new NotFoundError('deck not found');
}

/** What the operations route and its proposal both check a list against. */
async function opsInput(id: string, viewer: decks.DeckViewer, req: Request) {
  const deck = await decks.visibleDeck(id, viewer);
  const input: Omit<ApplyOperationsInput, 'body'> = {
    tenant: 'orgiq', revisions: decks.initiativeDeckRevisions, lookup: () => decks.visibleDeck(id, viewer), deckId: id,
    sub: req.session?.sub ?? null, resolveChart: deckChartResolver(req, 'orgiq', { initiativeId: deck?.projectId ?? null }),
    // A slide added to an initiative's deck cites that initiative's record (finding 3 of the tour film).
    ...(deck?.projectId ? { recordSource: { documentId: `initiative:${deck.projectId}`, documentLabel: 'The initiative record', title: 'The initiative record' } } : {}),
  };
  return { input, projectId: deck?.projectId ?? null };
}

const h = makeDeckHandlers<decks.DeckViewer>({
  tenant: 'orgiq',
  saveGuard: (req, _ctx, id) => writeDeck(req, id, 'save'),
  isDeckId: decks.isDeckId, isRevisionId: decks.isRevisionId,
  resolve: (req) => viewerOf(req),
  detail: (id, viewer) => decks.getDeck(id, viewer),
  spec: (id, rid, viewer) => decks.getRevisionSpec(id, rid, viewer),
  save: (id, body, viewer, req) => decks.savePersonRevision(id, body, viewer, req.session?.sub ?? null),
  revise: (id, body, viewer, req) => decks.reviseDeck(id, body, viewer, req.session?.sub ?? null),
  preview: (id, spec, viewer) => decks.previewDeck(id, spec, viewer),
  file: (id, rid, viewer, format) => decks.renderRevisionFile(id, rid, viewer, format),
  operations: async (id, body, viewer, req) => applyDeckOperations({ ...(await opsInput(id, viewer, req)).input, body }),
  propose: async (id, body, viewer, req) => {
    const { input, projectId } = await opsInput(id, viewer, req);
    return proposeDeckOperations({ apply: input, agentId: 'orgiq-assessment-drafter', initiativeId: projectId, reports: await listDeckReports(req, 'orgiq'), body });
  },
  chartReports: async (id, viewer, req) => (await decks.visibleDeck(id, viewer)) ? { reports: await listDeckReports(req, 'orgiq') } : null,
});

/** A held `/deck` preview drawn again for its requester (the private card after a reload); the build rule, asked fresh. */
initiativeDecksRouter.get('/projects/:projectId/previews/:previewId', asyncHandler(async (req, res) => {
  const projectId = String(req.params['projectId'] ?? '');
  await deckWriteAuthority('orgiq', { tenant: 'orgiq', projectId }, req, 'build');
  const previewId = req.params['previewId'];
  if (!isDeckPreviewId(previewId)) throw new NotFoundError('preview not found');
  const drawn = await decks.readPreviewedDeck(projectId, previewId, await viewerOf(req), req.session?.sub ?? null);
  if (!drawn.ok) { sendFail(res, drawn); return; }
  res.set('Cache-Control', 'no-store').json(drawn.value);
}));

initiativeDecksRouter.post('/projects/:projectId', asyncHandler(async (req, res) => {
  // deckWriteAuthority asks stewardsInitiative: the initiative's own people build its decks.
  await deckWriteAuthority('orgiq', { tenant: 'orgiq', projectId: String(req.params['projectId'] ?? '') }, req, 'build');
  const body = (req.body ?? {}) as Record<string, unknown>;
  const projectId = String(req.params['projectId'] ?? '');
  const sub = req.session?.sub ?? null;
  // CO-6: `/deck` previews first. `dryRun` builds and draws the deck and stores nothing (200); Save deck sends the
  // preview's id back and the held build is stored as it was seen (201, or 200 with created: false on a repeat).
  if (body['dryRun'] === true) {
    const drawn = await decks.previewNewDeck(projectId, body, await viewerOf(req), sub);
    if (!drawn.ok) { sendFail(res, drawn); return; }
    res.json(drawn.value);
    return;
  }
  if (body['previewId'] !== undefined) {
    if (!isDeckPreviewId(body['previewId'])) { res.status(400).json({ error: 'previewId is not a deck preview id' }); return; }
    const saved = await decks.savePreviewedDeck(projectId, body['previewId'], await viewerOf(req), sub);
    if (!saved.ok) { sendFail(res, saved); return; }
    res.status(saved.value.created ? 201 : 200).json(saved.value);
    return;
  }
  const result = body['templateId'] !== undefined
    ? await decks.createDeckFromTemplate(projectId, body, sub)
    : await decks.createDeck(projectId, body, await viewerOf(req), sub);
  if (!result.ok) { sendFail(res, result); return; }
  res.status(201).json(result.value);
}));

// Templates and the layout gallery, declared before `/:id` (docs/deck-edit-operations.md).
const t = makeTemplateHandlers('orgiq');
initiativeDecksRouter.get('/deck-templates', readGate, t.list);
initiativeDecksRouter.get('/deck-templates/:templateId', readGate, t.read);
initiativeDecksRouter.get('/deck-layouts', readGate, t.layouts);

initiativeDecksRouter.get('/', readGate, asyncHandler(async (req, res) => {
  const projectId = typeof req.query['projectId'] === 'string' && req.query['projectId'] ? req.query['projectId'] : undefined;
  res.json(await decks.listDecks(await viewerOf(req), projectId, req.session?.sub ?? null));
}));

// The detail adds `onInitiative`: whether this reader is one of the deck's
// initiative's people, the half of the write rule the portal cannot see (its
// can('DispatchAgentRun') is the other half). The editor is read-only without it.
initiativeDecksRouter.get('/:id', readGate, asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const deck = decks.isDeckId(id) ? await decks.getDeck(id, await viewerOf(req)) : null;
  if (!deck) throw new NotFoundError('deck not found');
  res.json({ ...deck, onInitiative: await stewardsInitiative(resolveSession(req), deck.projectId) });
}));
initiativeDecksRouter.get('/:id/revisions/:rid/spec', readGate, h.spec);
// Both hand over to writeDeck, whose deckWriteAuthority asks stewardsInitiative for the deck's own initiative.
initiativeDecksRouter.post('/:id/revisions', h.save); // writeDeck → stewardsInitiative
initiativeDecksRouter.post('/:id/revise', h.revise); // writeDeck → stewardsInitiative
initiativeDecksRouter.post('/:id/operations', h.operations); // writeDeck → stewardsInitiative
initiativeDecksRouter.post('/:id/operations/proposal', h.propose); // writeDeck → stewardsInitiative; checked, never saved
initiativeDecksRouter.get('/:id/chart-reports', readGate, h.chartReports);
initiativeDecksRouter.post('/:id/preview', readGate, h.preview);
initiativeDecksRouter.get('/:id/revisions/:rid/file', readGate, h.file);
initiativeDecksRouter.post('/:id/images', h.uploadImage); // slide pictures (K-1): writeDeck → stewardsInitiative; read below by the deck's read rule, bytes proxied
initiativeDecksRouter.get('/:id/images/:assetId', readGate, h.image);
/** Delete (K-1): the deck's author, while they may still write the initiative's decks; its revisions and pictures go with it. */
initiativeDecksRouter.delete('/:id', asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const raw = await decks.initiativeDeckStore.getDeck(id);
  // The write rule first, as writeDeck asks it (deckWriteAuthority → stewardsInitiative): a non-writer is 403 whether or not the deck exists.
  await deckWriteAuthority('orgiq', { tenant: 'orgiq', projectId: raw?.projectId ?? '' }, req, 'save');
  if (!raw || !await decks.visibleDeck(id, await viewerOf(req))) throw new NotFoundError('deck not found');
  const { sub } = await deckWriteAuthority('orgiq', { tenant: 'orgiq', projectId: raw.projectId, ownerId: raw.createdBy }, req, 'delete');
  if (!await decks.initiativeDeckStore.deleteOwned(id, sub)) throw new NotFoundError('deck not found');
  res.status(204).end();
}));

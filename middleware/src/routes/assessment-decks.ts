// Assessment review decks — mounted inside assessmentRouter (so behind its
// requireTenant('assessment') gate) at /api/assessment. The API table and its
// gates are:
//
//   POST /teams/:teamId/decks                 deckWriteAuthority  202 { deckId, runId }; dryRun: 200 held preview; previewId: 201 saved
//   GET  /teams/:teamId/decks/previews/:pid   deckWriteAuthority  the held preview, requester only
//   GET  /decks?teamId=                       ViewAssessment      DeckListItem[]
//   GET  /decks/:id                           ViewAssessment      DeckDetail
//   GET  /decks/:id/revisions/:rid/spec       ViewAssessment      DeckSpec
//   POST /decks/:id/revisions                 deckWriteAuthority    201 revision summary; 409 stale base
//   POST /decks/:id/preview                   ViewAssessment      { slides, warnings }
//   POST /decks/:id/revise                    deckWriteAuthority  202 { runId }; 409 stale base
//   GET  /decks/:id/revisions/:rid/file       ViewAssessment      .pptx attachment
//   DELETE /decks/:id                         deckWriteAuthority  204; the deck's author only
//
// Writes (build / save / revise) are decided by deckWriteAuthority alone
// (RunAssessmentAgent + current team read); reads keep ViewAssessment.

import { Router, type Request } from 'express';
import { asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { requireAction } from '../lib/authz.js';
import { applyDeckOperations, deckWriteAuthority, makeDeckHandlers, makeTemplateHandlers, proposeDeckOperations, sendFail, type ApplyOperationsInput } from '../lib/deck-shared/index.js';
import * as decks from '../providers/assessment-decks.js';
import { isValidTeamId } from '../providers/assessment.js';
import { isDeckPreviewId } from '../lib/tenant-deck-previews.js';

export const assessmentDecksRouter: Router = Router();

const viewGate = requireAction('ViewAssessment');

/** Every write below asks the ONE deck rule (lib/deck-shared/authority.ts), fresh, for the deck's own team. */
async function writeDeck(req: Request, deckId: string, op: 'save' | 'revise'): Promise<void> {
  const deck = await decks.getDeck(deckId);
  if (!deck) throw new NotFoundError('deck not found');
  await deckWriteAuthority('assessment', { tenant: 'assessment', teamId: deck.teamId }, req, op);
}

/** What the operations route and its proposal both check a list against. */
const opsInput = (id: string, req: Request): Omit<ApplyOperationsInput, 'body'> => ({
  tenant: 'assessment', revisions: decks.deckRevisions, lookup: () => decks.deckStore.getDeck(id), deckId: id, sub: req.session?.sub ?? null,
});

const h = makeDeckHandlers({
  tenant: 'assessment',
  saveGuard: (req, _ctx, id) => writeDeck(req, id, 'save'),
  isDeckId: decks.isDeckId, isRevisionId: decks.isRevisionId,
  detail: (id) => decks.getDeck(id),
  spec: (id, rid) => decks.getRevisionSpec(id, rid),
  save: (id, body, _ctx, req) => decks.savePersonRevision(id, body, req.session?.sub ?? null),
  preview: (id, spec) => decks.previewDeck(id, spec),
  file: (id, rid, _ctx, format) => decks.renderRevisionFile(id, rid, format),
  operations: (id, body, _ctx, req) => applyDeckOperations({ ...opsInput(id, req), body }),
  // No chart reports on these decks; the call is booked unattributed, to the requester.
  propose: (id, body, _ctx, req) => proposeDeckOperations({ apply: opsInput(id, req), agentId: 'orgiq-assessment-drafter', initiativeId: null, body }),
  chartReports: async (id) => (await decks.deckStore.getDeck(id)) ? { reports: [] } : null,
});

/** A held `/deck` preview drawn again for its requester (the private card after a reload); the build rule, asked fresh. */
assessmentDecksRouter.get('/teams/:teamId/decks/previews/:previewId', asyncHandler(async (req, res) => {
  const teamId = String(req.params['teamId'] ?? '');
  if (!isValidTeamId(teamId)) throw new ValidationError('team id must match ^TEAM-[A-Za-z0-9-]+$');
  await deckWriteAuthority('assessment', { tenant: 'assessment', teamId }, req, 'build');
  const previewId = req.params['previewId'];
  if (!isDeckPreviewId(previewId)) throw new NotFoundError('preview not found');
  const drawn = await decks.readPreviewedDeck(teamId, previewId, req.session?.sub ?? null);
  if (!drawn.ok) { sendFail(res, drawn); return; }
  res.set('Cache-Control', 'no-store').json(drawn.value);
}));

assessmentDecksRouter.post('/teams/:teamId/decks', asyncHandler(async (req, res) => {
  const teamId = String(req.params['teamId'] ?? '');
  if (!isValidTeamId(teamId)) throw new ValidationError('team id must match ^TEAM-[A-Za-z0-9-]+$');
  await deckWriteAuthority('assessment', { tenant: 'assessment', teamId }, req, 'build');
  const body = (req.body ?? {}) as Record<string, unknown>;
  const sub = req.session?.sub ?? null;
  // The team page's `/deck` previews first (K-1, as CO-6 for the other tenants): `dryRun` builds and draws the
  // review deck synchronously and stores nothing (200); Save deck sends the preview's id back and the held build
  // is stored as it was seen (201, or 200 with created: false on a repeat). Without either, the drafter run as before.
  if (body['dryRun'] === true) {
    const drawn = await decks.previewNewDeck(teamId, body, sub);
    if (!drawn.ok) { sendFail(res, drawn); return; }
    res.json(drawn.value);
    return;
  }
  if (body['previewId'] !== undefined) {
    if (!isDeckPreviewId(body['previewId'])) { res.status(400).json({ error: 'previewId is not a deck preview id' }); return; }
    const saved = await decks.savePreviewedDeck(teamId, body['previewId'], sub);
    if (!saved.ok) { sendFail(res, saved); return; }
    res.status(saved.value.created ? 201 : 200).json(saved.value);
    return;
  }
  if (body['templateId'] !== undefined) {
    const made = await decks.createDeckFromTemplate(teamId, body, req.session?.sub ?? null);
    if (!made.ok) { sendFail(res, made); return; }
    res.status(201).json(made.value);
    return;
  }
  const result = await decks.createDeck(teamId, body, req.session?.sub ?? null);
  if (!result.ok) { sendFail(res, result); return; }
  res.status(202).json(result.value);
}));

const t = makeTemplateHandlers('assessment');
assessmentDecksRouter.get('/deck-templates', viewGate, t.list);
assessmentDecksRouter.get('/deck-templates/:templateId', viewGate, t.read);
assessmentDecksRouter.get('/deck-layouts', viewGate, t.layouts);

assessmentDecksRouter.get('/decks', viewGate, asyncHandler(async (req, res) => {
  const teamId = typeof req.query['teamId'] === 'string' && req.query['teamId'] ? req.query['teamId'] : undefined;
  if (teamId !== undefined && !isValidTeamId(teamId)) throw new ValidationError('teamId must match ^TEAM-[A-Za-z0-9-]+$');
  res.json(await decks.listDecks(teamId, req.session?.sub ?? null));
}));

assessmentDecksRouter.get('/decks/:id', viewGate, h.detail);
assessmentDecksRouter.get('/decks/:id/revisions/:rid/spec', viewGate, h.spec);
assessmentDecksRouter.post('/decks/:id/revisions', h.save);
assessmentDecksRouter.post('/decks/:id/preview', viewGate, h.preview);
assessmentDecksRouter.post('/decks/:id/operations', h.operations); // writeDeck → deckWriteAuthority
assessmentDecksRouter.post('/decks/:id/operations/proposal', h.propose); // writeDeck → deckWriteAuthority; checked, never saved
assessmentDecksRouter.get('/decks/:id/chart-reports', viewGate, h.chartReports);

assessmentDecksRouter.post('/decks/:id/revise', asyncHandler(async (req, res) => {
  const id = h.deckId(req.params['id']);
  await writeDeck(req, id, 'revise');
  const result = await decks.reviseDeck(id, (req.body ?? {}) as Record<string, unknown>, req.session?.sub ?? null);
  if (!result.ok) { sendFail(res, result); return; }
  res.status(202).json(result.value);
}));

assessmentDecksRouter.get('/decks/:id/revisions/:rid/file', viewGate, h.file);
// Slide pictures (K-1): upload through writeDeck → deckWriteAuthority; read by the deck's read rule, bytes proxied.
assessmentDecksRouter.post('/decks/:id/images', h.uploadImage);
assessmentDecksRouter.get('/decks/:id/images/:assetId', viewGate, h.image);
/** Delete (K-1): the deck's author, while they may still run the team's agent; its revisions and pictures go with it. */
assessmentDecksRouter.delete('/decks/:id', asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const deck = await decks.deckStore.getDeck(id);
  if (!deck) throw new NotFoundError('deck not found');
  const { sub } = await deckWriteAuthority('assessment', { tenant: 'assessment', teamId: deck.teamId, ownerId: deck.createdBy }, req, 'delete');
  if (!await decks.deckStore.deleteOwned(id, sub)) throw new NotFoundError('deck not found');
  res.status(204).end();
}));

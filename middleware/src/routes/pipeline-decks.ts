// Pipeline run report decks — mounted inside pipelinesRouter (behind
// requireTenant('pipelines')) at /api/pipelines.
// Reads keep ViewPipelines; every write is decided by deckWriteAuthority
// alone (RunPipeline + current run read), no new Cedar action:
//
//   POST /runs/:id/decks                   deckWriteAuthority 201 { deckId, revisionId, narrative }
//   GET  /decks?runId=                     ViewPipelines  DeckListItem[]
//   GET  /decks/:id                        ViewPipelines  DeckDetail
//   GET  /decks/:id/revisions/:rid/spec    ViewPipelines  DeckSpec
//   POST /decks/:id/revisions              deckWriteAuthority 201 revision summary; 409 stale base
//   POST /decks/:id/preview                ViewPipelines  { slides, warnings }
//   POST /decks/:id/revise                 deckWriteAuthority 202 { runId }; 409 { error, activeRevisionId } stale base
//   GET  /decks/:id/runs/:runId            ViewPipelines  the requester's own revise run (DeckRunState)
//   GET  /decks/:id/revisions/:rid/file    ViewPipelines  .pptx attachment

import { Router, type Request } from 'express';
import { AppError, NotFoundError, asyncHandler } from '../lib/async-handler.js';
import { requireAction } from '../lib/authz.js';
import { applyDeckOperations, deckWriteAuthority, makeDeckHandlers, makeTemplateHandlers, proposeDeckOperations, sendFail, type ApplyOperationsInput } from '../lib/deck-shared/index.js';
import * as decks from '../providers/pipeline-decks.js';
import { notifyPipelinesWorkGraphChanged } from '../lib/work-graph/live.js';
import { inPipelinesScope, pipelinesScope } from '../lib/pipelines-scope.js';
import { loadProjection } from '../providers/pipeline-runs.js';
import { isDeckPreviewId } from '../lib/tenant-deck-previews.js';

export const pipelineDecksRouter: Router = Router();

const viewGate = requireAction('ViewPipelines');

/**
 * A deck is its run's: a viewer sees it only when the run's tenant is one they
 * hold a grant in (ledger PL-1). Out of view answers as an unknown id does.
 */
async function runInView(req: Request, runId: string): Promise<boolean> {
  const scope = await pipelinesScope(req);
  if (scope.all) return true;
  const run = (await loadProjection()).runs.find((r) => r.id === runId);
  return !!run && inPipelinesScope(scope, run.context.tenant);
}

pipelineDecksRouter.use('/decks/:id', asyncHandler(async (req, _res, next) => {
  const deck = await decks.pipelineDeckStore.getDeck(String(req.params['id'] ?? ''));
  if (deck && !(await runInView(req, deck.runId))) throw new NotFoundError('deck not found');
  next();
}));
pipelineDecksRouter.use('/runs/:id/decks', asyncHandler(async (req, _res, next) => {
  if (!(await runInView(req, String(req.params['id'] ?? '')))) throw new NotFoundError('No run ' + String(req.params['id'] ?? ''));
  next();
}));

/** Every write below asks the ONE deck rule (lib/deck-shared/authority.ts), fresh, for the deck's own run. */
async function writeDeck(req: Request, deckId: string, op: 'save' | 'revise'): Promise<string> {
  const deck = await decks.getDeck(deckId);
  if (!deck) throw new NotFoundError('deck not found');
  return (await deckWriteAuthority('pipelines', { tenant: 'pipelines', runId: deck.runId }, req, op)).sub;
}

/** What the operations route and its proposal both check a list against. */
const opsInput = (id: string, req: Request): Omit<ApplyOperationsInput, 'body'> => ({
  tenant: 'pipelines', revisions: decks.pipelineDeckRevisions, lookup: () => decks.pipelineDeckStore.getDeck(id), deckId: id, sub: req.session?.sub ?? null,
});

const h = makeDeckHandlers({
  tenant: 'pipelines',
  saveGuard: async (req, _ctx, id) => { await writeDeck(req, id, 'save'); },
  isDeckId: decks.isDeckId, isRevisionId: decks.isRevisionId,
  detail: (id) => decks.getDeck(id),
  spec: (id, rid) => decks.getRevisionSpec(id, rid),
  save: (id, body, _ctx, req) => decks.savePersonRevision(id, body, req.session?.sub ?? null),
  preview: (id, spec) => decks.previewDeck(id, spec),
  file: (id, rid, _ctx, format) => decks.renderRevisionFile(id, rid, format),
  operations: (id, body, _ctx, req) => applyDeckOperations({ ...opsInput(id, req), body }),
  // No chart reports on these decks; the call is booked unattributed, to the requester.
  propose: (id, body, _ctx, req) => proposeDeckOperations({ apply: opsInput(id, req), agentId: 'orgiq-assessment-drafter', initiativeId: null, body }),
  chartReports: async (id) => (await decks.pipelineDeckStore.getDeck(id)) ? { reports: [] } : null,
});

/** A held `/deck` preview drawn again for its requester (the private card after a reload); the build rule, asked fresh. */
pipelineDecksRouter.get('/runs/:id/decks/previews/:previewId', asyncHandler(async (req, res) => {
  const runId = String(req.params['id'] ?? '');
  await deckWriteAuthority('pipelines', { tenant: 'pipelines', runId }, req, 'build');
  const previewId = req.params['previewId'];
  if (!isDeckPreviewId(previewId)) throw new NotFoundError('preview not found');
  const drawn = await decks.readPreviewedDeck(runId, previewId, req.session?.sub ?? null);
  if (!drawn.ok) { sendFail(res, drawn); return; }
  res.set('Cache-Control', 'no-store').json(drawn.value);
}));

pipelineDecksRouter.post('/runs/:id/decks', asyncHandler(async (req, res) => {
  await deckWriteAuthority('pipelines', { tenant: 'pipelines', runId: String(req.params['id'] ?? '') }, req, 'build');
  const body = (req.body ?? {}) as Record<string, unknown>;
  const runId = String(req.params['id'] ?? '');
  const sub = req.session?.sub ?? null;
  // CO-6: `/deck` previews first. `dryRun` builds and draws the deck and stores nothing (200); Save deck sends the
  // preview's id back and the held build is stored as it was seen (201, or 200 with created: false on a repeat).
  if (body['dryRun'] === true) {
    const drawn = await decks.previewNewDeck(runId, body, sub);
    if (!drawn.ok) { sendFail(res, drawn); return; }
    res.json(drawn.value);
    return;
  }
  if (body['previewId'] !== undefined) {
    if (!isDeckPreviewId(body['previewId'])) { res.status(400).json({ error: 'previewId is not a deck preview id' }); return; }
    const saved = await decks.savePreviewedDeck(runId, body['previewId'], sub);
    if (!saved.ok) { sendFail(res, saved); return; }
    if (saved.value.created) void notifyPipelinesWorkGraphChanged(runId, 'deck');
    res.status(saved.value.created ? 201 : 200).json(saved.value);
    return;
  }
  const result = body['templateId'] !== undefined
    ? await decks.createDeckFromTemplate(runId, body, sub)
    : await decks.createDeck(runId, body, sub);
  if (!result.ok) { sendFail(res, result); return; }
  void notifyPipelinesWorkGraphChanged(runId, 'deck');
  res.status(201).json(result.value);
}));

const t = makeTemplateHandlers('pipelines');
pipelineDecksRouter.get('/deck-templates', viewGate, t.list);
pipelineDecksRouter.get('/deck-templates/:templateId', viewGate, t.read);
pipelineDecksRouter.get('/deck-layouts', viewGate, t.layouts);

pipelineDecksRouter.get('/decks', viewGate, asyncHandler(async (req, res) => {
  const runId = typeof req.query['runId'] === 'string' && req.query['runId'] ? req.query['runId'] : undefined;
  const scope = await pipelinesScope(req);
  const listed = await decks.listDecks(runId, req.session?.sub ?? null);
  if (scope.all) { res.json(listed); return; }
  const tenantOf = new Map((await loadProjection()).runs.map((r) => [r.id, r.context.tenant]));
  res.json(listed.filter((d) => inPipelinesScope(scope, tenantOf.get(d.runId))));
}));

pipelineDecksRouter.get('/decks/:id', viewGate, h.detail);
pipelineDecksRouter.get('/decks/:id/revisions/:rid/spec', viewGate, h.spec);
pipelineDecksRouter.post('/decks/:id/revisions', h.save);
pipelineDecksRouter.post('/decks/:id/preview', viewGate, h.preview);
pipelineDecksRouter.post('/decks/:id/operations', h.operations); // writeDeck → deckWriteAuthority
pipelineDecksRouter.post('/decks/:id/operations/proposal', h.propose); // writeDeck → deckWriteAuthority; checked, never saved
pipelineDecksRouter.get('/decks/:id/chart-reports', viewGate, h.chartReports);
pipelineDecksRouter.get('/decks/:id/revisions/:rid/file', viewGate, h.file);
// Slide pictures (K-1): upload through writeDeck → deckWriteAuthority; read by the deck's read rule, bytes proxied.
pipelineDecksRouter.post('/decks/:id/images', h.uploadImage);
pipelineDecksRouter.get('/decks/:id/images/:assetId', viewGate, h.image);
/** Delete (K-1): the deck's author, while they may still run the run's pipelines; its revisions and pictures go with it. */
pipelineDecksRouter.delete('/decks/:id', asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const deck = await decks.pipelineDeckStore.getDeck(id);
  if (!deck) throw new NotFoundError('deck not found');
  const { sub } = await deckWriteAuthority('pipelines', { tenant: 'pipelines', runId: deck.runId, ownerId: deck.createdBy }, req, 'delete');
  if (!await decks.pipelineDeckStore.deleteOwned(id, sub)) throw new NotFoundError('deck not found');
  void notifyPipelinesWorkGraphChanged(deck.runId, 'deck');
  res.status(204).end();
}));

// Agent revise: a requester-private durable flow run (`pdr-…`, lib/flow-runs).
// The run's push channel is `pipelines:flowrun:<runId>`, admitted to its
// requester alone (live-principal.ts); this GET is the record behind it.
pipelineDecksRouter.post('/decks/:id/revise', asyncHandler(async (req, res) => {
  const id = h.deckId(req.params['id']);
  const sub = await writeDeck(req, id, 'revise');
  const result = await decks.reviseDeck(id, (req.body ?? {}) as Record<string, unknown>, sub);
  if (!result.ok) { sendFail(res, result); return; }
  res.status(202).json(result.value);
}));

pipelineDecksRouter.get('/decks/:id/runs/:runId', viewGate, asyncHandler(async (req, res) => {
  const sub = req.session?.sub;
  if (!sub) throw new AppError(401, 'Sign in to read a run');
  const deckId = h.deckId(req.params['id']);
  const runId = String(req.params['runId'] ?? '');
  if (!/^pdr-[0-9a-f-]{36}$/.test(runId)) throw new NotFoundError('run not found');
  const run = await decks.getReviseRunFor(sub, deckId, runId);
  if (!run) throw new NotFoundError('run not found');
  res.json(decks.reviseRunView(run));
}));

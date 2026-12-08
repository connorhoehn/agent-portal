// The deck HTTP handlers every tenant copied: id parsing, the error body, the
// detail / spec / save / preview / .pptx download handlers.
//
// This returns HANDLERS, not a mounted router, on purpose: each tenant router
// still declares `router.get('/decks/:id', gate, h.detail)` itself, so the route
// inventory (mock/core/wire/routes.ts reads route literals from source), the
// route-coverage scan and a reader of the tenant file all still see the path
// and the Cedar gate next to each other. What a tenant keeps in its own file:
// its gates, its visibility rule (`resolve`), and its tenant-specific routes.

import express, { type Request, type RequestHandler, type Response } from 'express';
import { asyncHandler, NotFoundError } from '../async-handler.js';
import type { DeckSpec } from '@connorhoehn/realtime-modules/deck';
import type { DeckReviseOut } from './revise.js';
import type { DeckRevisionFile } from './service.js';
import { DECK_FILE_FORMATS, DeckRenderBudgetError, isDeckFileFormat, type DeckFileFormat } from './render.js';
import type { DeckPreviewOut, DeckRevisionSummary, Result } from './types.js';
import type { OperationsOut } from './operations.js';
import type { ProposeOut } from './propose.js';
import { listLayouts, listTemplates, readTemplate } from './templates.js';
import { GRAPHICS_CATALOGUE, ICON_CATALOGUE, ICON_PATHS } from '@connorhoehn/realtime-modules/deck/layout';

/** The icon catalogue with its stroked 24 x 24 path data, and the graphics catalogue (labels only). */
const DECK_PICKER_CATALOGUES = { icons: { items: ICON_CATALOGUE, paths: ICON_PATHS }, graphics: { items: GRAPHICS_CATALOGUE } };
import type { DeckHostTenant } from './themes.js';
import { DECK_ASSET_MAX_BYTES, DECK_ASSET_MAX_PER_DECK, DECK_ASSET_TYPES, checkDeckImageUpload, deckAssets, isDeckAssetId } from './assets.js';

export function sendFail(res: Response, result: { status: number; reason: string; details?: Record<string, unknown> }): void {
  res.status(result.status).json({ error: result.reason, ...(result.details ?? {}) });
}

/** Sends a rendered deck file as an attachment (the PowerPoint file, the PDF or the slide images' zip). */
export function sendDeckFile(res: Response, file: DeckRevisionFile): void {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.setHeader('Content-Length', String(file.bytes.length));
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(file.bytes);
}

/** `?format=` of a download: absent is the PowerPoint file; null for anything not a known format. */
export function parseFileFormat(raw: unknown): DeckFileFormat | null {
  if (raw === undefined) return 'pptx';
  return isDeckFileFormat(raw) ? raw : null;
}

export interface DeckHandlerOptions<Ctx> {
  /** Whose asset store the deck's pictures live in (`POST /:id/images`, `GET /:id/images/:assetId`); omit and those answer 404. */
  tenant?: DeckHostTenant;
  isDeckId: (v: unknown) => boolean;
  isRevisionId: (v: unknown) => boolean;
  /**
   * What this request may do with the deck (a viewer tier, an owner/member
   * check…). Runs after the deck id is validated and before the revision id;
   * throw to refuse. Omit when the tenant's gate alone decides.
   */
  resolve?: (req: Request, deckId: string) => Promise<Ctx>;
  detail: (deckId: string, ctx: Ctx) => Promise<unknown | null>;
  spec: (deckId: string, revisionId: string, ctx: Ctx) => Promise<DeckSpec | null>;
  /** The write check before a save or revise — every tenant passes `deckWriteAuthority` here (lib/deck-shared/authority.ts). */
  saveGuard?: (req: Request, ctx: Ctx, deckId: string) => Promise<void>;
  save: (deckId: string, body: Record<string, unknown>, ctx: Ctx, req: Request) => Promise<Result<DeckRevisionSummary>>;
  /** Agent revise (`POST /:id/revise`); omit for a tenant whose revise is a flow run of its own. Gated by `saveGuard` like a save. */
  revise?: (deckId: string, body: Record<string, unknown>, ctx: Ctx, req: Request) => Promise<Result<DeckReviseOut>>;
  preview: (deckId: string, spec: unknown, ctx: Ctx) => Promise<Result<DeckPreviewOut>>;
  /** Typed edit operations (`POST /:id/operations`, lib/deck-shared/operations.ts). Gated by `saveGuard` like a save. */
  operations?: (deckId: string, body: Record<string, unknown>, ctx: Ctx, req: Request) => Promise<Result<OperationsOut>>;
  /** The composer's operations mode (`POST /:id/operations/proposal`, lib/deck-shared/propose.ts): checked, never saved. Gated by `saveGuard`. */
  propose?: (deckId: string, body: Record<string, unknown>, ctx: Ctx, req: Request) => Promise<Result<ProposeOut>>;
  /** The reports a chart on this deck may come from, for this caller (`GET /:id/chart-reports`). */
  chartReports?: (deckId: string, ctx: Ctx, req: Request) => Promise<unknown>;
  /** One revision as `format` (`?format=`: pptx by default, pdf, or png for a zip of slide images). */
  file: (deckId: string, revisionId: string, ctx: Ctx, format: DeckFileFormat) => Promise<DeckRevisionFile | null>;
}

export function makeDeckHandlers<Ctx = undefined>(opts: DeckHandlerOptions<Ctx>) {
  const deckId = (raw: unknown): string => {
    if (!opts.isDeckId(raw)) throw new NotFoundError('deck not found');
    return raw as string;
  };
  const revisionId = (raw: unknown): string => {
    if (!opts.isRevisionId(raw)) throw new NotFoundError('revision not found');
    return raw as string;
  };
  const ctxFor = async (req: Request, id: string): Promise<Ctx> =>
    (opts.resolve ? opts.resolve(req, id) : undefined) as Ctx;

  const detail: RequestHandler = asyncHandler(async (req, res) => {
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    const deck = await opts.detail(id, ctx);
    if (!deck) throw new NotFoundError('deck not found');
    res.json(deck);
  });

  const spec: RequestHandler = asyncHandler(async (req, res) => {
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    const found = await opts.spec(id, revisionId(req.params['rid']), ctx);
    if (!found) throw new NotFoundError('revision not found');
    res.json(found);
  });

  const save: RequestHandler = asyncHandler(async (req, res) => {
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    if (opts.saveGuard) await opts.saveGuard(req, ctx, id);
    const result = await opts.save(id, (req.body ?? {}) as Record<string, unknown>, ctx, req);
    if (!result.ok) { sendFail(res, result); return; }
    res.status(201).json(result.value);
  });

  /** 201 when a revision was written, 200 for a replay or an edit that changed nothing. */
  const revise: RequestHandler = asyncHandler(async (req, res) => {
    if (!opts.revise) throw new NotFoundError('revise is not available for this deck');
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    if (opts.saveGuard) await opts.saveGuard(req, ctx, id);
    const result = await opts.revise(id, (req.body ?? {}) as Record<string, unknown>, ctx, req);
    if (!result.ok) { sendFail(res, result); return; }
    res.status(result.value.revisionId && !result.value.replayed ? 201 : 200).json(result.value);
  });

  const preview: RequestHandler = asyncHandler(async (req, res) => {
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    const result = await opts.preview(id, (req.body as { spec?: unknown } | undefined)?.spec, ctx);
    if (!result.ok) { sendFail(res, result); return; }
    res.json(result.value);
  });

  const file: RequestHandler = asyncHandler(async (req, res) => {
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    const rid = revisionId(req.params['rid']);
    const format = parseFileFormat(req.query['format']);
    if (!format) {
      res.status(400).json({ error: `The format must be one of ${DECK_FILE_FORMATS.join(', ')}; leave it out for the PowerPoint file.` });
      return;
    }
    let out: DeckRevisionFile | null;
    try {
      out = await opts.file(id, rid, ctx, format);
    } catch (error) {
      if (error instanceof DeckRenderBudgetError) { res.status(503).json({ error: error.message }); return; }
      throw error;
    }
    if (!out) throw new NotFoundError('revision not found');
    sendDeckFile(res, out);
  });

  /** 201 with the new revision, the touched slides and their layout findings; 409 on a stale base or a locked slide. */
  const operations: RequestHandler = asyncHandler(async (req, res) => {
    if (!opts.operations) throw new NotFoundError('edit operations are not available for this deck');
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    if (opts.saveGuard) await opts.saveGuard(req, ctx, id);
    const result = await opts.operations(id, (req.body ?? {}) as Record<string, unknown>, ctx, req);
    if (!result.ok) { sendFail(res, result); return; }
    res.status(201).json(result.value);
  });

  /** 200 with the reply and the proposed operations, checked but not saved; a refused list carries `refusal`. */
  const propose: RequestHandler = asyncHandler(async (req, res) => {
    if (!opts.propose) throw new NotFoundError('edit proposals are not available for this deck');
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    if (opts.saveGuard) await opts.saveGuard(req, ctx, id);
    const result = await opts.propose(id, (req.body ?? {}) as Record<string, unknown>, ctx, req);
    if (!result.ok) { sendFail(res, result); return; }
    res.status(200).json(result.value);
  });

  const chartReports: RequestHandler = asyncHandler(async (req, res) => {
    if (!opts.chartReports) throw new NotFoundError('chart reports are not available for this deck');
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    const out = await opts.chartReports(id, ctx, req);
    if (out === null) throw new NotFoundError('deck not found');
    res.json(out);
  });

  /**
   * A picture for the deck's slides (ledger K-1): the raw PNG or JPEG body, by whoever may save the deck
   * (`saveGuard`, so a tenant without one takes no uploads). 201 with the asset id a slide's `image.assetId` names.
   */
  const uploadImageHandler: RequestHandler = asyncHandler(async (req, res) => {
    if (!opts.tenant || !opts.saveGuard) throw new NotFoundError('pictures are not available for this deck');
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    await opts.saveGuard(req, ctx, id);
    if (!(await opts.detail(id, ctx))) throw new NotFoundError('deck not found');
    const checked = checkDeckImageUpload(req.headers['content-type'], req.body);
    if (!checked.ok) { res.status(checked.status).json({ error: checked.reason }); return; }
    const store = deckAssets();
    const existing = await store.get(opts.tenant, id, checked.assetId);
    if (!existing) {
      if (await store.count(opts.tenant, id) >= DECK_ASSET_MAX_PER_DECK) {
        res.status(409).json({ error: `A deck holds at most ${DECK_ASSET_MAX_PER_DECK} pictures.` });
        return;
      }
      await store.put(opts.tenant, id, checked.assetId, checked.asset);
    }
    res.status(existing ? 200 : 201).json({ assetId: checked.assetId, contentType: checked.asset.contentType, width: checked.width, height: checked.height, bytes: checked.asset.bytes.length });
  });
  // Only picture types reach the raw parser; anything else arrives unparsed and is refused with a 415 above.
  const uploadImage: RequestHandler[] = [express.raw({ type: [...DECK_ASSET_TYPES], limit: DECK_ASSET_MAX_BYTES + 1024 }), uploadImageHandler];

  /** One of the deck's pictures, to whoever may open the deck (its read rule, asked again on every read); never a public address. */
  const image: RequestHandler = asyncHandler(async (req, res) => {
    if (!opts.tenant) throw new NotFoundError('picture not found');
    const id = deckId(req.params['id']);
    const ctx = await ctxFor(req, id);
    if (!(await opts.detail(id, ctx))) throw new NotFoundError('deck not found');
    const assetId = req.params['assetId'];
    if (!isDeckAssetId(assetId)) throw new NotFoundError('picture not found');
    const asset = await deckAssets().get(opts.tenant, id, assetId);
    if (!asset) throw new NotFoundError('picture not found');
    res.setHeader('Content-Type', asset.contentType);
    res.setHeader('Content-Length', String(asset.bytes.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.end(asset.bytes);
  });

  return { detail, spec, save, revise, preview, file, operations, propose, chartReports, uploadImage, image, deckId, revisionId, ctxFor };
}

/**
 * The template reads every deck tenant serves (`GET /deck-templates`,
 * `GET /deck-templates/:templateId`, `GET /deck-layouts`), previewed in
 * `tenant`'s theme. Each tenant router declares the paths behind its read gate.
 */
export function makeTemplateHandlers(tenant: DeckHostTenant) {
  const list: RequestHandler = (_req, res) => { res.json(listTemplates(tenant)); };
  const read: RequestHandler = (req, res) => {
    const out = readTemplate(tenant, String(req.params['templateId'] ?? ''));
    if (!out) { res.status(404).json({ error: 'template not found' }); return; }
    res.json(out);
  };
  // The gallery's layouts, plus the engine's icon and graphic catalogues for the editor's pickers (the browser never loads the engine).
  const layouts: RequestHandler = (_req, res) => { res.json({ ...listLayouts(tenant), ...DECK_PICKER_CATALOGUES }); };
  return { list, read, layouts };
}

// The asset library — /api/library.
//
// One catalog for every kind of instruction the fleet runs on: agent system
// prompts, prompts a person invokes, evaluators a pipeline calls. Runbooks, not this catalog, are the only place
// procedures live. Reads are open to
// the tenant, because knowing what the org's agents can be asked to do is not
// privileged — authoring and deploying are (routes/prompt-history.ts,
// canary-library.ts).

import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { AppError, asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { requireAction } from '../lib/authz.js';
import {
  listAssets, getAsset, relatedAssets, renameAsset, setAssetRetired, AssetNotFound, type LibraryAsset,
} from '../providers/prompt-library.js';
import {
  checkAssetName, checkLibraryOperation, libraryActionCatalogue, mapLibraryInstruction,
} from '../lib/record-actions/library-actions.js';
import { dispatchInto } from '../lib/record-actions/dispatch.js';
import { contractDrift } from '../lib/prompt-contract.js';
import { releaseGate, wasLiveBefore } from '../lib/prompt-release-gate.js';
import { evalSource } from '../providers/prompt-evals.js';

export const libraryRouter: Router = Router();

// GET /api/library?q=&kind=&tier=&role=&limit=
// Facets always describe the whole catalog, so a filter can be widened again.
libraryRouter.get('/', asyncHandler(async (req, res) => {
  const rawLimit = parseInt(String(req.query['limit'] ?? '100'), 10);
  res.json(await listAssets({
    q: String(req.query['q'] ?? ''),
    kind: String(req.query['kind'] ?? 'all'),
    tier: String(req.query['tier'] ?? 'all'),
    role: String(req.query['role'] ?? 'all'),
    status: String(req.query['status'] ?? 'all'),
    limit: Number.isNaN(rawLimit) ? 100 : rawLimit,
  }));
}));

// GET /api/library/actions — the registry section an asset's composer speaks (W-7).
libraryRouter.get('/actions', (_req, res) => { res.json({ actions: libraryActionCatalogue() }); });

// GET /api/library/:id — the asset, its release readiness, and its top-k
// neighbours (each carrying the reason it is a neighbour).
//
// Readiness is computed rather than stored: the gate is a function of the
// asset's CURRENT tier, contract, owner, evals and sign-offs, so caching it
// would let the page claim a version is shippable after the thing that made
// it shippable was taken away.
libraryRouter.get('/:id', asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const asset = await getAsset(id);
  if (!asset) throw new NotFoundError('asset not found');

  // The ASSET's kind/tier are authoritative, not the contract's copy of them.
  // Both places carry the fields (the contract travels with a version, the
  // asset is the catalog row) and a drifted copy would make the gate judge the
  // wrong tier — the one failure a release gate must never have.
  const effective = { ...asset.contract, kind: asset.kind, tier: asset.tier };

  // The same decision every release write asks (lib/prompt-release-gate.ts,
  // ledger AU-3), for the asset's current version: the checklist below is that
  // decision's own rows, so the page cannot call ready what a write refuses.
  const gate = await releaseGate(asset.id, asset.version);
  const drift = contractDrift(asset.template, effective);
  const rate = gate.meta?.evalPassRate ?? null;

  res.json({
    asset,
    readiness: {
      ok: gate.ok,
      ...(gate.ok ? {} : { reason: gate.reason }),
      tier: asset.tier,
      version: asset.version,
      // What a release of this version would stand on, and what the last one did.
      basis: gate.basis,
      releaseBasis: gate.meta?.releaseBasis ?? null,
      // Live before (promoted or superseded): going back to it is a rollback,
      // which the writes allow whatever the checks say.
      rollbackAllowed: wasLiveBefore(gate.meta),
      gate: gate.checks,
      // Named so the drawer can show the checklist rather than one verdict —
      // "not shippable" is far less useful than "not shippable BECAUSE".
      checks: {
        contractComplete: drift.undeclared.length === 0,
        undeclared: drift.undeclared,
        hasOwner: asset.ownerName != null,
        evaluated: rate != null,
        evalPassRate: rate,
        // The server's runner ('simulated' on the mock, 'none' off it until a real one exists) …
        evalSource: evalSource(),
        // … and where THIS version's recorded rate came from; only 'model' releases outside development.
        evalRateSource: gate.meta?.evalSource ?? null,
        guardrailBound: Boolean(effective.guardrailId),
        signoffs: asset.signoffs,
      },
    },
    related: await relatedAssets(id),
  });
}));

// ─── W-7: the write path — rename, retire, restore ─────────────────────────
//
// Create is Prompt Studio's ("New asset"); these are what comes after it, on
// the same gate as Prompt Studio's writes. Each answers the asset as it now
// stands, so the page shows the change without a second read.

const manage = requireAction('ManageCanary');

async function assetOr404(work: Promise<LibraryAsset>): Promise<LibraryAsset> {
  try { return await work; } catch (err) {
    if (err instanceof AssetNotFound) throw new NotFoundError('asset not found');
    // Bedrock refuses a name it will not hold (its names are letters, digits, "-" and "_").
    if ((err as { name?: string }).name === 'ValidationException') throw new ValidationError((err as Error).message);
    throw err;
  }
}

// PATCH /api/library/:id { name }
libraryRouter.patch('/:id', manage, asyncHandler(async (req, res) => {
  const name = checkAssetName((req.body as Record<string, unknown> | undefined)?.['name']);
  if (!name.ok) throw new ValidationError(name.error);
  res.json({ asset: await assetOr404(renameAsset(String(req.params['id'] ?? ''), name.value)) });
}));

// POST /api/library/:id/retire — off the shelf: the library, Prompt Studio and Search stop listing it.
libraryRouter.post('/:id/retire', manage, asyncHandler(async (req, res) => {
  res.json({ asset: await assetOr404(setAssetRetired(String(req.params['id'] ?? ''), true)) });
}));

// POST /api/library/:id/restore — back on the shelf.
libraryRouter.post('/:id/restore', manage, asyncHandler(async (req, res) => {
  res.json({ asset: await assetOr404(setAssetRetired(String(req.params['id'] ?? ''), false)) });
}));

// POST /api/library/:id/actions/proposal { instruction } — the composer's short
// instruction, mapped to one registry action and said in a plain line. Nothing
// changes until the person applies it.
libraryRouter.post('/:id/actions/proposal', manage, asyncHandler(async (req, res) => {
  const instruction = String((req.body as Record<string, unknown> | undefined)?.['instruction'] ?? '').trim();
  if (!instruction || instruction.length > 500) throw new ValidationError('instruction is required (at most 500 characters)');
  const asset = await getAsset(String(req.params['id'] ?? ''));
  if (!asset) throw new NotFoundError('asset not found');
  const op = mapLibraryInstruction(instruction);
  if (!op) {
    res.json({ operations: [], note: 'An asset takes three instructions here: rename it to a new name, retire it, or restore it. Nothing was changed.' });
    return;
  }
  const checked = checkLibraryOperation(op, asset);
  if (!checked.ok) {
    res.json({ operations: [], note: `That cannot be done: ${checked.error}. Nothing was changed.` });
    return;
  }
  res.json({ operations: [{ action: checked.value.action, args: checked.value.args, line: checked.value.def.line(checked.value.args, asset) }] });
}));

// POST /api/library/:id/actions/apply { operations } — the person applies what
// was proposed. Each operation is checked again and sent into the route above
// as the person, so the gate and the validation run as they do for a click.
libraryRouter.post('/:id/actions/apply', manage, asyncHandler(async (req: Request, res) => {
  const id = String(req.params['id'] ?? '');
  const ops = (req.body as Record<string, unknown> | undefined)?.['operations'];
  if (!Array.isArray(ops) || ops.length !== 1) throw new ValidationError('operations must hold exactly one action');
  const asset = await getAsset(id);
  if (!asset) throw new NotFoundError('asset not found');
  const checked = checkLibraryOperation(ops[0], asset);
  if (!checked.ok) throw new ValidationError(checked.error);
  const line = checked.value.def.line(checked.value.args, asset);
  const out = await dispatchInto(req, libraryRouter as unknown as RequestHandler, checked.value.def.call(checked.value.args, id));
  if (out.status >= 400) {
    const message = (out.body as { error?: string } | null)?.error ?? 'refused';
    throw new AppError(out.status, message);
  }
  res.json({ applied: line, asset: (out.body as { asset?: LibraryAsset } | null)?.asset ?? null });
}));

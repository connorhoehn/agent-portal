// The Agent library workbench — /api/library (W-7).
//
// Author, try, evaluate, release and watch one asset from its page. Reads are
// the library's (ViewLibrary); every write is authoring (ManageCanary, as
// Prompt Studio's and the rename/retire writes are). A new asset starts from
// an instruction: the agent drafts it, the person applies the proposal, then
// edits the draft in place. Release steps ask the one gate (releaseGate).

import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { requireAction, resolveSession } from '../lib/authz.js';
import { getAsset, type LibraryAsset } from '../providers/prompt-library.js';
import type { PromptVariable } from '../lib/prompt-contract.js';
import {
  addExamples, buildEvalSet, compare, createFromProposal, draftFromInstruction, duplicate, improveProposal, markRun,
  playground, releaseStep, ReleaseRefused, requestSignoff, runEvalSet, saveDraft, saveVersion, signOff, takeOwnership, workbenchView,
} from '../providers/library-workbench.js';

export const libraryWorkbenchRouter: Router = Router();
const author = requireAction('ManageCanary');

const who = (req: Request): string => { const s = resolveSession(req); return s?.name ?? s?.sub ?? 'someone'; };
const body = (req: Request): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;

async function assetOf(req: Request): Promise<LibraryAsset> {
  const asset = await getAsset(String(req.params['id'] ?? ''));
  if (!asset) throw new NotFoundError('asset not found');
  return asset;
}

// POST /api/library/new/proposal { instruction } — the agent drafts an asset; nothing is created.
libraryWorkbenchRouter.post('/new/proposal', author, asyncHandler(async (req, res) => {
  const instruction = String(body(req)['instruction'] ?? '').trim();
  if (instruction.length < 8 || instruction.length > 600) throw new ValidationError('say what the asset should do, in 8 to 600 characters');
  res.json({ proposal: draftFromInstruction(instruction), instruction });
}));

// POST /api/library/new/apply { instruction } — the person applies: the same draft is made and stored as a draft asset.
libraryWorkbenchRouter.post('/new/apply', author, asyncHandler(async (req, res) => {
  const instruction = String(body(req)['instruction'] ?? '').trim();
  if (instruction.length < 8 || instruction.length > 600) throw new ValidationError('say what the asset should do, in 8 to 600 characters');
  res.json(await createFromProposal(draftFromInstruction(instruction), instruction, who(req)));
}));

// GET /api/library/:id/workbench — the draft, versions with diffs, samples, examples, eval set, release state, story and usage.
libraryWorkbenchRouter.get('/:id/workbench', asyncHandler(async (req, res) => {
  res.json(await workbenchView(await assetOf(req)));
}));

// PUT /api/library/:id/draft { template?, variables?, samples?, note? } — edit in place.
libraryWorkbenchRouter.put('/:id/draft', author, asyncHandler(async (req, res) => {
  const b = body(req);
  const template = typeof b['template'] === 'string' ? b['template'] : undefined;
  if (template !== undefined && (!template.trim() || template.length > 20000)) throw new ValidationError('the template must hold some text (at most 20,000 characters)');
  const samples = b['samples'] && typeof b['samples'] === 'object'
    ? Object.fromEntries(Object.entries(b['samples'] as Record<string, unknown>).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v).slice(0, 8000)]))
    : undefined;
  const variables = Array.isArray(b['variables']) ? b['variables'] as PromptVariable[] : undefined;
  const note = typeof b['note'] === 'string' ? b['note'].slice(0, 400) : undefined;
  saveDraft(await assetOf(req), { ...(template !== undefined ? { template } : {}), ...(variables ? { variables } : {}), ...(samples ? { samples } : {}), ...(note !== undefined ? { note } : {}) }, who(req));
  res.json(await workbenchView(await assetOf(req)));
}));

// POST /api/library/:id/versions { note? } — the draft becomes the next numbered version.
libraryWorkbenchRouter.post('/:id/versions', author, asyncHandler(async (req, res) => {
  const note = typeof body(req)['note'] === 'string' ? String(body(req)['note']).slice(0, 400) : null;
  const out = await saveVersion(await assetOf(req), note, who(req));
  res.json({ ...out, workbench: await workbenchView(await assetOf(req)) });
}));

// POST /api/library/:id/duplicate
libraryWorkbenchRouter.post('/:id/duplicate', author, asyncHandler(async (req, res) => {
  res.json(await duplicate(await assetOf(req), who(req)));
}));

// POST /api/library/:id/playground { version: 'draft' | '<n>', inputs: [{…}] } — run without saving anything.
libraryWorkbenchRouter.post('/:id/playground', author, asyncHandler(async (req, res) => {
  res.json(await playground(await assetOf(req), String(body(req)['version'] ?? 'draft'), body(req)['inputs']));
}));

// POST /api/library/:id/compare { left, right, inputs } — two versions, the same inputs, side by side.
libraryWorkbenchRouter.post('/:id/compare', author, asyncHandler(async (req, res) => {
  const b = body(req);
  res.json(await compare(await assetOf(req), String(b['left'] ?? ''), String(b['right'] ?? 'draft'), b['inputs']));
}));

// POST /api/library/:id/examples { examples: [{ name?, inputs, expected? }] } — keep a set of inputs as the asset's examples.
libraryWorkbenchRouter.post('/:id/examples', author, asyncHandler(async (req, res) => {
  const raw = body(req)['examples'];
  if (!Array.isArray(raw) || !raw.length || raw.length > 20) throw new ValidationError('examples must be a list of 1 to 20');
  const items = raw.map((e) => {
    const r = (e ?? {}) as Record<string, unknown>;
    const inputs = Object.fromEntries(Object.entries((r['inputs'] ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v)]));
    return { inputs, ...(typeof r['name'] === 'string' ? { name: r['name'] } : {}), ...(typeof r['expected'] === 'string' ? { expected: r['expected'] } : {}) };
  });
  res.json(addExamples(await assetOf(req), items, who(req)));
}));

// POST /api/library/:id/evalset/build — grow the eval set from examples and runs marked wrong.
libraryWorkbenchRouter.post('/:id/evalset/build', author, asyncHandler(async (req, res) => {
  res.json(buildEvalSet(await assetOf(req), who(req)));
}));

// POST /api/library/:id/evalset/run { version } — run it (simulated on the mock); the rate feeds the checklist.
libraryWorkbenchRouter.post('/:id/evalset/run', author, asyncHandler(async (req, res) => {
  const version = String(body(req)['version'] ?? '').trim();
  if (!version) throw new ValidationError('version is required');
  res.json(await runEvalSet(await assetOf(req), version, who(req)));
}));

// POST /api/library/:id/runs/:runId/mark { expected, why } — a run was wrong; it becomes something to learn from.
libraryWorkbenchRouter.post('/:id/runs/:runId/mark', author, asyncHandler(async (req, res) => {
  const expected = String(body(req)['expected'] ?? '').trim();
  if (!expected) throw new ValidationError('say what it should have said');
  res.json(markRun(await assetOf(req), String(req.params['runId'] ?? ''), expected, String(body(req)['why'] ?? ''), who(req)));
}));

// POST /api/library/:id/improve/proposal — "improve this from its last failures": the next version, proposed.
libraryWorkbenchRouter.post('/:id/improve/proposal', author, asyncHandler(async (req, res) => {
  res.json(improveProposal(await assetOf(req)));
}));

// POST /api/library/:id/improve/apply — the proposal becomes the draft (nothing is released).
libraryWorkbenchRouter.post('/:id/improve/apply', author, asyncHandler(async (req, res) => {
  const asset = await assetOf(req);
  const p = improveProposal(asset);
  if (!p.template) throw new ValidationError(p.note);
  saveDraft(asset, { template: p.template, note: p.note }, who(req));
  res.json(await workbenchView(await assetOf(req)));
}));

// POST /api/library/:id/release { step: candidate | canary | promote | rollback | stop-canary, share? }
libraryWorkbenchRouter.post('/:id/release', author, asyncHandler(async (req, res) => {
  const b = body(req);
  try {
    const out = await releaseStep(await assetOf(req), String(b['step'] ?? ''), who(req), b['share'] == null ? undefined : Number(b['share']));
    res.json({ ...out, workbench: await workbenchView(await assetOf(req)) });
  } catch (err) {
    if (err instanceof ReleaseRefused) {
      res.status(409).json({ ok: false, error: err.message, unmet: err.gate.checks.filter((c) => !c.met).map((c) => c.id) });
      return;
    }
    throw err;
  }
}));

// POST /api/library/:id/signoff — sign off the newest version (never its author).
libraryWorkbenchRouter.post('/:id/signoff', author, asyncHandler(async (req, res) => {
  res.json(signOff(await assetOf(req), who(req)));
}));

// POST /api/library/:id/signoff/request — ask reviewers to sign off.
libraryWorkbenchRouter.post('/:id/signoff/request', author, asyncHandler(async (req, res) => {
  res.json(requestSignoff(await assetOf(req), who(req)));
}));

// POST /api/library/:id/owner — take ownership.
libraryWorkbenchRouter.post('/:id/owner', author, asyncHandler(async (req, res) => {
  res.json(await takeOwnership(await assetOf(req), who(req)));
}));

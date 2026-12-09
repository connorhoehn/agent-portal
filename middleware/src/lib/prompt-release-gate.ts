// The release gate's IO (ledger AU-3): gathers the facts `decideRelease`
// judges for one prompt version, and records what a release stood on.
//
// Every write that moves a prompt version toward traffic asks `releaseGate`:
//   POST /api/iq/prompts/:agent/candidate            (routes/prompt-pointers.ts)
//   POST /api/iq/prompts/:agent/promote              (routes/prompt-pointers.ts)
//   POST /api/iq/prompts/experiments/:id/complete    (routes/prompt-history.ts, a PROMOTE outcome)
// and GET /api/library/:id shows the same decision as its checklist. A refusal
// is a 409 listing the unmet checks (`sendReleaseRefusal`).
//
// Facts: the asset (tier, contract, owner, sign-offs) from the library
// catalog; the version's template from Bedrock (the mock's Prompt Studio
// offline); the version's eval rate and its per-row source from
// observability.prompt_version_meta (the `prompt-lifecycle` fixture offline).

import type { Response } from 'express';
import { BedrockAgentClient, GetPromptCommand } from '@aws-sdk/client-bedrock-agent';
import { config } from '../config.js';
import { exec } from '../providers/aurora.js';
import { getAsset, type LibraryAsset } from '../providers/prompt-library.js';
import { findMockPrompt, MOCK_PROMPT_LIBRARY } from '../mock/canary-library.js';
import { mockGetLifecycle, mockPatchLifecycle } from '../mock/prompt-pointers.js';
import { insecureDevMode } from './insecure-dev-mode.js';
import {
  decideRelease, EMPTY_CONTRACT, type EvalRateSource, type ReleaseBasis, type ReleaseDecision,
} from './prompt-contract.js';

export interface VersionMeta {
  lifecycleStatus: string;
  evalPassRate: number | null;
  evalSource: EvalRateSource | null;
  releaseBasis: ReleaseBasis | null;
}

const RATE_SOURCES: readonly EvalRateSource[] = ['model', 'simulated', 'manual'];
const BASES: readonly ReleaseBasis[] = ['model', 'simulated'];

const sp = (name: string, value: string) => ({ name, value: { stringValue: value } });

/** The version's meta row, or null when there is none (or it cannot be read: the gate then refuses). */
export async function readVersionMeta(promptId: string, version: string): Promise<VersionMeta | null> {
  if (config.mock.aurora) {
    const row = mockGetLifecycle(promptId, version);
    return row ? {
      lifecycleStatus: row.lifecycleStatus, evalPassRate: row.evalPassRate,
      evalSource: row.evalSource, releaseBasis: row.releaseBasis,
    } : null;
  }
  const rows = await exec(
    `SELECT lifecycle_status, eval_pass_rate, eval_source, release_basis
       FROM observability.prompt_version_meta WHERE prompt_id = :promptId AND version = :version`,
    [sp('promptId', promptId), sp('version', version)],
  ).catch((err: Error) => {
    console.warn('[release-gate] prompt_version_meta unreadable, refusing:', err.message);
    return [] as Record<string, unknown>[];
  });
  const r = rows[0];
  if (!r) return null;
  const rate = r['eval_pass_rate'];
  const src = String(r['eval_source'] ?? '');
  const basis = String(r['release_basis'] ?? '');
  return {
    lifecycleStatus: String(r['lifecycle_status'] ?? 'published'),
    evalPassRate: rate == null ? null : Number(rate),
    evalSource: (RATE_SOURCES as readonly string[]).includes(src) ? src as EvalRateSource : null,
    releaseBasis: (BASES as readonly string[]).includes(basis) ? basis as ReleaseBasis : null,
  };
}

/** Offline, a Prompt Studio prompt (`mock-<agent>-system-prompt`) is described
 *  by the governed library row named after its Bedrock name; live the ids are
 *  the same Bedrock id, so the plain lookup is the whole of it. */
async function assetForPrompt(promptId: string): Promise<LibraryAsset | null> {
  const direct = await getAsset(promptId).catch(() => null);
  if (direct || !config.mock.agentcore) return direct;
  const studio = findMockPrompt(promptId);
  return studio ? getAsset(studio.name).catch(() => null) : null;
}

let _bedrock: BedrockAgentClient | null = null;
const bedrock = (): BedrockAgentClient => (_bedrock ??= new BedrockAgentClient({ region: config.region }));

async function versionTemplate(promptId: string, version: string, asset: LibraryAsset | null): Promise<string | null> {
  if (version === 'DRAFT') return null;
  if (config.mock.agentcore) {
    const studio = findMockPrompt(promptId)?.versions.find((v) => v.version === version)?.variant.templateText;
    if (studio != null) return studio;
    // A governed library row carries its current version's template; a seeded
    // system prompt's row leaves it to the Studio prompt it describes (by name).
    if (!asset || asset.id !== promptId || asset.version !== version) return null;
    if (asset.template.trim()) return asset.template;
    return MOCK_PROMPT_LIBRARY.find((p) => p.name === promptId)?.versions.find((v) => v.version === 'DRAFT')?.variant.templateText ?? null;
  }
  try {
    const out = await bedrock().send(new GetPromptCommand({ promptIdentifier: promptId, promptVersion: version }));
    return out.variants?.[0]?.templateConfiguration?.text?.text ?? null;
  } catch (err) {
    if ((err as { name?: string }).name === 'ResourceNotFoundException') return null;
    throw err;
  }
}

export interface GateOutcome extends ReleaseDecision {
  promptId: string;
  version: string;
  meta: VersionMeta | null;
}

/** May this version move toward traffic? The one gate (ledger AU-3). */
export async function releaseGate(promptId: string, version: string): Promise<GateOutcome> {
  const asset = await assetForPrompt(promptId);
  const [template, meta] = await Promise.all([versionTemplate(promptId, version, asset), readVersionMeta(promptId, version)]);
  // The ASSET's kind/tier are authoritative, not the contract's copy of them.
  const contract = asset ? { ...asset.contract, kind: asset.kind, tier: asset.tier } : EMPTY_CONTRACT;
  const decision = decideRelease({
    contract, template, version,
    hasOwner: asset?.ownerName != null,
    signoffs: asset?.signoffs ?? 0,
    evalPassRate: meta?.evalPassRate ?? null,
    evalRateSource: meta?.evalSource ?? null,
    devMode: insecureDevMode(),
  });
  return { ...decision, promptId, version, meta };
}

/** A version that was live before (promoted, or superseded by a later one): going back to it is a rollback, always allowed. */
export function wasLiveBefore(meta: VersionMeta | null): boolean {
  return meta?.lifecycleStatus === 'promoted' || meta?.lifecycleStatus === 'superseded';
}

/** Record what a release stood on, on the version's own row (shown on the page and in its history). */
export async function recordReleaseBasis(promptId: string, version: string, basis: ReleaseBasis): Promise<void> {
  if (config.mock.aurora) { mockPatchLifecycle(promptId, version, { releaseBasis: basis }); return; }
  await exec(
    `INSERT INTO observability.prompt_version_meta (prompt_id, version, lifecycle_status, release_basis)
     VALUES (:promptId, :version, 'published', :basis)
     ON CONFLICT (prompt_id, version) DO UPDATE SET release_basis = EXCLUDED.release_basis`,
    [sp('promptId', promptId), sp('version', version), sp('basis', basis)],
  );
}

/** The 409 a refused release answers: the reason and every unmet check by id. */
export function sendReleaseRefusal(res: Response, gate: GateOutcome, action: string): void {
  res.status(409).json({
    ok: false,
    code: 'release_refused',
    // Every unmet check, in the checklist's order, so a person sees all of what to fix at once.
    error: `${action}: version ${gate.version} cannot be released: ${gate.unmet.map((c) => c.detail ?? c.label).join('; ')}. Nothing was written.`,
    promptId: gate.promptId,
    version: gate.version,
    unmet: gate.unmet.map((c) => ({ id: c.id, label: c.label, ...(c.detail ? { detail: c.detail } : {}) })),
  });
}

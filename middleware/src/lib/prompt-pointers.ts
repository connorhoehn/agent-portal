// DE-4 prompt promotion, BFF half: the pointer model, the planners and the
// IO behind `routes/prompt-pointers.ts`.
//
// A pointer per agent is the alias (Bedrock Prompt Management has none):
//   /orgiq/prompts/<agent>/live       {"promptId":"…","version":"7"}
//   /orgiq/prompts/<agent>/candidate  {"promptId":"…","version":"8","weight":10}
// `agents/_shared/prompt_source.py` reads them. The planners mirror
// `infra/lib/prompt-pointers.ts` (same refusals, same lifecycle transitions);
// they return data and never touch AWS. Offline (`config.mock.agentcore` /
// `config.mock.aurora`) the IO goes to `mock/prompt-pointers.ts`.

import {
  SSMClient, GetParametersCommand, PutParameterCommand, DeleteParameterCommand,
} from '@aws-sdk/client-ssm';
import { BedrockAgentClient, GetPromptCommand, ListPromptsCommand } from '@aws-sdk/client-bedrock-agent';
import { config } from '../config.js';
import { exec } from '../providers/aurora.js';
import { MOCK_PROMPT_LIBRARY } from '../mock/canary-library.js';
import {
  mockReadPointers, mockSetLifecycle, mockWritePointers, type PointerRef,
} from '../mock/prompt-pointers.js';

export type LifecycleStatus = 'draft' | 'published' | 'deployed' | 'promoted' | 'rolled_back' | 'superseded';
export interface Pointer extends PointerRef {}
export interface CurrentPointers { live: Pointer | null; candidate: Pointer | null }
export interface Transition { promptId: string; version: string; lifecycleStatus: LifecycleStatus }
export interface PointerPlan {
  action: 'candidate' | 'promote' | 'rollback';
  agent: string;
  writes: Array<{ kind: 'live' | 'candidate'; pointer: Pointer }>;
  deletes: Array<'live' | 'candidate'>;
  transitions: Transition[];
  refused?: string;
  notes: string[];
}

export const PREFIX = 'orgiq';
export const DEFAULT_CANDIDATE_WEIGHT = 10;
export const AGENT_RE = /^[a-z][a-z0-9-]{0,39}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const VERSION_RE = /^[1-9]\d*$/;

export const pointerNames = (agent: string): { live: string; candidate: string } => ({
  live: `/${PREFIX}/prompts/${agent}/live`,
  candidate: `/${PREFIX}/prompts/${agent}/candidate`,
});

export function parsePointer(raw: unknown, candidate = false): Pointer | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let doc: unknown;
  try { doc = JSON.parse(raw); } catch { return null; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const o = doc as Record<string, unknown>;
  if (typeof o['promptId'] !== 'string' || !ID_RE.test(o['promptId'])) return null;
  const v = typeof o['version'] === 'number' ? String(o['version']) : o['version'];
  if (typeof v !== 'string') return null;
  const version = v.trim().toUpperCase() === 'DRAFT' ? 'DRAFT' : v.trim();
  if (version !== 'DRAFT' && !VERSION_RE.test(version)) return null;
  if (!candidate) return { promptId: o['promptId'], version };
  const weight = o['weight'] ?? 0;
  if (typeof weight !== 'number' || !Number.isInteger(weight) || weight < 0 || weight > 100) return null;
  return { promptId: o['promptId'], version, weight };
}

const serialize = (p: Pointer): string => JSON.stringify(
  p.weight === undefined ? { promptId: p.promptId, version: p.version } : { promptId: p.promptId, version: p.version, weight: p.weight },
);

function deployable(version: string, what: string): string | undefined {
  if (version === 'DRAFT') return `${what}: DRAFT is the studio working copy and is never deployable; publish a version first`;
  if (!VERSION_RE.test(version)) return `${what}: "${version}" is not a numbered Bedrock prompt version`;
  return undefined;
}

/** The pointer plan's own refusals (shape, conflicts). The release gate
 *  (lib/prompt-release-gate.ts) is asked by the route, after these. */
export function planCandidate(input: {
  agent: string; current: CurrentPointers; promptId: string; version: string; weight?: number;
}): PointerPlan {
  const weight = input.weight ?? DEFAULT_CANDIDATE_WEIGHT;
  const base = { action: 'candidate' as const, agent: input.agent, writes: [], deletes: [], transitions: [], notes: [] };
  const bad = deployable(input.version, 'candidate');
  if (bad) return { ...base, refused: bad };
  if (!ID_RE.test(input.promptId)) return { ...base, refused: `candidate: "${input.promptId}" is not a prompt id` };
  if (!Number.isInteger(weight) || weight < 1 || weight > 100) return { ...base, refused: `candidate: weight must be 1–100 (got ${weight})` };
  const { live, candidate } = input.current;
  if (live && live.promptId === input.promptId && live.version === input.version) return { ...base, refused: `candidate: version ${input.version} is already live` };
  if (live && live.promptId !== input.promptId) return { ...base, refused: `candidate: live points at prompt ${live.promptId}, not ${input.promptId}; one prompt per agent` };
  if (candidate) return { ...base, refused: `candidate: ${candidate.version} is already the candidate (weight ${candidate.weight}); promote or roll it back first` };
  return {
    ...base,
    writes: [{ kind: 'candidate', pointer: { promptId: input.promptId, version: input.version, weight } }],
    transitions: [{ promptId: input.promptId, version: input.version, lifecycleStatus: 'deployed' }],
    notes: [live ? `live stays ${live.version}; ${weight}% of invocations serve ${input.version}` : `no live pointer: ${weight}% of invocations leave the baked prompt`],
  };
}

export function planPromote(input: { agent: string; current: CurrentPointers }): PointerPlan {
  const base = { action: 'promote' as const, agent: input.agent, writes: [], deletes: [], transitions: [], notes: [] };
  const cand = input.current.candidate;
  if (!cand) return { ...base, refused: 'promote: no candidate pointer; nothing to promote' };
  const bad = deployable(cand.version, 'promote');
  if (bad) return { ...base, refused: bad };
  const live = input.current.live;
  const transitions: Transition[] = [{ promptId: cand.promptId, version: cand.version, lifecycleStatus: 'promoted' }];
  if (live && live.version !== 'DRAFT') transitions.push({ promptId: live.promptId, version: live.version, lifecycleStatus: 'superseded' });
  return {
    ...base,
    writes: [{ kind: 'live', pointer: { promptId: cand.promptId, version: cand.version } }],
    deletes: ['candidate'],
    transitions,
    notes: [live ? `live ${live.version} → ${cand.version}` : `live set to ${cand.version} (was absent)`],
  };
}

export function planRollback(input: { agent: string; current: CurrentPointers }): PointerPlan {
  const base = { action: 'rollback' as const, agent: input.agent, writes: [], deletes: [], transitions: [], notes: [] };
  const cand = input.current.candidate;
  if (!cand) return { ...base, refused: 'rollback: no candidate pointer; nothing to roll back' };
  return {
    ...base,
    deletes: ['candidate'],
    transitions: cand.version === 'DRAFT' ? [] : [{ promptId: cand.promptId, version: cand.version, lifecycleStatus: 'rolled_back' }],
    notes: [input.current.live ? `live stays ${input.current.live.version}` : 'no live pointer: the fleet keeps its baked prompt'],
  };
}

// ─── IO ──────────────────────────────────────────────────────────────────────

let _ssm: SSMClient | null = null;
const ssm = (): SSMClient => (_ssm ??= new SSMClient({ region: config.region }));
let _agent: BedrockAgentClient | null = null;
const bedrock = (): BedrockAgentClient => (_agent ??= new BedrockAgentClient({ region: config.region }));

export async function readPointers(agent: string): Promise<CurrentPointers> {
  if (config.mock.agentcore) return mockReadPointers(agent);
  const names = pointerNames(agent);
  const out = await ssm().send(new GetParametersCommand({ Names: [names.live, names.candidate] }));
  const by = new Map((out.Parameters ?? []).map((p) => [p.Name, p.Value]));
  return { live: parsePointer(by.get(names.live)), candidate: parsePointer(by.get(names.candidate), true) };
}

/** Apply a plan's parameter writes and deletes. Never called for a refused plan. */
export async function applyPointerPlan(plan: PointerPlan): Promise<void> {
  if (plan.refused) throw new Error(plan.refused);
  if (config.mock.agentcore) {
    const patch: { live?: Pointer | null; candidate?: Pointer | null } = {};
    for (const w of plan.writes) patch[w.kind] = { ...w.pointer };
    for (const d of plan.deletes) patch[d] = null;
    mockWritePointers(plan.agent, patch);
    return;
  }
  const names = pointerNames(plan.agent);
  for (const w of plan.writes) {
    await ssm().send(new PutParameterCommand({ Name: names[w.kind], Type: 'String', Overwrite: true, Value: serialize(w.pointer) }));
  }
  for (const d of plan.deletes) {
    try { await ssm().send(new DeleteParameterCommand({ Name: names[d] })); }
    catch (err) { if ((err as { name?: string }).name !== 'ParameterNotFound') throw err; }
  }
}

/** Record the lifecycle transitions (prompt_version_meta). */
export async function recordTransitions(transitions: Transition[]): Promise<void> {
  for (const t of transitions) {
    if (config.mock.aurora) { mockSetLifecycle(t.promptId, t.version, t.lifecycleStatus); continue; }
    const stamp = t.lifecycleStatus === 'deployed' ? ', deployed_at = now()' : t.lifecycleStatus === 'superseded' ? ', superseded_at = now()' : '';
    await exec(
      'INSERT INTO observability.prompt_version_meta (prompt_id, version, lifecycle_status) VALUES (:promptId, :version, :status) '
      + `ON CONFLICT (prompt_id, version) DO UPDATE SET lifecycle_status = EXCLUDED.lifecycle_status${stamp}`,
      [
        { name: 'promptId', value: { stringValue: t.promptId } },
        { name: 'version', value: { stringValue: t.version } },
        { name: 'status', value: { stringValue: t.lifecycleStatus } },
      ],
    );
  }
}

/** The Bedrock prompt id for an agent's `orgiq-<agent>-system-prompt`, or null. */
export async function findPromptId(agent: string): Promise<string | null> {
  const name = `${PREFIX}-${agent}-system-prompt`;
  if (config.mock.agentcore) return MOCK_PROMPT_LIBRARY.find((p) => p.name === name)?.id ?? null;
  let token: string | undefined;
  do {
    const out = await bedrock().send(new ListPromptsCommand({ maxResults: 100, ...(token ? { nextToken: token } : {}) }));
    const hit = out.promptSummaries?.find((p) => p.name === name);
    if (hit?.id) return hit.id;
    token = out.nextToken;
  } while (token);
  return null;
}

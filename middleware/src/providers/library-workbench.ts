// The Agent library workbench (W-7): author, try, evaluate, release and watch
// one asset from its own page.
//
// Every release write asks the one gate (`releaseGate`, ledger AU-3), so the
// release path here cannot do what the checklist refuses. Authoring writes the
// catalog's governed row (offline: the `library-assets` fixture) so the
// library list, Search and the gate all read the version a person just saved.
//
// Where it runs: on the mock plane everything works, with the offline model
// (mock/library-model.ts) answering the playground and the eval runner, every
// answer labelled simulated. Off the mock the playground calls Nova Lite
// through Bedrock Converse; the authoring and release writes answer 503 until
// the workbench has a durable store (ledger W-7, P-23).

import { config } from '../config.js';
import { AppError, ValidationError } from '../lib/async-handler.js';
import { releaseGate, recordReleaseBasis, type GateOutcome } from '../lib/prompt-release-gate.js';
import type { PromptVariable } from '../lib/prompt-contract.js';
import { converseOnce } from '../lib/interviews/bedrock.js';
import { noteSearchWrite } from '../lib/search-index/writes.js';
import { clock } from '../mock/core/index.js';
import { mockDraftAsset, mockImproveTemplate, mockModelAnswer, renderTemplate, type DraftProposal, type FailureNote } from '../mock/library-model.js';
import { libraryWorkbench, type WbEvent, type WbEventKind, type WbRecord, type WbRun } from '../mock/library-workbench.js';
import { mockAddGovernedRow, mockGovernedRow } from '../mock/prompt-library.js';
import { mockPatchLifecycle, mockSetLifecycle } from '../mock/prompt-pointers.js';
import { promptEvalCases, promptEvalRuns } from '../mock/prompt-evals.js';
import { getAsset, type LibraryAsset, type LibraryAssetRow } from './prompt-library.js';
import { runEvals, type EvalCase, type EvalRun } from './prompt-evals.js';

const WRITES_UNAVAILABLE = 'The library workbench has no durable store on this server yet, so authoring and release writes are not available here. They work on a local mock run.';
const liveRecords: WbRecord[] = [];
const records = (): WbRecord[] => (config.mock.aurora ? libraryWorkbench.rows() : liveRecords);
function requireWorkbenchStore(): void { if (!config.mock.aurora) throw new AppError(503, WRITES_UNAVAILABLE); }

// ─── Records ────────────────────────────────────────────────────────────────

const numeric = (v: string): number => (/^\d+$/.test(v) ? Number(v) : 0);

function samplesFor(vars: PromptVariable[]): Record<string, string> {
  return Object.fromEntries(vars.map((v) => [v.name, v.default ?? v.options?.[0] ?? '']));
}

/** The asset's workbench record, made from the catalog row the first time it is opened. */
export function recordFor(asset: LibraryAsset): WbRecord {
  const all = records();
  let rec = all.find((r) => r.assetId === asset.id);
  if (!rec) {
    rec = {
      assetId: asset.id, versions: [], draft: null, samples: samplesFor(asset.contract.variables), examples: [], events: [], runs: [],
      live: ['promoted', 'deployed'].includes(asset.lifecycleStatus) ? asset.version : null,
      candidate: null, canary: null, signedOffBy: [], signoffRequestedFrom: [],
    };
    all.push(rec);
  }
  // A catalog version the workbench has not seen (made in Prompt Studio, or before the workbench) is imported as it stands.
  if (asset.version !== 'DRAFT' && !rec.versions.some((v) => v.version === asset.version) && asset.template.trim()) {
    rec.versions.push({
      version: asset.version, template: asset.template, variables: asset.contract.variables,
      note: 'The version the catalog held when the workbench first opened it.', author: asset.ownerName ?? 'someone', createdAt: asset.updatedAt,
    });
    rec.versions.sort((a, b) => numeric(a.version) - numeric(b.version));
  }
  return rec;
}

function event(rec: WbRecord, by: string, kind: WbEventKind, version: string | null, line: string): WbEvent {
  const e: WbEvent = { id: `ev-${rec.assetId}-${rec.events.length + 1}-${Date.now() % 100000}`, at: clock.nowIso(), by, kind, version, line };
  rec.events.push(e);
  return e;
}

const latest = (rec: WbRecord) => rec.versions[rec.versions.length - 1] ?? null;

/** The text the person is editing: the draft, else the newest version. */
function workingCopy(rec: WbRecord, asset: LibraryAsset): { template: string; variables: PromptVariable[] } {
  if (rec.draft) return { template: rec.draft.template, variables: rec.draft.variables };
  const v = latest(rec);
  return v ? { template: v.template, variables: v.variables } : { template: asset.template, variables: asset.contract.variables };
}

function templateOf(rec: WbRecord, asset: LibraryAsset, version: string): { template: string; variables: PromptVariable[] } {
  if (version === 'draft') return workingCopy(rec, asset);
  const v = rec.versions.find((x) => x.version === version);
  if (!v) throw new ValidationError(`version ${version} does not exist`);
  return { template: v.template, variables: v.variables };
}

// ─── Diff ───────────────────────────────────────────────────────────────────

/** A unified diff of two templates, git-shaped so DiffViewer reads it. */
export function unifiedDiff(before: string, after: string, from: string, to: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length; const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) {
    lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  const out: string[] = [];
  let i = 0; let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { out.push(` ${a[i]}`); i += 1; j += 1; }
    else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) { out.push(`+${b[j]}`); j += 1; }
    else { out.push(`-${a[i]}`); i += 1; }
  }
  return [`diff --git a/${from} b/${to}`, `--- a/${from}`, `+++ b/${to}`, `@@ -1,${n} +1,${m} @@`, ...out].join('\n');
}

/** "What changed", proposed from the diff for a person to keep or rewrite. */
export function describeChange(before: { template: string; variables: PromptVariable[] }, after: { template: string; variables: PromptVariable[] }): string {
  const a = new Set(before.template.split('\n').map((l) => l.trim()).filter(Boolean));
  const b = new Set(after.template.split('\n').map((l) => l.trim()).filter(Boolean));
  const added = [...b].filter((l) => !a.has(l));
  const removed = [...a].filter((l) => !b.has(l));
  const va = new Set(before.variables.map((v) => v.name));
  const vb = new Set(after.variables.map((v) => v.name));
  const parts: string[] = [];
  const newVars = [...vb].filter((v) => !va.has(v));
  const goneVars = [...va].filter((v) => !vb.has(v));
  if (newVars.length) parts.push(`adds the input${newVars.length > 1 ? 's' : ''} ${newVars.join(', ')}`);
  if (goneVars.length) parts.push(`drops ${goneVars.join(', ')}`);
  const rule = added.find((l) => l.startsWith('- ')) ?? added[0];
  if (rule) parts.push(`adds "${rule.replace(/^- /, '').slice(0, 90)}"${added.length > 1 ? ` and ${added.length - 1} more line${added.length > 2 ? 's' : ''}` : ''}`);
  if (removed.length) parts.push(`removes ${removed.length} line${removed.length > 1 ? 's' : ''}`);
  if (!parts.length) return 'No change to the text.';
  const s = parts.join('; ');
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

// ─── The view ───────────────────────────────────────────────────────────────

const CONSUMER_KINDS: Array<{ prefix: string; kind: string }> = [
  { prefix: 'bot:', kind: 'Bot' }, { prefix: 'pipeline:', kind: 'Pipeline' }, { prefix: 'runbook:', kind: 'Runbook' },
  { prefix: 'endpoint:', kind: 'Endpoint' }, { prefix: 'portal:', kind: 'Portal' }, { prefix: 'orgiq-', kind: 'Agent' },
];
const readable = (s: string): string => s.replace(/^[a-z]+:/, '').replace(/^orgiq-/, '').replace(/[-_]/g, ' ');
function consumer(id: string): { id: string; kind: string; name: string } {
  const k = CONSUMER_KINDS.find((c) => id.startsWith(c.prefix));
  const name = id.startsWith('endpoint:') ? id.slice('endpoint:'.length) : id === 'portal:studio' ? 'Prompt Studio' : readable(id);
  return { id, kind: k?.kind ?? 'Other', name: name.charAt(0).toUpperCase() + name.slice(1) };
}

export function stageOf(rec: WbRecord): { stage: 'draft' | 'saved' | 'candidate' | 'canary' | 'live'; line: string } {
  const newest = latest(rec)?.version ?? null;
  if (rec.canary) return { stage: 'canary', line: `v${rec.canary.version} serves ${rec.canary.share}% of calls; v${rec.live ?? '?'} serves the rest.` };
  if (rec.candidate) return { stage: 'candidate', line: `v${rec.candidate} is the candidate; v${rec.live ?? 'none'} is live.` };
  if (newest && rec.live === newest && !rec.draft) return { stage: 'live', line: `v${newest} is live.` };
  if (newest && newest !== rec.live) return { stage: 'saved', line: `v${newest} is saved and not released${rec.live ? `; v${rec.live} is live` : ''}.` };
  return { stage: rec.live ? 'live' : 'draft', line: rec.draft ? `A draft is open${rec.live ? `; v${rec.live} is live` : ''}.` : rec.live ? `v${rec.live} is live.` : 'Not released yet.' };
}

export async function workbenchView(asset: LibraryAsset) {
  const rec = recordFor(asset);
  const versions = rec.versions.map((v, n) => {
    const prev = rec.versions[n - 1];
    return { ...v, diff: prev ? unifiedDiff(prev.template, v.template, `v${prev.version}`, `v${v.version}`) : null, live: rec.live === v.version, wasLive: rec.events.some((e) => e.kind === 'promoted' && e.version === v.version) };
  }).reverse();
  const working = workingCopy(rec, asset);
  const newest = latest(rec);
  const draft = rec.draft ? {
    ...rec.draft,
    diff: newest ? unifiedDiff(newest.template, rec.draft.template, `v${newest.version}`, 'draft') : null,
    proposedNote: rec.draft.note ?? (newest ? describeChange(newest, rec.draft) : 'First version.'),
  } : null;
  const cases = config.mock.aurora ? promptEvalCases.rows().filter((c) => c.assetId === asset.id) : [];
  const runs = rec.runs.slice().sort((a, b) => b.at.localeCompare(a.at));
  const weekAgo = clock.hoursAgo(24 * 7);
  const week = runs.filter((r) => r.at >= weekAgo);
  const consumers = [...new Set([...asset.usedBy, ...runs.map((r) => r.consumer).filter((c) => c !== 'playground')])].map(consumer);
  const failures = runs.filter((r) => !r.ok);
  return {
    working: { template: working.template, variables: working.variables },
    draft, versions,
    samples: { ...samplesFor(working.variables), ...rec.samples },
    examples: rec.examples,
    evalSet: cases.map((c) => ({ id: c.id, name: c.name, source: c.source ?? 'written by hand', variables: c.variables, expects: c.assertions.map((a) => a.description ?? `${a.kind} ${a.value}`) })),
    release: {
      ...stageOf(rec), live: rec.live, candidate: rec.candidate, canary: rec.canary, newest: newest?.version ?? null,
      signedOffBy: rec.signedOffBy, signoffRequestedFrom: rec.signoffRequestedFrom,
      rollbackTo: previousLive(rec),
    },
    story: rec.events.slice().sort((a, b) => b.at.localeCompare(a.at)),
    usage: {
      consumers,
      recentRuns: runs.slice(0, 12),
      week: {
        runs: week.length, failed: week.filter((r) => !r.ok).length,
        costUsd: Number(week.reduce((s, r) => s + r.costUsd, 0).toFixed(5)),
        avgLatencyMs: week.length ? Math.round(week.reduce((s, r) => s + r.latencyMs, 0) / week.length) : null,
      },
      failuresToLearnFrom: failures.filter((r) => r.expected).length,
    },
  };
}

function previousLive(rec: WbRecord): string | null {
  const promoted = rec.events.filter((e) => (e.kind === 'promoted' || e.kind === 'rolled_back') && e.version && e.version !== rec.live)
    .sort((a, b) => b.at.localeCompare(a.at));
  return promoted[0]?.version ?? null;
}

// ─── The catalog row ────────────────────────────────────────────────────────

function governed(id: string): LibraryAssetRow {
  const row = mockGovernedRow(id);
  if (!row) throw new AppError(404, 'asset not found');
  return row;
}

// ─── Authoring ──────────────────────────────────────────────────────────────

export function saveDraft(asset: LibraryAsset, patch: { template?: string; variables?: PromptVariable[]; samples?: Record<string, string>; note?: string | null }, by: string) {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  if (patch.samples) rec.samples = { ...rec.samples, ...patch.samples };
  if (patch.template !== undefined || patch.variables !== undefined || patch.note !== undefined) {
    const base = workingCopy(rec, asset);
    const template = patch.template ?? base.template;
    // Variables follow the text: a {{name}} the template now uses is declared, one it dropped is removed.
    const used = [...new Set([...template.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1] ?? ''))];
    const declared = patch.variables ?? base.variables;
    const variables = used.map((name) => declared.find((v) => v.name === name)
      ?? { name, type: 'text' as const, required: true, source: 'caller' as const, description: 'Added from the template' });
    const firstDraft = !rec.draft;
    rec.draft = { template, variables, note: patch.note ?? rec.draft?.note ?? null, updatedAt: clock.nowIso(), updatedBy: by };
    if (firstDraft) event(rec, by, 'draft', null, `${by} opened a draft${latest(rec) ? ` from v${latest(rec)!.version}` : ''}.`);
  }
  return rec;
}

export async function saveVersion(asset: LibraryAsset, note: string | null, by: string) {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  if (!rec.draft) throw new ValidationError('there is no draft to save; edit the template first');
  const prev = latest(rec);
  const version = String((prev ? numeric(prev.version) : 0) + 1);
  const text = (note ?? '').trim() || rec.draft.note || (prev ? describeChange(prev, rec.draft) : 'First version.');
  rec.versions.push({ version, template: rec.draft.template, variables: rec.draft.variables, note: text, author: by, createdAt: clock.nowIso() });
  rec.draft = null;
  rec.signedOffBy = [];
  rec.signoffRequestedFrom = [];
  const row = governed(asset.id);
  row.version = version; row.template = rec.versions[rec.versions.length - 1]!.template;
  row.contract = { ...row.contract, variables: rec.versions[rec.versions.length - 1]!.variables };
  row.lifecycleStatus = rec.live ? row.lifecycleStatus : 'published';
  row.signoffs = 0; row.evalPassRate = null; row.updatedAt = clock.nowIso();
  mockPatchLifecycle(asset.id, version, { lifecycleStatus: 'published' });
  event(rec, by, 'version', version, `v${version} saved: ${text}`);
  await noteSearchWrite({ type: 'asset', id: asset.id });
  return { version };
}

export function addExamples(asset: LibraryAsset, items: Array<{ name?: string; inputs: Record<string, string>; expected?: string }>, by: string, source = 'saved from the playground') {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  const have = new Set(rec.examples.map((e) => JSON.stringify(e.inputs)));
  let added = 0;
  for (const it of items) {
    const key = JSON.stringify(it.inputs);
    if (have.has(key)) continue;
    have.add(key);
    const first = Object.values(it.inputs).find((v) => v.trim()) ?? 'Example';
    rec.examples.push({
      id: `ex-${asset.id}-${rec.examples.length + 1}`, name: it.name?.trim() || first.split(/[.\n]/)[0]!.slice(0, 60),
      inputs: it.inputs, ...(it.expected?.trim() ? { expected: it.expected.trim() } : {}), source, addedBy: by, addedAt: clock.nowIso(),
    });
    added += 1;
  }
  return { added };
}

// ─── The model ──────────────────────────────────────────────────────────────

export interface PlayAnswer { inputs: Record<string, string>; output: string; simulated: boolean; costUsd: number; latencyMs: number; error?: string }

const LIVE_MODEL = process.env['LIBRARY_PLAYGROUND_MODEL_ID'] ?? 'us.amazon.nova-lite-v1:0';

async function answer(asset: LibraryAsset, template: string, inputs: Record<string, string>): Promise<PlayAnswer> {
  if (config.mock.aurora) {
    const a = mockModelAnswer({ assetName: asset.name, description: asset.description, template, inputs });
    return { inputs, output: a.text, simulated: true, costUsd: a.costUsd, latencyMs: a.latencyMs };
  }
  const started = Date.now();
  const out = await converseOnce({
    modelId: LIVE_MODEL,
    messages: [{ role: 'user', content: [{ text: renderTemplate(template, inputs) }] }],
    inferenceConfig: { maxTokens: 800, temperature: 0.2 },
  }, { timeoutMs: 30_000, label: 'library playground' });
  const usage = out.usage ?? { inputTokens: 0, outputTokens: 0 };
  return {
    inputs, output: out.raw ?? '', simulated: false, latencyMs: Date.now() - started,
    costUsd: Number(((usage.inputTokens * 0.00006 + usage.outputTokens * 0.00024) / 1000).toFixed(6)),
    ...(out.code === 'ok' ? {} : { error: out.code === 'timeout' ? 'The model did not answer in 30 seconds.' : 'The model call failed.' }),
  };
}

function cleanInputs(raw: unknown): Array<Record<string, string>> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 12) throw new ValidationError('inputs must be a list of 1 to 12 input sets');
  return raw.map((r) => Object.fromEntries(Object.entries((r ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, String(v).slice(0, 8000)])));
}

export async function playground(asset: LibraryAsset, version: string, rawInputs: unknown) {
  const rec = recordFor(asset);
  const t = templateOf(rec, asset, version);
  const inputs = cleanInputs(rawInputs);
  return { version, answers: await Promise.all(inputs.map((i) => answer(asset, t.template, i))) };
}

export async function compare(asset: LibraryAsset, left: string, right: string, rawInputs: unknown) {
  const rec = recordFor(asset);
  const a = templateOf(rec, asset, left);
  const b = templateOf(rec, asset, right);
  const inputs = cleanInputs(rawInputs);
  const rows = await Promise.all(inputs.map(async (i) => {
    const [l, r] = await Promise.all([answer(asset, a.template, i), answer(asset, b.template, i)]);
    return { inputs: i, left: l, right: r, same: l.output.trim() === r.output.trim() };
  }));
  return { left, right, rows, changed: rows.filter((r) => !r.same).length };
}

// ─── Evals ──────────────────────────────────────────────────────────────────

/** Grow the eval set from the asset's examples with an expected answer and from runs a reviewer marked wrong. */
export function buildEvalSet(asset: LibraryAsset, by: string) {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  const cases = promptEvalCases.rows();
  const have = new Set(cases.filter((c) => c.assetId === asset.id).map((c) => JSON.stringify(c.variables)));
  const fresh: EvalCase[] = [];
  const add = (name: string, inputs: Record<string, string>, expected: string, source: string) => {
    const key = JSON.stringify(inputs);
    if (have.has(key)) return;
    have.add(key);
    fresh.push({
      id: `ev-${asset.id}-${cases.filter((c) => c.assetId === asset.id).length + fresh.length + 1}`, assetId: asset.id, name, variables: inputs, source,
      assertions: [{ kind: 'contains', value: expected, description: `says ${expected}` }],
    });
  };
  for (const e of rec.examples) if (e.expected) add(e.name, e.inputs, e.expected, `example (${e.source})`);
  for (const r of rec.runs) if (!r.ok && r.expected) add(`${consumer(r.consumer).name}: ${Object.values(r.inputs)[0]?.slice(0, 50) ?? 'a run'}`, r.inputs, r.expected, 'a run marked wrong');
  cases.push(...fresh);
  const skipped = rec.examples.filter((e) => !e.expected).length;
  if (fresh.length) event(rec, by, 'eval', null, `${by} added ${fresh.length} case${fresh.length === 1 ? '' : 's'} to the eval set from examples and runs marked wrong.`);
  return { added: fresh.length, total: cases.filter((c) => c.assetId === asset.id).length, skippedWithoutExpected: skipped };
}

export async function runEvalSet(asset: LibraryAsset, version: string, by: string): Promise<EvalRun> {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  if (!rec.versions.some((v) => v.version === version)) throw new ValidationError(`version ${version} does not exist; save the draft as a version first`);
  const run = await runEvals(asset.id, version, by);
  // The governed row carries the newest version's rate, as the library list shows it.
  const row = governed(asset.id);
  if (row.version === version) row.evalPassRate = run.passRate;
  event(rec, by, 'eval', version, `Evals ran on v${version}: ${run.passed} of ${run.total} passed (simulated).`);
  return run;
}

/** A failed case or run, as the playground opens it. */
export function lastFailures(asset: LibraryAsset): FailureNote[] {
  const rec = recordFor(asset);
  const fromRuns: FailureNote[] = rec.runs.filter((r) => !r.ok && r.expected).map((r) => ({ inputs: r.inputs, expected: r.expected!, got: r.output }));
  const lastRun = config.mock.aurora ? promptEvalRuns.rows().filter((r) => r.assetId === asset.id).sort((a, b) => b.ranAt.localeCompare(a.ranAt))[0] : undefined;
  const cases = promptEvalCases.rows();
  const fromEvals: FailureNote[] = (lastRun?.results ?? []).filter((r) => !r.passed).flatMap((r) => {
    const c = cases.find((x) => x.id === r.caseId);
    const want = c?.assertions.find((a) => a.kind === 'contains')?.value;
    return c && want ? [{ inputs: c.variables, expected: want, got: r.output ?? '' }] : [];
  });
  const seen = new Set<string>();
  return [...fromRuns, ...fromEvals].filter((f) => { const k = JSON.stringify(f.inputs); if (seen.has(k)) return false; seen.add(k); return true; });
}

export function improveProposal(asset: LibraryAsset) {
  const rec = recordFor(asset);
  const failures = lastFailures(asset);
  const base = workingCopy(rec, asset);
  if (!failures.length) return { failures: 0, note: 'No failed runs or eval cases to learn from yet.', template: null, diff: null };
  const next = mockImproveTemplate(base.template, failures);
  return {
    failures: failures.length, note: next.note,
    template: next.template === base.template ? null : next.template,
    diff: next.template === base.template ? null : unifiedDiff(base.template, next.template, rec.draft ? 'draft' : `v${latest(rec)?.version ?? 'current'}`, 'proposed'),
  };
}

// ─── Releasing ──────────────────────────────────────────────────────────────

export class ReleaseRefused extends Error {
  constructor(public gate: GateOutcome, message: string) { super(message); }
}

async function gateOrRefuse(asset: LibraryAsset, version: string, action: string): Promise<GateOutcome> {
  const gate = await releaseGate(asset.id, version);
  if (!gate.ok) throw new ReleaseRefused(gate, `v${version} cannot ${action}: ${gate.reason ?? 'the checklist is not met'}`);
  return gate;
}

export async function releaseStep(asset: LibraryAsset, step: string, by: string, share?: number) {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  const row = governed(asset.id);
  const newest = latest(rec)?.version;
  if (step === 'candidate') {
    if (!newest) throw new ValidationError('save the draft as a version first');
    if (rec.live === newest) throw new ValidationError(`v${newest} is already live`);
    const gate = await gateOrRefuse(asset, newest, 'become the candidate');
    rec.candidate = newest; rec.canary = null;
    row.lifecycleStatus = 'deployed';
    mockPatchLifecycle(asset.id, newest, { lifecycleStatus: 'deployed', ...(gate.basis ? { releaseBasis: gate.basis } : {}) });
    event(rec, by, 'candidate', newest, `${by} made v${newest} the candidate${gate.basis === 'simulated' ? ', on a simulated eval' : ''}.`);
  } else if (step === 'canary') {
    if (!rec.candidate) throw new ValidationError('make a version the candidate first');
    const pct = Math.round(Number(share ?? 10));
    if (!Number.isFinite(pct) || pct < 1 || pct > 90) throw new ValidationError('a canary share is between 1% and 90%');
    await gateOrRefuse(asset, rec.candidate, 'take a canary share');
    rec.canary = { version: rec.candidate, share: pct };
    event(rec, by, 'canary', rec.candidate, `${by} gave v${rec.candidate} ${pct}% of calls; v${rec.live ?? 'none'} keeps the rest.`);
  } else if (step === 'promote') {
    const version = rec.candidate;
    if (!version) throw new ValidationError('make a version the candidate first');
    const gate = await gateOrRefuse(asset, version, 'go live');
    if (rec.live) mockSetLifecycle(asset.id, rec.live, 'superseded');
    const before = rec.live;
    rec.live = version; rec.candidate = null; rec.canary = null;
    row.lifecycleStatus = 'promoted';
    mockSetLifecycle(asset.id, version, 'promoted');
    if (gate.basis) await recordReleaseBasis(asset.id, version, gate.basis);
    event(rec, by, 'promoted', version, `${by} put v${version} live${before ? `, replacing v${before}` : ''}${gate.basis === 'simulated' ? ' (released on a simulated eval)' : ''}.`);
  } else if (step === 'rollback') {
    const to = previousLive(rec);
    if (!to) throw new ValidationError('no earlier live version to go back to');
    const from = rec.live;
    if (from) mockSetLifecycle(asset.id, from, 'rolled_back');
    mockSetLifecycle(asset.id, to, 'promoted');
    rec.live = to; rec.candidate = null; rec.canary = null;
    row.lifecycleStatus = 'promoted';
    event(rec, by, 'rolled_back', to, `${by} rolled back from v${from ?? '?'} to v${to}; v${to} was live before, so the checklist does not stand in the way.`);
  } else if (step === 'stop-canary') {
    if (!rec.canary) throw new ValidationError('no canary is running');
    event(rec, by, 'canary', rec.canary.version, `${by} stopped the canary; every call goes to v${rec.live ?? 'none'} again.`);
    rec.canary = null;
  } else {
    throw new ValidationError('step is one of candidate, canary, promote, rollback, stop-canary');
  }
  row.updatedAt = clock.nowIso();
  await noteSearchWrite({ type: 'asset', id: asset.id });
  return { stage: stageOf(rec) };
}

/** Fixes for the checklist, from the page. */
export function signOff(asset: LibraryAsset, by: string) {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  const v = latest(rec);
  if (!v) throw new ValidationError('there is no saved version to sign off');
  if (v.author === by) throw new ValidationError(`you wrote v${v.version}; a sign-off has to come from someone else`);
  if (rec.signedOffBy.includes(by)) throw new ValidationError(`you already signed off v${v.version}`);
  rec.signedOffBy.push(by);
  rec.signoffRequestedFrom = rec.signoffRequestedFrom.filter((p) => p !== by);
  governed(asset.id).signoffs = rec.signedOffBy.length;
  event(rec, by, 'signoff', v.version, `${by} signed off v${v.version}.`);
  return { signedOffBy: rec.signedOffBy };
}

const REVIEWERS = ['Rachel Kowalski', 'Helen Desai', 'Simone Chang', 'Nora DaSilva', 'Mia Singh'];

export function requestSignoff(asset: LibraryAsset, by: string) {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  const v = latest(rec);
  if (!v) throw new ValidationError('there is no saved version to sign off');
  const need = Math.max(0, (asset.tier === 'endpoint' ? 2 : 1) - rec.signedOffBy.length);
  const from = REVIEWERS.filter((p) => p !== v.author && p !== by && !rec.signedOffBy.includes(p) && p !== asset.ownerName).slice(0, Math.max(1, need));
  rec.signoffRequestedFrom = [...new Set([...rec.signoffRequestedFrom, ...from])];
  event(rec, by, 'signoff_requested', v.version, `${by} asked ${from.join(' and ')} to sign off v${v.version}.`);
  return { requestedFrom: from };
}

export async function takeOwnership(asset: LibraryAsset, by: string) {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  const row = governed(asset.id);
  const before = row.ownerName;
  row.ownerName = by; row.updatedAt = clock.nowIso();
  event(rec, by, 'owner', null, before ? `${by} took over as owner from ${before}.` : `${by} became the owner.`);
  await noteSearchWrite({ type: 'asset', id: asset.id });
  return { ownerName: by };
}

// ─── New assets ─────────────────────────────────────────────────────────────

export function draftFromInstruction(instruction: string): DraftProposal {
  return mockDraftAsset(instruction);
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'asset';
}

async function uniqueId(base: string): Promise<string> {
  let id = `lib-${slug(base)}`;
  for (let n = 2; await getAsset(id); n += 1) id = `lib-${slug(base)}-${n}`;
  return id;
}

export async function createFromProposal(p: DraftProposal, instruction: string, by: string) {
  requireWorkbenchStore();
  const id = await uniqueId(p.name);
  const now = clock.nowIso();
  mockAddGovernedRow({
    id, name: p.name, description: p.description, kind: p.kind, tier: 'sandbox', roles: [], tags: [],
    ownerName: by, version: 'DRAFT', lifecycleStatus: 'draft',
    contract: { kind: p.kind, tier: 'sandbox', variables: p.variables, guardrailId: null }, evalPassRate: null,
    usedBy: [], updatedAt: now, template: p.template, signoffs: 0, designReviewId: null,
  });
  const rec: WbRecord = {
    assetId: id, versions: [], draft: { template: p.template, variables: p.variables, note: 'First version, drafted from an instruction.', updatedAt: now, updatedBy: by },
    samples: p.samples, examples: [], events: [], runs: [], live: null, candidate: null, canary: null, signedOffBy: [], signoffRequestedFrom: [],
  };
  records().push(rec);
  const asset = await getAsset(id);
  if (asset && p.examples.length) addExamples(asset, p.examples, by, p.examples[0]!.source);
  event(rec, by, 'created', null, `${by} asked for "${instruction.slice(0, 140)}"; the agent drafted it${p.examples.length ? ` with ${p.examples.length} examples` : ''}.`);
  await noteSearchWrite({ type: 'asset', id });
  return { id };
}

export async function duplicate(asset: LibraryAsset, by: string) {
  requireWorkbenchStore();
  const src = recordFor(asset);
  const working = workingCopy(src, asset);
  const id = await uniqueId(`${asset.name} copy`);
  const now = clock.nowIso();
  mockAddGovernedRow({
    ...asset, id, name: `${asset.name} (copy)`, ownerName: by, version: 'DRAFT', lifecycleStatus: 'draft', usedBy: [], signoffs: 0,
    evalPassRate: null, updatedAt: now, template: working.template, contract: { ...asset.contract, variables: working.variables }, designReviewId: null,
  });
  const rec: WbRecord = {
    assetId: id, versions: [], draft: { template: working.template, variables: working.variables, note: `Copied from ${asset.name}.`, updatedAt: now, updatedBy: by },
    samples: { ...src.samples }, examples: src.examples.map((e, n) => ({ ...e, id: `ex-${id}-${n + 1}` })), events: [], runs: [],
    live: null, candidate: null, canary: null, signedOffBy: [], signoffRequestedFrom: [],
  };
  records().push(rec);
  event(rec, by, 'duplicated', null, `${by} copied this from ${asset.name}${latest(src) ? ` v${latest(src)!.version}` : ''}, with its examples.`);
  event(src, by, 'duplicated', null, `${by} made a copy: ${asset.name} (copy).`);
  await noteSearchWrite({ type: 'asset', id });
  return { id };
}

/** Retire, restore and rename land in the story too (routes/library.ts calls this after its write). */
export function noteCatalogChange(asset: LibraryAsset, by: string, kind: 'retired' | 'restored' | 'renamed', line: string): void {
  if (!config.mock.aurora) return;
  event(recordFor(asset), by, kind, null, line);
}

/** Mark a run wrong from the page: what it should have said, and why. It joins the failures the next version learns from. */
export function markRun(asset: LibraryAsset, runId: string, expected: string, why: string, by: string): WbRun {
  requireWorkbenchStore();
  const rec = recordFor(asset);
  const run = rec.runs.find((r) => r.id === runId);
  if (!run) throw new AppError(404, 'run not found');
  run.ok = false; run.expected = expected.trim(); run.why = why.trim() || `${by} marked it wrong`;
  event(rec, by, 'eval', run.version, `${by} marked a ${consumer(run.consumer).name} run wrong: should have said ${run.expected}.`);
  return run;
}

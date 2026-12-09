// Ledger CO-2 (audit AG-1, AG-3, AG-8): the initiative's typed record actions,
// as the Agent pane uses them (middleware/src/routes/record-actions.ts).
//
// A request to act is sent here first. A question comes back as a question
// (the pane answers it as before); an instruction nothing maps to comes back
// with one line saying the composer can only advise on that, and is answered;
// an instruction comes back as a proposal card, and nothing changes until the
// person clicks Apply, which runs each change through its own route as them.

import type { AgentProposalOperation } from '@connorhoehn/ui-components';
import { ASSISTANT_NAME } from '../../lib/assistantName';

export type RecordType = 'work_item' | 'decision' | 'initiative' | 'sprint';

export interface ProposedRecordOperation {
  n: number;
  action: string;
  args: Record<string, unknown>;
  line: string;
  record: { type: RecordType; id: string | null; title: string };
  refusal?: string;
  /** The reason its route requires is missing: the card asks for it on this operation (CO-2 slice 2). */
  needsReason?: { field: string; ask: string };
  /** The value it changes, as the proposal read it: Apply refuses the change as stale if the record no longer reads so. */
  before?: unknown;
}

export interface RecordActionProposal {
  kind: 'proposal';
  reply: string;
  operations: ProposedRecordOperation[];
  dropped: Array<{ n: number; action: string; reason: string }>;
  engine: 'agent' | 'offline' | 'fallback' | 'typed';
  /** The ledger row a model-drafted proposal was booked under; the card's charge line reads it. */
  chargeRunId: string | null;
  reason?: string;
  /** Set when the proposal was kept with a conversation (CO-2 slice 2): a reload brings it back. */
  proposalId?: string;
  sessionId?: string;
  /** A follow-up refined an earlier proposal: the one this replaces. */
  replaces?: string;
}

export type RecordActionAnswer = { kind: 'question' } | { kind: 'advise'; note: string } | RecordActionProposal;

export interface AppliedRecordOperation {
  n: number; action: string; line: string; ok: boolean; said: string; recordId?: string | null;
  /** Nothing was written because this record changed after the proposal. */
  stale?: true;
  /** The operation that puts this change back, for Undo. */
  undo?: { action: string; args: Record<string, unknown>; before: unknown };
}

/** What Apply did: `applied` false means nothing was written (all or nothing), `stale` that a record changed since the proposal. */
export interface ApplyAnswer { results: AppliedRecordOperation[]; applied: boolean; stale?: true }

export interface RecordActionInfo { name: string; record: RecordType; label: string }

const base = (projectId: string) => `/api/graph/projects/${encodeURIComponent(projectId)}/actions`;

async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? `${ASSISTANT_NAME} could not answer (${response.status})`);
  return result as T;
}

/** With a conversation, the proposal is kept with its transcript and comes back after a reload. */
export const proposeRecordActions = (projectId: string, instruction: string, keep?: { sessionId: string; contextLabel?: string | null; refines?: string }): Promise<RecordActionAnswer> =>
  post<RecordActionAnswer>(`${base(projectId)}/proposal`, { instruction, ...(keep ? { sessionId: keep.sessionId, contextLabel: keep.contextLabel ?? null, ...(keep.refines ? { refines: keep.refines } : {}) } : {}) });

/** With the kept proposal's id, the server records the outcome and refuses a second Apply. */
export const applyRecordActions = (projectId: string, operations: ProposedRecordOperation[], kept?: { proposalId: string; sessionId: string }): Promise<ApplyAnswer> =>
  post(`${base(projectId)}/apply`, { operations: operations.map(({ action, args, before }) => ({ action, args, ...(before !== undefined ? { before } : {}) })), ...(kept ?? {}) });

/** Undo: the applied changes' own inverses, newest first, each refused as stale if the record changed again since. */
export const undoRecordActions = (projectId: string, results: AppliedRecordOperation[]): Promise<ApplyAnswer> =>
  post(`${base(projectId)}/apply`, { operations: [...results].reverse().flatMap(r => (r.ok && r.undo ? [r.undo] : [])) });

export const canUndo = (results: AppliedRecordOperation[] | undefined): boolean => !!results?.some(r => r.ok && r.undo);

export const discardRecordProposal = (projectId: string, proposalId: string, sessionId: string): Promise<unknown> =>
  post(`${base(projectId)}/proposals/${encodeURIComponent(proposalId)}/discard`, { sessionId });

/** A proposal as the server keeps it with the conversation. */
export interface KeptRecordProposal {
  proposalId: string;
  question: string;
  contextLabel: string | null;
  proposal: RecordActionProposal;
  state: 'pending' | 'applied' | 'discarded' | 'refused';
  createdAt: string;
  results?: AppliedRecordOperation[];
  by?: string;
  at?: string;
}

/** The asker's kept proposals in one conversation about this initiative. */
export async function listKeptProposals(projectId: string, sessionId: string): Promise<KeptRecordProposal[]> {
  const response = await fetch(`${base(projectId)}/proposals?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'include' });
  if (!response.ok) return [];
  const body = await response.json().catch(() => null) as { proposals?: KeptRecordProposal[] } | null;
  return Array.isArray(body?.proposals) ? body.proposals : [];
}

/** A request to act, as the Agent pane shows it: the proposal card, or what became of it. */
export interface RecordActionTurn {
  id: string;
  question: string;
  contextLabel: string | null;
  proposal: RecordActionProposal;
  /** `refused`: Apply wrote nothing (a refusal, or stale); `undone`: an applied proposal was put back. */
  state: 'waiting' | 'applying' | 'applied' | 'discarded' | 'refused' | 'undoing' | 'undone';
  applied?: AppliedRecordOperation[];
  /** What Undo did. */
  undone?: AppliedRecordOperation[];
  error?: string;
  /** Reasons the person typed for operations whose route needs one, by operation number. */
  reasons?: Record<number, string>;
  proposalId?: string;
  sessionId?: string;
  /** The initiative it acts on, when the pane is not one initiative's own (the Initiatives list, CO-2). */
  projectId?: string;
  /** Who applied or discarded it, and when (a kept proposal after a reload). */
  by?: string;
  at?: string;
}

/** A kept proposal back in the pane after a reload. */
export function restoredTurn(kept: KeptRecordProposal, sessionId: string): RecordActionTurn {
  return {
    id: kept.proposalId, question: kept.question, contextLabel: kept.contextLabel, proposal: kept.proposal,
    state: kept.state === 'pending' ? 'waiting' : kept.state, proposalId: kept.proposalId, sessionId,
    ...(kept.results ? { applied: kept.results } : {}), ...(kept.by ? { by: kept.by } : {}), ...(kept.at ? { at: kept.at } : {}),
  };
}

/** The registry's actions, for the palette (and next, the voice). */
/** The registry's actions, and whether this person can apply any of them here (null: the read failed, so say nothing). */
export async function listRecordActions(projectId: string): Promise<{ actions: RecordActionInfo[]; canChange: boolean | null }> {
  const response = await fetch(base(projectId), { credentials: 'include' }).catch(() => null);
  if (!response?.ok) return { actions: [], canChange: null };
  const body = await response.json().catch(() => null) as { actions?: RecordActionInfo[]; canChange?: unknown } | null;
  return { actions: Array.isArray(body?.actions) ? body.actions : [], canChange: typeof body?.canChange === 'boolean' ? body.canChange : null };
}

const sentence = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);

/**
 * The proposal card's content (AgentProposalCard, ui-components 2.561.0): one operation per
 * proposed change, a refused one `held` with its refusal (shown, never applied), a reason asked
 * on the operation whose route needs one; `leftOut` names what the agent proposed but cannot do,
 * and `nothingToApply` is set when every change was refused (the card then offers only Dismiss).
 */
export function proposalCard(p: RecordActionProposal, reasons: Record<number, string> = {}): {
  operations: AgentProposalOperation[]; leftOut: string[]; nothingToApply: boolean; applicable: ProposedRecordOperation[];
  /** Apply waits until every asked reason is given. */
  reasonsMissing: boolean;
} {
  const given = (n: number) => (reasons[n] ?? '').trim();
  // With its reason given, an operation is the one its route takes.
  const applicable = p.operations.filter(o => !o.refusal).map(o => (o.needsReason && given(o.n)
    ? { ...o, args: { ...o.args, [o.needsReason.field]: given(o.n) }, needsReason: undefined } : o));
  return {
    applicable,
    reasonsMissing: applicable.some(o => o.needsReason),
    operations: p.operations.map(o => ({
      id: o.n, label: sentence(o.line),
      ...(o.refusal ? { held: sentence(o.refusal) } : o.needsReason ? { needsReason: { ask: o.needsReason.ask, maxLength: 500 } } : {}),
    })),
    leftOut: p.dropped.map(d => `Left out: ${sentence(d.reason)}`),
    nothingToApply: !applicable.length,
  };
}

export function appliedSummary(results: AppliedRecordOperation[]): { tone: 'success' | 'warning' | 'error'; lines: string[] } {
  const done = results.filter(r => r.ok).length;
  return {
    tone: done === results.length ? 'success' : done ? 'warning' : 'error',
    lines: results.map(r => (r.ok ? `Done: ${sentence(r.line)}` : `Refused: ${sentence(r.line)} ${sentence(r.said)}`)),
  };
}

/** What the palette puts in the composer for each action: a sentence to finish, never a form (CO-2, AG-8). */
const STARTERS: Record<string, string> = {
  'work_item.set_status': 'Move the … story to in review',
  'work_item.set_priority': 'Raise the priority of the … story to high',
  'work_item.set_title': 'Rename the … story to ',
  'work_item.create_story': 'Add a story to the … epic for ',
  'work_item.create_epic': 'Add an epic called ',
  'work_item.add_note': 'Note on the brief of …: ',
  'work_item.link_decision': 'Link the … decision to the … story',
  'sprint.create': 'Start a sprint called … for two weeks, goal ',
  'decision.raise': 'Raise a decision on … with options … or …',
  'initiative.set_owner': 'Make … the lead',
  'initiative.rename': 'Rename the initiative to ',
  'initiative.close': 'Close the initiative because ',
  'initiative.reopen': 'Reopen the initiative',
};
export const actionStarter = (name: string): string | null => STARTERS[name] ?? null;

/** The palette's rows: the registry's actions that have a starter sentence. */
export function paletteActions(actions: readonly RecordActionInfo[]): Array<RecordActionInfo & { starter: string }> {
  return actions.flatMap(a => { const starter = actionStarter(a.name); return starter ? [{ ...a, starter }] : []; });
}

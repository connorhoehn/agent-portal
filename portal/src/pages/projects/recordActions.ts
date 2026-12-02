// Ledger CO-2 (audit AG-1, AG-3, AG-8): the initiative's typed record actions,
// as the Agent pane uses them (middleware/src/routes/record-actions.ts).
//
// A request to act is sent here first. A question comes back as a question
// (the pane answers it as before); an instruction nothing maps to comes back
// with one line saying the composer can only advise on that, and is answered;
// an instruction comes back as a proposal card, and nothing changes until the
// person clicks Apply, which runs each change through its own route as them.

export type RecordType = 'work_item' | 'decision' | 'initiative';

export interface ProposedRecordOperation {
  n: number;
  action: string;
  args: Record<string, unknown>;
  line: string;
  record: { type: RecordType; id: string | null; title: string };
  refusal?: string;
}

export interface RecordActionProposal {
  kind: 'proposal';
  reply: string;
  operations: ProposedRecordOperation[];
  dropped: Array<{ n: number; action: string; reason: string }>;
  engine: 'agent' | 'offline' | 'fallback';
  /** The ledger row a model-drafted proposal was booked under; the card's charge line reads it. */
  chargeRunId: string | null;
  reason?: string;
}

export type RecordActionAnswer = { kind: 'question' } | { kind: 'advise'; note: string } | RecordActionProposal;

export interface AppliedRecordOperation { n: number; action: string; line: string; ok: boolean; said: string; recordId?: string | null }

export interface RecordActionInfo { name: string; record: RecordType; label: string }

const base = (projectId: string) => `/api/graph/projects/${encodeURIComponent(projectId)}/actions`;

async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? `The agent could not answer (${response.status})`);
  return result as T;
}

export const proposeRecordActions = (projectId: string, instruction: string): Promise<RecordActionAnswer> =>
  post<RecordActionAnswer>(`${base(projectId)}/proposal`, { instruction });

export const applyRecordActions = (projectId: string, operations: ProposedRecordOperation[]): Promise<{ results: AppliedRecordOperation[] }> =>
  post(`${base(projectId)}/apply`, { operations: operations.map(({ action, args }) => ({ action, args })) });

/** The registry's actions, for the palette (and next, the voice). */
export async function listRecordActions(projectId: string): Promise<RecordActionInfo[]> {
  const response = await fetch(base(projectId), { credentials: 'include' });
  if (!response.ok) return [];
  const body = await response.json().catch(() => null) as { actions?: RecordActionInfo[] } | null;
  return Array.isArray(body?.actions) ? body.actions : [];
}

const sentence = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The card's lines: each change, or why this person cannot make it; what was left out; and the Apply note. */
/**
 * The proposal card's content (VoiceConfirmCard, ui-components 2.554.0): what Apply would do in
 * `lines`, what the person may not do in `refusals` (the card's "Not possible" list), and
 * `nothingToConfirm` when every change was refused (the card then offers only Dismiss).
 */
export function proposalCard(p: RecordActionProposal): { lines: string[]; refusals: string[]; nothingToConfirm: boolean; applicable: ProposedRecordOperation[] } {
  const applicable = p.operations.filter(o => !o.refusal);
  return {
    applicable,
    lines: [
      ...applicable.map(o => sentence(o.line)),
      ...p.dropped.map(d => `Left out: ${sentence(d.reason)}`),
      applicable.length ? 'Nothing changes until you click Apply.' : 'Nothing here can be applied by you.',
    ],
    refusals: p.operations.filter(o => o.refusal).map(o => `${o.line}: you can't. ${sentence(o.refusal!)}`),
    nothingToConfirm: !applicable.length,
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
  'work_item.create_story': 'Add a story called … under the … epic',
  'decision.raise': 'Raise a decision on … with options … or …',
  'initiative.rename': 'Rename the initiative to ',
  'initiative.close': 'Close the initiative because ',
  'initiative.reopen': 'Reopen the initiative',
};
export const actionStarter = (name: string): string | null => STARTERS[name] ?? null;

/** The palette's rows: the registry's actions that have a starter sentence. */
export function paletteActions(actions: readonly RecordActionInfo[]): Array<RecordActionInfo & { starter: string }> {
  return actions.flatMap(a => { const starter = actionStarter(a.name); return starter ? [{ ...a, starter }] : []; });
}

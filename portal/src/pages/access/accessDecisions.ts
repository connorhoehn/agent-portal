// Ledger CO-2: on Approvals, a short instruction ("approve Rhea's SME request",
// "reject req-0001 because …") goes to the agent's access actions
// (POST /api/access/actions/proposal), which proposes the decision as a line that
// changes nothing; the person applies it (POST /api/access/actions/apply), and
// the access routes decide again as them. Every other phrase is the table's own
// command, as before.
import type { CollectionCommandAdapter, CollectionCommandResult } from '../../components/collections/CollectionCommandHost';
import { ASSISTANT_NAME } from '../../lib/assistantName';

const API = '/api/access/actions';

/** The verbs the server maps; anything else stays a table command. */
export const looksLikeAccessDecision = (text: string): boolean =>
  /^(?:please\s+)?(?:approve|accept|ok|okay|sign off|reject|deny|decline|refuse|revoke|remove|take away|end|cut off)\b/i.test(text.trim())
  || /^(?:please\s+)?(?:ask|request)\b.*\b(?:info|information|more detail|details|why|what|which|how|whether)\b/i.test(text.trim());

export interface AccessOperation { n: number; action: string; args: Record<string, unknown>; line: string; refusal?: string; needsReason?: { field: string; ask: string } }
export type AccessProposal = { kind: 'advise'; note: string } | { kind: 'proposal'; operations: AccessOperation[]; dropped: Array<{ n: number; reason: string }> };
export interface AccessApplied { n: number; line: string; ok: boolean; said: string }

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? `${ASSISTANT_NAME} could not answer (${response.status})`);
  return result as T;
}

/** What the input says about a proposal: one operation per decision on the proposal card, a held one
 *  with its refusal, a missing reason asked on its own line; Apply sends only the ones that can run. */
export function decisionResult(proposal: AccessProposal, apply: (operations: AccessOperation[]) => Promise<string>): CollectionCommandResult {
  if (proposal.kind === 'advise') return { message: `${proposal.note} Nothing was changed.` };
  if (!proposal.operations.length) return { message: `${ASSISTANT_NAME} found nothing it could propose. Nothing was changed.` };
  const ready = proposal.operations.filter(op => !op.refusal);
  return {
    message: ready.length ? `${ASSISTANT_NAME} proposes the decision below. Nothing changes until you apply it.` : `${ASSISTANT_NAME} proposed only decisions you cannot make. Nothing was changed.`,
    proposal: {
      title: ready.length === 1 ? 'Apply this decision?' : ready.length ? `Apply these ${ready.length} decisions?` : 'Nothing to apply',
      operations: proposal.operations.map(op => ({
        id: op.n, label: op.line,
        ...(op.refusal ? { held: op.refusal } : {}),
        ...(op.needsReason ? { needsReason: { ask: op.needsReason.ask, maxLength: 2000 } } : {}),
      })),
      hint: 'It is recorded as your decision, with your own permissions.',
      tone: 'destructive',
      apply: reasons => apply(ready.map(op => op.needsReason ? { ...op, args: { ...op.args, [op.needsReason.field]: reasons[String(op.n)] ?? '' } } : op)),
    },
  };
}

/** The applied results in one plain sentence. */
export const appliedSentence = (results: readonly AccessApplied[]): string =>
  results.map(r => r.ok ? `${r.line}: done.` : `${r.line}: not applied. ${r.said}`).join(' ');

/** The table's adapter with the agent's access decisions in front of it. */
export function withAccessDecisions(adapter: CollectionCommandAdapter, refresh: () => void): CollectionCommandAdapter {
  return {
    ...adapter,
    examples: [...adapter.examples, 'approve <person>\'s <access> request', 'reject <person>\'s <access> request because <reason>', 'ask <person> why they need <access>'],
    scopeNote: `Search applies to the requests waiting on you. Open shows one exact request. Approve, reject or ask about one in words: ${ASSISTANT_NAME} proposes the decision and nothing is recorded until you apply it.`,
    placeholder: 'Search, open, or say approve, reject or ask about a request…',
    async execute(text) {
      if (!looksLikeAccessDecision(text)) return adapter.execute(text);
      const proposal = await post<AccessProposal>('/proposal', { instruction: text });
      return decisionResult(proposal, async operations => {
        const { results } = await post<{ results: AccessApplied[] }>('/apply', { operations: operations.map(({ action, args }) => ({ action, args })) });
        refresh();
        return appliedSentence(results);
      });
    },
  };
}

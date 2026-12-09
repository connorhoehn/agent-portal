// The money plan's client half (middleware routes/money.ts): the types of the
// one picture, My spend and the fund view, and the composer's money actions —
// a short instruction goes to POST /api/money/proposal, comes back as a card of
// operations, and nothing changes until the person applies it.
import type { CollectionCommandAdapter, CollectionCommandResult } from '../../components/collections/CollectionCommandHost';

export interface MoneyForecast { burnPerDay: number; projectedUsd: number; runsOutOn: string | null; state: 'ok' | 'watch' | 'over' | 'none'; shortfallUsd: number }
export interface MoneyBand {
  id: string; kind: 'floor' | 'discretionary' | 'initiative' | 'person'; name: string; href: string | null;
  allocatedUsd: number | null; spentUsd: number; heldUsd: number; leftUsd: number | null; usedPercent: number | null;
  threshold: { percent: number; reached: number | null } | null; forecast: MoneyForecast; setByName: string | null; unknownCount: number;
}
export interface MoneyChange { id: string; subjectKind: string; subjectName: string | null; fromUsd: number | null; toUsd: number | null; said: string | null; actorName: string | null; at: string }
export interface MoneyRequest {
  id: string; requesterId: string; requesterName: string | null; amountUsd: number; reason: string; forLabel: string | null; forHref: string | null;
  status: 'pending' | 'approved' | 'declined' | 'withdrawn'; decidedByName: string | null; decisionReason: string | null; decidedAt: string | null; createdAt: string;
}
export interface MoneyPicture {
  periodKey: string; periodLabel: string; periodEnd: string; daysLeft: number;
  plan: { totalUsd: number | null; floorUsd: number | null; setByName: string | null; totalSource: 'set' | 'allocations'; floorSource: 'set' | 'reserves' };
  totalUsd: number; spentUsd: number; heldUsd: number; leftUsd: number; unallocatedUsd: number; unattributedUsd: number;
  floor: MoneyBand; discretionary: MoneyBand; initiatives: MoneyBand[]; people: MoneyBand[];
  changes: MoneyChange[]; requests: MoneyRequest[];
}
export interface MoneyDraw { at: string; what: string; kind: string; initiativeName: string | null; model: string | null; costUsd: number | null; costBasis: string; href: string | null }
export interface MyMoney {
  periodLabel: string; periodEnd: string; daysLeft: number; budget: MoneyBand; hasBudget: boolean;
  draws: MoneyDraw[]; drawCount: number; bySource: Array<{ kind: string; usd: number; count: number }>; requests: MoneyRequest[];
}
export interface FundRow { rank: number; itemId: string; key: string | null; title: string; priority: string; initiativeName: string; href: string; estimateUsd: number | null; basis: string | null; aheadUsd: number; fits: boolean | null }
export interface FundInitiative { id: string; name: string; href: string; spentUsd: number; bySource: Array<{ kind: string; usd: number }>; runCount: number; perRunUsd: number | null; openItems: number; remainingEstimateUsd: number; leftUsd: number | null; affordable: boolean | null }
export interface FundView { periodLabel: string; discretionaryLeftUsd: number; fundedUsd: number; fundedCount: number; rows: FundRow[]; initiatives: FundInitiative[] }

export const money = (n: number | null | undefined): string => (n == null ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`);
export const shortDate = (iso: string): string => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** The forecast in one line a person can act on. */
export function forecastLine(f: MoneyForecast, periodEnd: string): string {
  if (f.state === 'none') return f.burnPerDay > 0 ? `${money(f.burnPerDay)} a day, no budget to run out of` : 'No budget set';
  if (f.state === 'over') return 'Spent or held past its budget';
  if (f.runsOutOn) return `Runs out ${shortDate(f.runsOutOn)} at ${money(f.burnPerDay)} a day; ${shortDate(periodEnd)} needs ${money(f.shortfallUsd)} more`;
  return f.burnPerDay > 0 ? `Lasts the month at ${money(f.burnPerDay)} a day` : 'Nothing spent this week';
}

interface Operation { n: number; action: string; args: Record<string, unknown>; line: string; refusal?: string; needsReason?: { field: string; ask: string } }
type Proposal = { kind: 'advise'; note: string } | { kind: 'proposal'; operations: Operation[]; dropped: Array<{ n: number; reason: string }> };
interface Applied { n: number; line: string; ok: boolean; said: string }

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/money${path}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? `The money actions did not answer (${response.status})`);
  return result as T;
}

/** The words the money actions take; anything else stays the table's own command. */
export const looksLikeMoney = (text: string): boolean =>
  /^(?:please\s+)?(?:give|allocate|add|top up|move|reserve|keep|set aside|hold back|cut|lower|reduce|trim|drop|approve|accept|grant|decline|reject|refuse|deny|i\s+need|i'?d\s+like|can\s+i|ask\s+for|request)\b/i.test(text.trim())
  || /\b(?:total|budget|floor|reserve)\b.*\b(?:is|to|at)\s+\$?\d/i.test(text);

export function proposalResult(p: Proposal, refresh: () => void): CollectionCommandResult {
  if (p.kind === 'advise') return { message: `${p.note} Nothing was changed.` };
  if (!p.operations.length) return { message: `Nothing to propose${p.dropped.length ? `: ${p.dropped.map((d) => d.reason).join('; ')}` : ''}. Nothing was changed.` };
  const ready = p.operations.filter((op) => !op.refusal);
  return {
    message: ready.length ? 'Proposed below. Nothing changes until you apply it.' : 'Nothing here is yours to apply. Nothing was changed.',
    proposal: {
      title: ready.length === 1 ? 'Apply this change?' : ready.length ? `Apply these ${ready.length} changes?` : 'Nothing to apply',
      operations: p.operations.map((op) => ({
        id: op.n, label: op.line,
        ...(op.refusal ? { held: op.refusal } : {}),
        ...(op.needsReason ? { needsReason: { ask: op.needsReason.ask, maxLength: 500 } } : {}),
      })),
      hint: 'Recorded as yours, with who, when and the words it came from.',
      async apply(reasons) {
        const operations = ready.map((op) => ({ action: op.action, args: op.needsReason ? { ...op.args, [op.needsReason.field]: reasons[String(op.n)] ?? '' } : op.args }));
        const { results } = await post<{ results: Applied[] }>('/apply', { operations });
        refresh();
        return results.map((r) => (r.ok ? `${r.line}: ${r.said === 'done' ? 'done' : r.said}.` : `${r.line}: not applied. ${r.said}`)).join(' ');
      },
    },
  };
}

/** Apply typed operations straight from a warning's button (the same check and apply as the composer). */
export async function proposeOperations(operations: Array<{ action: string; args: Record<string, unknown> }>, refresh: () => void): Promise<CollectionCommandResult> {
  return proposalResult(await post<Proposal>('/proposal', { operations }), refresh);
}

/** A table's adapter with the money actions in front of it. */
export function withMoneyActions(adapter: CollectionCommandAdapter, refresh: () => void, mode: 'owner' | 'person'): CollectionCommandAdapter {
  const examples = mode === 'owner'
    ? ['the budget this month is 600', 'reserve 50 for the nightly bots', 'give Nora 25', 'move 30 from Data Lake to Auth Migration', 'approve Nora\'s request', 'decline Eli\'s request because …']
    : ['I need 20 more for the cutover run'];
  return {
    ...adapter,
    examples: [...examples, ...adapter.examples],
    scopeNote: mode === 'owner'
      ? 'Say how the month\'s money should go: the total, the bots\' floor, a person\'s or an initiative\'s budget, a move between them, or a decision on a request. The change is proposed first and recorded as yours when you apply it.'
      : 'Ask for more money in words; your budget holder decides, and the answer and its reason come back here.',
    placeholder: mode === 'owner' ? 'Search, or say "give Nora 25" or "reserve 50 for the nightly bots"…' : 'Search, or say "I need 20 more for this run"…',
    async execute(text) {
      if (!looksLikeMoney(text)) return adapter.execute(text);
      return proposalResult(await post<Proposal>('/proposal', { instruction: text }), refresh);
    },
  };
}

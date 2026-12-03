// What the composer does with the agent's proposed operations (DeckComposer.tsx):
// a card to Apply or Discard, a refusal said plainly, or just the reply. The
// card's lines use the voice's words (lib/voice/decks.ts planDeckOperations).
//
// Decision (first version): every proposal waits for Apply, not only a removal.
// A destructive list (remove_slide) also says so on the card.

import type { DeckOperationsProposal } from './deckApi.ts';
import { plainDeckRefusal } from './deckRefusal.ts';

export type ProposalOutcome =
  | { kind: 'card'; status: string; budget?: string }
  | { kind: 'refused'; status: string; budget?: string }
  | { kind: 'nothing'; status: string; budget?: string };

/**
 * Why the agent was not asked, when its spend was refused (ledger P-12): the
 * server's `reason` ("spend refused: <why>"), said plainly. The built-in
 * editor answered instead, so the proposal itself still stands.
 */
export function budgetRefusalNotice(reason: string | undefined): string | undefined {
  const why = reason?.replace(/^\s*spend refused:\s*/i, '').trim();
  if (!why) return undefined;
  return `The agent was not used because its spend was refused: ${why.replace(/[.\s]+$/, '')}. The built-in editor answered instead.`;
}

export function proposalOutcome(p: DeckOperationsProposal): ProposalOutcome {
  const notice = p.engine === 'fallback' ? budgetRefusalNotice(p.reason) : undefined;
  const budget = notice ? { budget: notice } : {};
  if (p.refusal) {
    return { kind: 'refused', status: `${p.reply ? `${p.reply} ` : ''}Nothing can be applied: ${plainDeckRefusal(p.refusal.reason, p.refusal.errors ?? [])}`, ...budget };
  }
  if (p.operations.length) return { kind: 'card', status: p.reply || 'Here is the change. Apply it to save a new version.', ...budget };
  return { kind: 'nothing', status: p.reply || 'There is nothing to change for that.', ...budget };
}

/** The card's lines: each operation, a removal's warning, and the version note the voice card ends with. */
export function proposalDetail(p: Pick<DeckOperationsProposal, 'lines' | 'destructive'>): string[] {
  return [
    ...p.lines.map((l) => (/[.!?]$/.test(l) ? l : `${l}.`)),
    ...(p.destructive ? ['This removes a slide. Nothing is removed until you click Apply.'] : []),
    'It saves a new version; the current one stays in the history.',
  ];
}

export const proposalTitle = (deckTitle: string): string => `Change "${deckTitle.replace(/["“”]/g, "'").slice(0, 80)}"`;

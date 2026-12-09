// An opening's health (GET /api/interviews/openings/:id/health): time in stage, where candidates leave, panel load,
// and what the opening has cost so far. The server's lib/interviews/health.ts is the one rule; this only words it.

import type { ApplicationStage } from './interviews';

export interface StageHealth {
  stage: ApplicationStage;
  now: number;
  medianDays: number | null;
  longest: { name: string; days: number } | null;
  reached: number;
  droppedFrom: number;
}

export interface PanelLoad {
  person: { id: string; name: string };
  led: number;
  satOn: number;
  upcoming: number;
  scorecardsOwed: number;
  scorecardsLate: number;
}

export interface OpeningCost {
  callsUsd: number;
  miloUsd: number;
  runsUsd: number;
  totalUsd: number;
  unpriced: number;
  roundsHeld: number;
  perRoundUsd: number | null;
  capUsd: number | null;
}

export interface OpeningHealth {
  opening: { id: string; title: string };
  candidates: number;
  active: number;
  hired: number;
  stages: StageHealth[];
  panel: PanelLoad[];
  cost: OpeningCost | null;
  flags: string[];
  asOf: string;
}

export const openingHealthPath = (id: string): string => `/api/interviews/openings/${encodeURIComponent(id)}/health`;

export const usd = (n: number): string => `$${n.toFixed(2)}`;

export const daysLabel = (n: number | null): string => (n == null ? '' : n === 0 ? 'under a day' : n === 1 ? '1 day' : `${n} days`);

/** The cost rows a person reads: what each part of the loop cost, then the total against the cap. */
export function costRows(c: OpeningCost): Array<{ id: string; label: string; amount: string; note: string }> {
  return [
    { id: 'calls', label: 'Calls', amount: usd(c.callsUsd), note: 'Listening to the rounds (transcription)' },
    { id: 'milo', label: 'Milo', amount: usd(c.miloUsd), note: 'Suggestions, recaps, plans and what Milo said in the calls' },
    { id: 'runs', label: 'Code runs', amount: usd(c.runsUsd), note: 'The pad\'s Run button and Milo\'s runs' },
    {
      id: 'total', label: 'So far', amount: usd(c.totalUsd),
      note: [
        c.perRoundUsd != null ? `${usd(c.perRoundUsd)} a round over ${c.roundsHeld} held` : 'No round held yet',
        c.capUsd != null ? `of a ${usd(c.capUsd)} budget` : 'no budget set',
        c.unpriced ? `${c.unpriced} not priced yet` : '',
      ].filter(Boolean).join(', '),
    },
  ];
}

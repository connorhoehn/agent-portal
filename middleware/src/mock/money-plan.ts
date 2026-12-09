// The money plan, offline (schema/money_plan_schema.sql): the period's total,
// the reserved floor for the necessary bots, every allocation change with who
// made it and why, and people's requests for more with the owner's decision.
//
// Seeded so Budgets › Overview tells one month's story: Vera Green (org
// leader) set the month at $600 with $45 reserved for the nightly and
// maintenance bots, gave Nora her budget, and moved money between initiatives;
// Nora has asked for more for the Auth Migration cutover run and waits on an
// answer; Eli's earlier ask was declined with a reason. Times are relative to
// the mock clock so the month always reads as "this month".

import { clock, defineFixture } from './core/index.js';

export interface MockMoneyPlan {
  periodKey: string;
  totalUsd: number | null;
  floorUsd: number | null;
  setBy: string | null;
  updatedAt: string;
}

export interface MockMoneyChange {
  id: string;
  periodKey: string;
  /** 'total' | 'floor' | 'person' | 'initiative' | 'request'. */
  subjectKind: string;
  subjectId: string | null;
  subjectName: string | null;
  fromUsd: number | null;
  toUsd: number | null;
  /** The instruction it came from, or the reason given. */
  said: string | null;
  actorId: string | null;
  at: string;
}

export interface MockMoneyRequest {
  id: string;
  periodKey: string;
  requesterId: string;
  amountUsd: number;
  reason: string;
  /** What it is for: a run, call, job or machine reference the person named, with its link. */
  forLabel: string | null;
  forHref: string | null;
  status: 'pending' | 'approved' | 'declined' | 'withdrawn';
  decidedBy: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
}

function monthKeyOf(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** An instant inside this month, `daysAgo` before now but never before the 1st. */
function inMonth(daysAgo: number, hours = 0): string {
  const now = clock.now();
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 9);
  const at = Math.max(start + hours * 3_600_000, now.getTime() - daysAgo * 86_400_000 - hours * 3_600_000);
  return new Date(Math.min(at, now.getTime() - 60_000)).toISOString();
}

export const moneyPlans = defineFixture<MockMoneyPlan>({
  key: 'money-plans',
  scenarios: {
    default: () => [{ periodKey: monthKeyOf(clock.now()), totalUsd: 600, floorUsd: 45, setBy: 'u-vera', updatedAt: inMonth(30, 1) }],
    empty: () => [],
  },
});

export const moneyChanges = defineFixture<MockMoneyChange>({
  key: 'money-changes',
  scenarios: {
    default: () => {
      const k = monthKeyOf(clock.now());
      return [
        { id: 'mc-1', periodKey: k, subjectKind: 'total', subjectId: null, subjectName: 'This month', fromUsd: null, toUsd: 600, said: 'the budget this month is 600', actorId: 'u-vera', at: inMonth(30, 1) },
        { id: 'mc-2', periodKey: k, subjectKind: 'floor', subjectId: null, subjectName: 'Necessary bots', fromUsd: null, toUsd: 45, said: 'reserve 45 for the nightly bots', actorId: 'u-vera', at: inMonth(30, 2) },
        { id: 'mc-3', periodKey: k, subjectKind: 'person', subjectId: 'u-nora', subjectName: 'Nora DaSilva', fromUsd: 15, toUsd: 25, said: 'give Nora 25 this month', actorId: 'u-vera', at: inMonth(20) },
        { id: 'mc-4', periodKey: k, subjectKind: 'initiative', subjectId: 'p-auth-migration', subjectName: 'Auth Migration', fromUsd: 60, toUsd: 75, said: 'move 15 from Data Lake Migration to Auth Migration', actorId: 'u-vera', at: inMonth(12) },
        { id: 'mc-5', periodKey: k, subjectKind: 'initiative', subjectId: 'p-data-lake', subjectName: 'Data Lake Migration', fromUsd: 30, toUsd: 15, said: 'move 15 from Data Lake Migration to Auth Migration', actorId: 'u-vera', at: inMonth(12) },
      ];
    },
    empty: () => [],
  },
});

export const moneyRequests = defineFixture<MockMoneyRequest>({
  key: 'money-requests',
  scenarios: {
    default: () => {
      const k = monthKeyOf(clock.now());
      return [
        {
          id: 'mr-1', periodKey: k, requesterId: 'u-nora', amountUsd: 15,
          reason: 'The session-cookie cutover needs two more agent passes before the sprint review, and my budget runs out before then.',
          forLabel: 'Auth Migration · cutover plan run', forHref: '/iq/projects/p-auth-migration',
          status: 'pending', decidedBy: null, decisionReason: null, decidedAt: null, createdAt: inMonth(0, 3),
        },
        {
          id: 'mr-2', periodKey: k, requesterId: 'u-eli', amountUsd: 10,
          reason: 'Trial budget is spent; I want to keep the dashboard drift checks running.',
          forLabel: 'Observability Platform', forHref: '/iq/projects/p-observability',
          status: 'declined', decidedBy: 'u-vera', decisionReason: 'The drift checks run as a necessary bot on the reserved floor, so they keep going without your budget.', decidedAt: inMonth(4), createdAt: inMonth(5),
        },
      ];
    },
    empty: () => [],
  },
});

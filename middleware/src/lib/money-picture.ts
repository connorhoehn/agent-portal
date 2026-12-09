// One picture of the money for a period (the owner's intent of October,
// docs/spend-map.md): the reserved floor for the necessary bots, funded first;
// the discretionary remainder; initiative and people budgets as envelopes
// inside it; for each, what is spent, held and left, and when it runs out at
// the current rate. Also: what a person's own budget drew on, and what the
// discretionary remainder can still fund. Reads only; every figure comes from
// the readers the brakes use (providers/budgets.ts, providers/user-budgets.ts,
// providers/spend-report.ts, providers/spend-holds.ts), so the picture and the
// brakes can never disagree.

import { clock } from '../mock/core/index.js';
import { monthWindow } from './budget-periods.js';
import { configuredThresholds, thresholdState } from './budget-threshold-rules.js';
import { itemForecast, meetingSpendRef, round4 } from './spend-report-model.js';
import { listBudgets, orgSummary, type BudgetRow } from '../providers/budgets.js';
import {
  listUserBudgetRowsAndSpenders, userBudgetView, userSpendThisPeriod, getUserBudget, type UserBudgetView,
} from '../providers/user-budgets.js';
import { getSpendReport, listSpendEntries, type SpendEntryRow, type SpendGroup } from '../providers/spend-report.js';
import { missingHoldsTable, openHeldSplitAll, openHeldUsdForActor } from '../providers/spend-holds.js';
import { getPlan, listChanges, listRequests, periodKeyOf, type MoneyChange, type MoneyPlan, type MoneyRequest } from '../providers/money-plan.js';
import { displayNameForSubject } from '../providers/identity.js';

const DAY = 86_400_000;
const r2 = (n: number): number => Math.round(n * 100) / 100;

export interface Forecast {
  /** Known spend over the trailing seven days, per day. */
  burnPerDay: number;
  /** Spent so far plus the burn over the days left. */
  projectedUsd: number;
  /** The day the money left runs out at this rate, when that is before the period ends. */
  runsOutOn: string | null;
  /** 'ok' | 'watch' (80 % or runs out before the end) | 'over' (at or past 100 %). */
  state: 'ok' | 'watch' | 'over' | 'none';
  /** What would see it to the end of the period at this rate (0 when it already does). */
  shortfallUsd: number;
}

export interface Band {
  id: string;
  kind: 'floor' | 'discretionary' | 'initiative' | 'person';
  name: string;
  href: string | null;
  allocatedUsd: number | null;
  spentUsd: number;
  heldUsd: number;
  leftUsd: number | null;
  /** Spent + held over allocated, to one decimal; null without an allocation. */
  usedPercent: number | null;
  threshold: ReturnType<typeof thresholdState>;
  forecast: Forecast;
  /** Who set the allocation and when, when known. */
  setByName: string | null;
  unknownCount: number;
}

export interface MoneyPicture {
  periodKey: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  daysLeft: number;
  plan: MoneyPlan & { setByName: string | null; totalSource: 'set' | 'allocations'; floorSource: 'set' | 'reserves' };
  totalUsd: number;
  spentUsd: number;
  heldUsd: number;
  leftUsd: number;
  floor: Band;
  discretionary: Band;
  /** Discretionary money not yet allocated to any initiative. */
  unallocatedUsd: number;
  initiatives: Band[];
  people: Band[];
  /** Spend this period that no initiative carries. */
  unattributedUsd: number;
  changes: Array<MoneyChange & { actorName: string | null }>;
  requests: Array<MoneyRequest & { requesterName: string | null; decidedByName: string | null }>;
  thresholds: number[];
}

function periodBounds(now: Date) {
  const w = monthWindow(now);
  const start = w.start;
  const end = w.end;
  return { start, end, daysLeft: Math.max(0, (end.getTime() - now.getTime()) / DAY) };
}

export function forecastFor(spent: number, held: number, allocated: number | null, burnPerDay: number, now: Date, end: Date): Forecast {
  const daysLeft = Math.max(0, (end.getTime() - now.getTime()) / DAY);
  const projectedUsd = r2(spent + held + burnPerDay * daysLeft);
  if (allocated == null) return { burnPerDay: r2(burnPerDay), projectedUsd, runsOutOn: null, state: 'none', shortfallUsd: 0 };
  const left = allocated - spent - held;
  let runsOutOn: string | null = null;
  if (left <= 0) runsOutOn = now.toISOString();
  else if (burnPerDay > 0) {
    const at = now.getTime() + (left / burnPerDay) * DAY;
    if (at < end.getTime()) runsOutOn = new Date(at).toISOString();
  }
  const used = allocated > 0 ? (spent + held) / allocated : (spent + held > 0 ? 1 : 0);
  const state: Forecast['state'] = used >= 1 ? 'over' : used >= 0.8 || runsOutOn ? 'watch' : 'ok';
  return { burnPerDay: r2(burnPerDay), projectedUsd, runsOutOn, state, shortfallUsd: r2(Math.max(0, projectedUsd - allocated)) };
}

function band(b: Omit<Band, 'leftUsd' | 'usedPercent' | 'threshold' | 'forecast'>, burnPerDay: number, now: Date, end: Date, thresholds: number[]): Band {
  const leftUsd = b.allocatedUsd == null ? null : r2(b.allocatedUsd - b.spentUsd - b.heldUsd);
  const usedPercent = b.allocatedUsd == null || b.allocatedUsd <= 0 ? null : Math.trunc(((b.spentUsd + b.heldUsd) / b.allocatedUsd) * 1000) / 10;
  return {
    ...b, spentUsd: r2(b.spentUsd), heldUsd: r2(b.heldUsd), leftUsd, usedPercent,
    threshold: thresholdState(b.spentUsd + b.heldUsd, b.allocatedUsd, thresholds),
    forecast: forecastFor(b.spentUsd, b.heldUsd, b.allocatedUsd, burnPerDay, now, end),
  };
}

async function heldForActor(id: string): Promise<number> {
  try { return await openHeldUsdForActor(id); } catch (err) { if (missingHoldsTable(err)) return 0; throw err; }
}

/** Every user budget (and every spender without one) as views. */
export async function peopleViews(): Promise<UserBudgetView[]> {
  const { rows, spenders } = await listUserBudgetRowsAndSpenders();
  const ids = [...new Set([...rows.map((r) => r.userId), ...spenders])];
  return Promise.all(ids.map(async (id) => {
    const [spend, held] = await Promise.all([userSpendThisPeriod(id), heldForActor(id)]);
    return userBudgetView(id, rows.find((r) => r.userId === id) ?? null, spend, held);
  }));
}

const burnOf = (groups: readonly SpendGroup[], key: string | null): number => groups.find((g) => g.key === key)?.burnPerDay7d ?? 0;

/** The whole picture, as the owner sees it. */
export async function moneyPicture(): Promise<MoneyPicture> {
  const now = clock.now();
  const { start, end, daysLeft } = periodBounds(now);
  const thresholds = configuredThresholds();
  const periodKey = periodKeyOf(now);
  const [plan, budgets, people, summary, byActor, byInitiative, byTrigger, heldSplit, changes, requests] = await Promise.all([
    getPlan(periodKey), listBudgets(), peopleViews(), orgSummary(),
    getSpendReport({ groupBy: 'actor', period: 'month' }),
    getSpendReport({ groupBy: 'initiative', period: 'month' }),
    getSpendReport({ groupBy: 'trigger', period: 'month' }),
    openHeldSplitAll().catch((err: unknown) => { if (missingHoldsTable(err)) return new Map<string, { floorUsd: number; discretionaryUsd: number }>(); throw err; }),
    listChanges(periodKey), listRequests({ periodKey }),
  ]);

  // The floor: the necessary bots (cron-triggered spend), funded first.
  const floorHeld = [...heldSplit.values()].reduce((a, h) => a + h.floorUsd, 0);
  const discretionaryHeld = [...heldSplit.values()].reduce((a, h) => a + h.discretionaryUsd, 0);
  const reservesSum = budgets.reduce((a, b) => a + (b.reserveUsd ?? 0), 0);
  const floorReserve = plan.floorUsd ?? r2(reservesSum);
  const floorSpent = summary.totalMaintenanceUsd;
  const allocatedSum = budgets.reduce((a, b) => a + (b.effectiveAllocatedUsd ?? b.allocatedUsd ?? 0), 0);
  const totalUsd = plan.totalUsd ?? r2(allocatedSum + floorReserve);
  const totalSpent = summary.totalSpentThisPeriodUsd;
  const discretionarySpent = Math.max(0, totalSpent - floorSpent);
  // Funded first: the floor takes its reserve, or more when it already spent past it.
  const floorTakes = Math.max(floorReserve, floorSpent + floorHeld);
  const discretionaryAllocated = Math.max(0, totalUsd - floorTakes);
  const cronBurn = burnOf(byTrigger.groups, 'cron');
  const totalBurn = byTrigger.totals.burnPerDay7d;

  const floor = band({
    id: 'floor', kind: 'floor', name: 'Necessary bots (reserved floor)', href: '/admin/bots',
    allocatedUsd: floorReserve, spentUsd: floorSpent, heldUsd: floorHeld, setByName: displayNameForSubject(plan.setBy), unknownCount: 0,
  }, cronBurn, now, end, thresholds);
  const discretionary = band({
    id: 'discretionary', kind: 'discretionary', name: 'Discretionary remainder', href: '/admin/budgets?report=fund',
    allocatedUsd: r2(discretionaryAllocated), spentUsd: discretionarySpent, heldUsd: discretionaryHeld, setByName: null,
    unknownCount: byTrigger.totals.unknownCount,
  }, Math.max(0, totalBurn - cronBurn), now, end, thresholds);

  const initiatives = budgets
    .map((b: BudgetRow) => band({
      id: b.orgProjectId, kind: 'initiative', name: b.orgProjectName ?? 'An initiative', href: `/iq/projects/${b.orgProjectId}`,
      allocatedUsd: b.effectiveAllocatedUsd ?? b.allocatedUsd, spentUsd: b.spentThisPeriodUsd,
      heldUsd: (b.floorHeldUsd ?? 0) + (b.discretionaryHeldUsd ?? 0), setByName: b.updatedByName, unknownCount: b.unknownCostCount ?? 0,
    }, burnOf(byInitiative.groups, b.orgProjectId), now, end, thresholds))
    .sort(byConcern);
  const peopleBands = people
    .map((p) => band({
      id: p.userId, kind: 'person', name: p.displayName ?? 'A person', href: `/admin/budgets?report=people&row=${encodeURIComponent(p.userId)}`,
      allocatedUsd: p.allocatedUsd, spentUsd: p.spentUsd, heldUsd: p.heldUsd, setByName: p.setByName, unknownCount: p.unknownCount,
    }, burnOf(byActor.groups, p.userId), now, end, thresholds))
    .sort(byConcern);

  return {
    periodKey,
    periodLabel: start.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    periodStart: start.toISOString(), periodEnd: end.toISOString(), daysLeft: Math.round(daysLeft * 10) / 10,
    plan: {
      ...plan, setByName: displayNameForSubject(plan.setBy),
      totalSource: plan.totalUsd == null ? 'allocations' : 'set', floorSource: plan.floorUsd == null ? 'reserves' : 'set',
    },
    totalUsd, spentUsd: r2(totalSpent), heldUsd: r2(floorHeld + discretionaryHeld),
    leftUsd: r2(totalUsd - totalSpent - floorHeld - discretionaryHeld),
    floor, discretionary,
    unallocatedUsd: r2(discretionaryAllocated - allocatedSum),
    initiatives, people: peopleBands,
    unattributedUsd: r2(summary.unattributedSpentUsd ?? 0),
    changes: changes.map((c) => ({ ...c, actorName: displayNameForSubject(c.actorId) })),
    requests: requests.map(withNames),
    thresholds,
  };
}

function withNames(r: MoneyRequest): MoneyRequest & { requesterName: string | null; decidedByName: string | null } {
  return { ...r, requesterName: displayNameForSubject(r.requesterId), decidedByName: displayNameForSubject(r.decidedBy) };
}

/** Over first, then watch, then by how much is used. */
function byConcern(a: Band, b: Band): number {
  const rank = { over: 0, watch: 1, ok: 2, none: 3 } as const;
  return rank[a.forecast.state] - rank[b.forecast.state] || (b.usedPercent ?? -1) - (a.usedPercent ?? -1) || b.spentUsd - a.spentUsd;
}

// ── A person's own money ──────────────────────────────────────────────────────

export interface Draw {
  at: string;
  what: string;
  /** run, call, job, machine, agent, voice … in words. */
  kind: string;
  initiativeId: string | null;
  initiativeName: string | null;
  model: string | null;
  costUsd: number | null;
  costBasis: string;
  href: string | null;
}

/** Where an entry is opened: its run, its call, its machine or its initiative. */
export function drawHref(e: Pick<SpendEntryRow, 'source' | 'sourceId' | 'runRef' | 'botId' | 'initiativeId'>): string | null {
  if (e.runRef) return `/iq/runs/${encodeURIComponent(e.runRef)}`;
  if (e.source === 'meeting_assistant') { const ref = meetingSpendRef(e.sourceId); if (ref) return `/iq/meetings/${encodeURIComponent(ref.callId)}`; }
  if (e.source === 'box_task' || e.source === 'microvm') return '/iq/computers';
  if (e.botId) return `/admin/bots/${encodeURIComponent(e.botId)}`;
  if (e.initiativeId) return `/iq/projects/${encodeURIComponent(e.initiativeId)}`;
  return null;
}

const KIND: Readonly<Record<string, string>> = {
  bot_run: 'Bot run', job: 'Queued job', box_task: 'Machine task', microvm: 'Machine minutes', agent_loop: 'Agent loop',
  agent_project_run: 'Agent run', bff_call: 'Model call', agent_invoke: 'Agent answer', voice_session: 'Voice session',
  meeting_assistant: 'Milo in a call', learning: 'Learning', interviews: 'Interview',
};

export interface MyMoney {
  periodKey: string;
  periodLabel: string;
  periodEnd: string;
  daysLeft: number;
  budget: Band;
  hasBudget: boolean;
  draws: Draw[];
  drawCount: number;
  bySource: Array<{ kind: string; usd: number; count: number }>;
  requests: Array<MoneyRequest & { requesterName: string | null; decidedByName: string | null }>;
}

export async function myMoney(userId: string): Promise<MyMoney> {
  const now = clock.now();
  const { start, end, daysLeft } = periodBounds(now);
  const thresholds = configuredThresholds();
  const [row, spend, held, byActor, page, requests, projects] = await Promise.all([
    getUserBudget(userId), userSpendThisPeriod(userId), heldForActor(userId),
    getSpendReport({ groupBy: 'actor', period: 'month' }),
    listSpendEntries({ groupBy: 'actor', key: userId, period: 'month', limit: 100, sources: 'all' }),
    listRequests({ requesterId: userId }),
    listBudgets(),
  ]);
  const view = userBudgetView(userId, row, spend, held);
  const names = new Map(projects.map((p) => [p.orgProjectId, p.orgProjectName]));
  const draws: Draw[] = page.entries.map((e) => ({
    at: e.at, what: e.what, kind: KIND[e.source] ?? e.sourceLabel, initiativeId: e.initiativeId,
    initiativeName: e.initiativeId ? names.get(e.initiativeId) ?? null : null, model: e.model,
    costUsd: e.costUsd, costBasis: e.costBasis, href: drawHref(e),
  }));
  const bySource = new Map<string, { usd: number; count: number }>();
  for (const d of draws) { const g = bySource.get(d.kind) ?? { usd: 0, count: 0 }; g.usd += d.costUsd ?? 0; g.count++; bySource.set(d.kind, g); }
  return {
    periodKey: periodKeyOf(now),
    periodLabel: start.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    periodEnd: end.toISOString(), daysLeft: Math.round(daysLeft * 10) / 10,
    budget: band({
      id: userId, kind: 'person', name: view.displayName ?? 'You', href: null, allocatedUsd: view.allocatedUsd,
      spentUsd: view.spentUsd, heldUsd: view.heldUsd, setByName: view.setByName, unknownCount: view.unknownCount,
    }, burnOf(byActor.groups, userId), now, end, thresholds),
    hasBudget: row != null,
    draws, drawCount: page.total,
    bySource: [...bySource.entries()].map(([kind, g]) => ({ kind, usd: round4(g.usd), count: g.count })).sort((a, b) => b.usd - a.usd),
    requests: requests.map(withNames),
  };
}

// ── What the discretionary remainder can still fund ───────────────────────────

export interface FundRow {
  rank: number;
  itemId: string;
  key: string | null;
  title: string;
  priority: string;
  initiativeId: string;
  initiativeName: string;
  href: string;
  /** The estimate and what it rests on: the item's own forecast, its $/point estimate, or the initiative's history. */
  estimateUsd: number | null;
  basis: 'forecast' | 'estimate' | 'history' | null;
  /** What the funded items ranked above it already take. */
  aheadUsd: number;
  fits: boolean | null;
}

export interface InitiativeCost {
  id: string;
  name: string;
  href: string;
  spentUsd: number;
  /** This period's spend by what it was: runs, calls, machines, jobs. */
  bySource: Array<{ kind: string; usd: number }>;
  runCount: number;
  /** What one run has cost here this period, on average. */
  perRunUsd: number | null;
  openItems: number;
  remainingEstimateUsd: number;
  leftUsd: number | null;
  /** Whether its remaining work fits what the remainder can still afford. */
  affordable: boolean | null;
}

export interface FundView {
  periodLabel: string;
  discretionaryLeftUsd: number;
  fundedUsd: number;
  fundedCount: number;
  rows: FundRow[];
  initiatives: InitiativeCost[];
}

const PRIORITY: Readonly<Record<string, number>> = { critical: 0, high: 1, medium: 2, low: 3 };

export async function fundView(): Promise<FundView> {
  const picture = await moneyPicture();
  const budgets = await listBudgets();
  const left = Math.max(0, picture.discretionary.leftUsd ?? 0);
  const reports = await Promise.all(budgets.map(async (b) => {
    const [rep, bySource] = await Promise.all([
      getSpendReport({ groupBy: 'actor', period: 'month', initiativeId: b.orgProjectId }).catch(() => null),
      getSpendReport({ groupBy: 'source', period: 'month', initiativeId: b.orgProjectId }).catch(() => null),
    ]);
    return { b, rep, bySource };
  }));

  type Candidate = Omit<FundRow, 'rank' | 'aheadUsd' | 'fits'> & { createdOrder: number };
  const candidates: Candidate[] = [];
  const initiatives: InitiativeCost[] = [];
  for (const { b, rep, bySource } of reports) {
    const perRun = b.runCountThisPeriod > 0 ? r2(b.spentThisPeriodUsd / b.runCountThisPeriod) : null;
    const items = rep?.initiative?.forecast.items ?? [];
    let remaining = 0;
    items.forEach((i, n) => {
      const f = itemForecast({ id: i.id, title: i.title, priority: i.priority, storyPoints: i.storyPoints, createdAt: '', estimateModel: i.model, estimateForecast: i.p75Usd != null && i.basis === 'forecast' ? { costUsdP75: i.p75Usd } : null, estimatedCostUsd: i.basis === 'estimate' ? i.p75Usd : null });
      const estimate = f.p75Usd ?? perRun;
      const basis = f.basis ?? (perRun != null ? 'history' : null);
      remaining += estimate ?? 0;
      candidates.push({
        itemId: i.id, key: i.key, title: i.title, priority: i.priority, initiativeId: b.orgProjectId,
        initiativeName: b.orgProjectName ?? 'An initiative', href: `/iq/projects/${b.orgProjectId}`,
        estimateUsd: estimate == null ? null : r2(estimate), basis, createdOrder: n,
      });
    });
    const initiativeLeft = b.discretionaryRemainingUsd ?? null;
    initiatives.push({
      id: b.orgProjectId, name: b.orgProjectName ?? 'An initiative', href: `/iq/projects/${b.orgProjectId}`,
      spentUsd: r2(b.spentThisPeriodUsd),
      bySource: (bySource?.groups ?? []).filter((g) => g.knownUsd > 0).map((g) => ({ kind: KIND[g.key ?? ''] ?? g.label, usd: r2(g.knownUsd) })),
      runCount: b.runCountThisPeriod, perRunUsd: perRun, openItems: items.length, remainingEstimateUsd: r2(remaining),
      leftUsd: initiativeLeft == null ? null : r2(initiativeLeft),
      affordable: items.length === 0 ? null : remaining <= left,
    });
  }
  // One queue across the organisation: priority, then the cheaper item (more done per dollar), then the initiative's own order.
  candidates.sort((a, b) => (PRIORITY[a.priority] ?? 9) - (PRIORITY[b.priority] ?? 9)
    || (a.estimateUsd ?? Infinity) - (b.estimateUsd ?? Infinity) || a.createdOrder - b.createdOrder);
  let fundedUsd = 0;
  let fundedCount = 0;
  const rows: FundRow[] = candidates.map((c, n) => {
    // Greedy down the queue: an item fits when what is left after the funded items above it covers it.
    const fits = c.estimateUsd == null ? null : c.estimateUsd <= left - fundedUsd + 1e-9;
    const row: FundRow = { ...c, rank: n + 1, aheadUsd: r2(fundedUsd), fits };
    if (c.estimateUsd != null && fits) { fundedUsd += c.estimateUsd; fundedCount++; }
    delete (row as Partial<Candidate>).createdOrder;
    return row;
  });
  initiatives.sort((a, b) => b.spentUsd - a.spentUsd);
  return { periodLabel: picture.periodLabel, discretionaryLeftUsd: r2(left), fundedUsd: r2(fundedUsd), fundedCount, rows, initiatives };
}

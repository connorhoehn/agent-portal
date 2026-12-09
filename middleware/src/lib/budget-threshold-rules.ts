// Budget threshold rules, pure (lib/budget-thresholds.ts is the announcing half).
//
// Their own module so a route can mark a row by the same rule the bell uses
// without loading config, a provider or the mock clock (routes/budgets.ts's
// CommonJS test build mocks providers/budgets and nothing else).

export const DEFAULT_THRESHOLDS: readonly number[] = [50, 80, 100];

/** BUDGET_THRESHOLDS, e.g. "50,80,100": whole percentages 1..1000, sorted, unique. Anything unreadable is the default. */
export function configuredThresholds(raw: string | undefined = process.env['BUDGET_THRESHOLDS']): number[] {
  if (!raw || !raw.trim()) return [...DEFAULT_THRESHOLDS];
  const parts = raw.split(',').map((x) => Number(x.trim()));
  if (parts.length === 0 || parts.some((n) => !Number.isInteger(n) || n < 1 || n > 1000)) return [...DEFAULT_THRESHOLDS];
  return [...new Set(parts)].sort((a, b) => a - b);
}

export type ThresholdSubjectKind = 'initiative' | 'user' | 'grant';

export interface ThresholdSubject {
  kind: ThresholdSubjectKind;
  id: string;
}

/**
 * The percentage a budget row shows, to one decimal: truncated, never rounded
 * up, so a row can never read a threshold it has not reached ($79.96 of $100
 * shows 79.9, not 80). The 1e-6 lets a float hair under a tenth count as at
 * it ($80.00 of $100 computing as 79.99999999 shows 80). The mark is judged on
 * this same number, so what the row says and what the bell does agree. Pure.
 */
export function shownPercent(usedUsd: number, budgetUsd: number): number {
  return Math.floor(((Math.max(0, usedUsd) / budgetUsd) * 100) * 10 + 1e-6) / 10;
}

/**
 * Where a budget stands: the percentage used (spent + held over the budget,
 * one decimal, by `shownPercent`) and the highest threshold that percentage has
 * reached (0 = under the first). Null percent = no budget to measure against. Pure.
 */
export function thresholdState(
  usedUsd: number, budgetUsd: number | null | undefined, thresholds: readonly number[] = configuredThresholds(),
): { percent: number | null; reached: number } {
  if (budgetUsd == null || !(budgetUsd > 0)) return { percent: null, reached: 0 };
  const percent = shownPercent(usedUsd, budgetUsd);
  let reached = 0;
  for (const t of thresholds) if (percent >= t) reached = t;
  return { percent, reached };
}

/** Every threshold `used` has reached of `budget`, lowest first. Pure. */
export function thresholdsReached(usedUsd: number, budgetUsd: number | null | undefined, thresholds: readonly number[] = configuredThresholds()): number[] {
  const { reached } = thresholdState(usedUsd, budgetUsd, thresholds);
  return thresholds.filter((t) => t <= reached);
}

// ─── Where the bell links ────────────────────────────────────────────────────

/** The Budgets row a threshold item opens. */
export function budgetsRowHref(subject: ThresholdSubject): string {
  const id = encodeURIComponent(subject.id);
  if (subject.kind === 'initiative') return `/admin/budgets?row=${id}`;
  if (subject.kind === 'user') return `/admin/budgets?report=people&row=${id}`;
  return `/admin/budgets?report=sprints&row=${id}`;
}

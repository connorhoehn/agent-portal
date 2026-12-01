// What each money total on screen counts (P-15, WB-6/AU-10). Three totals look alike and are not:
// the Budgets figures are the spend ledger (every booked path); the Bots header is the listed bots'
// own runs today; the Observability Cost page prices agent traces from their token counts. Each page
// says which one it shows, in these words, under its figure.

/** Under the Bots page's "spent today". */
export const BOTS_SPENT_TODAY_COVERS =
  "Spent today counts the listed bots' own runs since midnight. Work dispatched by people, chats and computer tasks are booked on Budgets.";

/** Under the Observability Cost page's total. */
export const COST_PAGE_COVERS =
  'Estimates priced from agent traces at list price, not booked spend. Budgets count the spend ledger, which is what limits and holds use.';

/** The Cost page's header line: the dollar total only for the budget read tier, and never a total it could not read. */
export function costHeaderSubline(o: { windowLabel: string; blind: boolean; withheld: boolean; totalUsd: string; invocations: number }): string {
  const calls = `${o.invocations.toLocaleString('en-US')} invocation${o.invocations === 1 ? '' : 's'}`;
  if (o.blind) return `Estimated Bedrock + tool cost · ${o.windowLabel} · could not be read`;
  if (o.withheld) return `Estimated Bedrock + tool cost · ${o.windowLabel} · ${calls} · dollar figures are for the budgets read tier`;
  return `Estimated Bedrock + tool cost · ${o.windowLabel} · ${o.totalUsd} estimated across ${calls}`;
}

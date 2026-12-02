// Pipelines' Sources lists in words (ledger PL-3, audit PA-11): a schedule through the helper the Bots pages use,
// a model by its name, never a cron string or a Bedrock profile id.
import { cronInWords } from '../bots/botsFormat.ts';
import { modelLabelFor } from '../budgets/budgetsFormat.ts';

/** "Schedule · Mondays at 08:00", or the trigger summary alone when there is no schedule. */
export function sourceTriggerText(summary: string, cronExpr: string | null | undefined): string {
  return cronExpr ? `${summary} · ${cronInWords(cronExpr)}` : summary;
}

export function sourceModelText(model: string | null | undefined): string {
  return model ? modelLabelFor(model) : '—';
}

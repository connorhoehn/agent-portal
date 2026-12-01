// What an agent's answer was charged (P-15, AG-15): GET /api/agents/runs/:runId/charge answers the
// booked ledger figure for one of the caller's own answers, or null when it was free. No React here.
import { usd } from '../../lib/format.ts';

export interface AnswerChargeBody { charge: { usd: number; basis: 'reported' | 'estimated' | 'unknown' } | null }

/**
 * "Charged $0.0127, estimated": the Budgets page's money format, to four places under a cent so a chat's
 * charge never reads as $0.00. Null for an answer with no charge.
 */
export function chargeWords(body: AnswerChargeBody | null | undefined): string | null {
  const c = body?.charge;
  if (!c || !(c.usd > 0)) return null;
  const money = usd(c.usd, c.usd < 0.01 ? { precision: 4 } : undefined);
  return c.basis === 'reported' ? `Charged ${money}` : `Charged ${money}, estimated`;
}

export const chargeUrl = (runId: string): string => `/api/agents/runs/${encodeURIComponent(runId)}/charge`;

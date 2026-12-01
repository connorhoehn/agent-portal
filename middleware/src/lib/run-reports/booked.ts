// What the ledger booked for each run a page lists, beside the run's own report (P-15).
//
// The report carries what the run said; the ledger carries what was charged and to whom.
// A run page names the person the ledger charged (the dispatcher) and, when a bot fired the
// run on its own, the bot. The dollar figure follows the budget read tier, the same rule the
// spend report uses: below the tier only a run you were charged for shows its figure.

import { bookedForRuns } from '../../providers/spend-ledger.js';
import { listUsers } from '../../providers/identity.js';
import { canReadBudgets } from '../budget-read-tier.js';
import type { Grants } from '../session.js';

export interface RunBookedView {
  /** Booked dollars; null when unknown, or withheld from a reader below the budget tier (`withheld`). */
  usd: number | null;
  withheld: boolean;
  /** The person the ledger charged; null when a bot fired it or the row names nobody. */
  dispatchedBy: { id: string; name: string | null } | null;
  /** The bot that fired it, when one did. */
  botId: string | null;
  trigger: string | null;
}

type Reader = { sub: string; tenant: string; role: string; grants?: Grants | null } | null | undefined;

/** Display names for sign-in ids, best effort: an unreachable directory answers no names. */
export async function displayNames(ids: Iterable<string>): Promise<Map<string, string>> {
  const want = new Set(ids);
  const out = new Map<string, string>();
  if (want.size === 0) return out;
  try {
    for (const u of await listUsers()) if (want.has(u.id) && u.displayName) out.set(u.id, u.displayName);
  } catch { /* names are a courtesy */ }
  return out;
}

/** The booked view for each ref that has a ledger row. */
export async function bookedViews(refs: readonly string[], reader: Reader): Promise<Map<string, RunBookedView>> {
  const booked = await bookedForRuns(refs);
  const out = new Map<string, RunBookedView>();
  if (booked.size === 0) return out;
  const tier = await canReadBudgets(reader ?? null);
  const names = await displayNames([...booked.values()].flatMap((b) => (b.actorId ? [b.actorId] : [])));
  for (const [ref, b] of booked) {
    const mine = reader != null && b.actorId === reader.sub;
    const show = tier || mine;
    out.set(ref, {
      usd: show ? b.usd : null,
      withheld: !show,
      dispatchedBy: b.actorId ? { id: b.actorId, name: names.get(b.actorId) ?? null } : null,
      botId: b.botId,
      trigger: b.trigger,
    });
  }
  return out;
}

/** `reports` with `booked` set on each that the ledger has a row for. */
export async function withBooked<T extends { runRef: string }>(reports: T[], reader: Reader): Promise<Array<T & { booked?: RunBookedView }>> {
  const views = await bookedViews(reports.map((r) => r.runRef), reader);
  return reports.map((r) => { const b = views.get(r.runRef); return b ? { ...r, booked: b } : r; });
}

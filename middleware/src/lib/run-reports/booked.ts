// What the ledger booked for each run a page lists, beside the run's own report (P-15).
//
// The report carries what the run said; the ledger carries what was charged and to whom.
// A run page names the person the ledger charged (the dispatcher) and, when a bot fired the
// run on its own, the bot. The dollar figure follows the budget read tier, the same rule the
// spend report uses: below the tier only a run you were charged for shows its figure.

import { bookedForRuns } from '../../providers/spend-ledger.js';
import { listUsers } from '../../providers/identity.js';
import { botIdsForRunRefs, listBots } from '../../providers/bots.js';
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

/** The bot that made a run, by name; `deleted` once the bot is (its runs stay on record under its name). */
export interface RunBotView { id: string; name: string; deleted: boolean }

/**
 * W-8 (WB-33): the bot behind each ref, from the ledger's row when it has one and the bot's own run row
 * otherwise (a run the ledger never booked, a seeded run with no job), deleted bots included.
 */
export async function runBots(refs: readonly string[], ledger: ReadonlyMap<string, { botId: string | null }> = new Map()): Promise<Map<string, RunBotView>> {
  const out = new Map<string, RunBotView>();
  const ids = new Map<string, string>();
  for (const ref of refs) { const id = ledger.get(ref)?.botId; if (id) ids.set(ref, id); }
  const rest = refs.filter((r) => !ids.has(r));
  if (rest.length > 0) {
    try { for (const [ref, id] of await botIdsForRunRefs(rest)) ids.set(ref, id); } catch { /* a name is a courtesy */ }
  }
  if (ids.size === 0) return out;
  let bots: Awaited<ReturnType<typeof listBots>> = [];
  try { bots = await listBots({ includeDeleted: true }); } catch { return out; }
  const byId = new Map(bots.map((b) => [b.id, b]));
  for (const [ref, id] of ids) {
    const bot = byId.get(id);
    if (bot) out.set(ref, { id: bot.id, name: bot.name, deleted: bot.deletedAt != null });
  }
  return out;
}

/** `reports` with `booked` set on each that the ledger has a row for, and `bot` on each a bot made. */
export async function withBooked<T extends { runRef: string }>(reports: T[], reader: Reader): Promise<Array<T & { booked?: RunBookedView; bot?: RunBotView }>> {
  const refs = reports.map((r) => r.runRef);
  const views = await bookedViews(refs, reader);
  const bots = await runBots(refs, views);
  return reports.map((r) => {
    const b = views.get(r.runRef);
    const bot = bots.get(r.runRef);
    return { ...r, ...(b ? { booked: b } : {}), ...(bot ? { bot } : {}) };
  });
}

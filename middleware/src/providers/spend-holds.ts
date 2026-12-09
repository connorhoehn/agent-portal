// Spend holds — storage (DE-34, docs/spend-map.md).
//
// A hold is the forecast's p75 written at dispatch and counted as spent by the
// budget brakes until the ledger entry for the same (source, source_id) lands.
// This module is persistence and the lock; the decision — which brake fires,
// what the 409 says — is lib/spend-holds.ts's `reserveSpend`, the one
// chokepoint every spend path calls before its first side effect.
//
// ── The lock ─────────────────────────────────────────────────────────────────
// `withSpendLock` runs its body inside one transaction after
// `pg_advisory_xact_lock(hashtext(key))` for each key, in the order given:
// always the initiative first, then the grant (a per-user key will follow, in
// that order), so two dispatches cannot deadlock. Reads the body issues through
// the ordinary autocommit `exec` start after the lock is acquired, so each sees
// every hold committed by the dispatch it waited on; the hold INSERT goes
// through the transaction so the lock covers it, and commit releases the lock.
// Offline the same shape runs under an in-process keyed mutex, because the
// mock dispatch awaits between its reads and its append and two requests
// would otherwise interleave exactly as the un-held Aurora path did.
//
// ── Settle ───────────────────────────────────────────────────────────────────
// `settleHold` closes the hold whose ledger entry has a KNOWN cost. An entry
// written with cost unknown leaves the hold `held` until it expires: a run
// that reported no figure does not free its money early, and the DE-33
// unknown-cost brake stays armed on the entry (the alternative — converting
// the hold into an estimated entry at the held amount — is recorded as a
// decision owed, not built).

import { randomUUID } from 'node:crypto';
import type { SqlParameter } from '@aws-sdk/client-rds-data';
import { exec, withTransaction, type TxExec } from './aurora.js';
import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import { spendHolds } from '../mock/spend-holds.js';
import type { SpendSource } from './spend-ledger.js';
import { hasColumns } from './column-probe.js';
import { budgetFailClosed } from '../lib/budget-decisions.js';
import { insertRunSlot } from './run-limits.js';

export type HoldSource = SpendSource;
export type HoldBasis = 'p75' | 'confirmed_over' | 'topup';
export type HoldStatus = 'held' | 'settled' | 'released' | 'expired';

export interface SpendHold {
  id: string;
  /** Null = unattributed spend held only against its actor's user budget (DE-54). */
  initiativeId: string | null;
  grantId: string | null;
  actorId: string | null;
  source: HoldSource;
  sourceId: string | null;
  amountUsd: number;
  basis: HoldBasis;
  /** An essential bot's scheduled firing: floor money, counted against the maintenance reserve (DE-55). */
  essential: boolean;
  status: HoldStatus;
  expiresAt: string;
  createdBy: string | null;
  createdAt: string;
  closedAt: string | null;
}

export interface HoldInput {
  initiativeId: string | null;
  grantId?: string | null;
  actorId?: string | null;
  source: HoldSource;
  sourceId?: string | null;
  amountUsd: number;
  basis: HoldBasis;
  essential?: boolean;
  expiresAt: string;
}

function s(name: string, value: string): SqlParameter { return { name, value: { stringValue: value } }; }
function maybe(name: string, v: string | null | undefined): SqlParameter {
  return v ? s(name, v) : { name, value: { isNull: true } };
}
function num(name: string, v: number): SqlParameter { return { name, value: { doubleValue: v } }; }
function toStr(v: unknown, f = ''): string { return typeof v === 'string' ? v : v == null ? f : String(v); }
function toNum(v: unknown): number { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/** `SPEND_HOLDS=off` is the kill switch: brakes judge settled spend only, as before DE-34. */
export function spendHoldsEnabled(): boolean {
  return (process.env['SPEND_HOLDS'] ?? '').trim().toLowerCase() !== 'off';
}

/** `SPEND_HOLDS_FAIL_CLOSED=1`: an unreadable hold store refuses the dispatch instead of proceeding unheld.
 *  Also on wherever budget state fails closed (DE-36 `BUDGET_FAIL_CLOSED`, default on in production):
 *  a hold store that cannot be read is budget state that cannot be read. */
export function spendHoldsFailClosed(): boolean {
  return (process.env['SPEND_HOLDS_FAIL_CLOSED'] ?? '').trim() === '1' || budgetFailClosed();
}

export function missingHoldsTable(err: unknown): boolean {
  return /does not exist|relation/i.test((err as Error)?.message ?? '');
}

function rowToHold(r: Record<string, unknown>): SpendHold {
  return {
    id: toStr(r['id']),
    initiativeId: r['initiative_id'] != null ? toStr(r['initiative_id']) : null,
    grantId: r['grant_id'] != null ? toStr(r['grant_id']) : null,
    actorId: r['actor_id'] != null ? toStr(r['actor_id']) : null,
    source: toStr(r['source']) as HoldSource,
    sourceId: r['source_id'] != null ? toStr(r['source_id']) : null,
    amountUsd: toNum(r['amount_usd']),
    basis: toStr(r['basis']) as HoldBasis,
    // Absent before maintenance_reserve_schema.sql: every hold was discretionary.
    essential: r['essential'] === true || r['essential'] === 't' || r['essential'] === 'true',
    status: toStr(r['status']) as HoldStatus,
    expiresAt: toStr(r['expires_at']),
    createdBy: r['created_by'] != null ? toStr(r['created_by']) : null,
    createdAt: toStr(r['created_at']),
    closedAt: r['closed_at'] != null ? toStr(r['closed_at']) : null,
  };
}

// ─── The mock's keyed mutex ───────────────────────────────────────────────────

const chains = new Map<string, Promise<void>>();

/** Wait for `key`; the returned function hands it to the next waiter. */
async function acquire(key: string): Promise<() => void> {
  const prior = chains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  const next = prior.then(() => mine);
  chains.set(key, next);
  await prior;
  return () => {
    release();
    if (chains.get(key) === next) chains.delete(key);
  };
}

// ─── The lock + insert ────────────────────────────────────────────────────────

export interface SpendLockTx {
  /** Take a further key, in order (the grant after the initiative). */
  lock(key: string): Promise<void>;
  /** Write the hold under the lock; the commit releases the lock. */
  insertHold(input: HoldInput): Promise<SpendHold>;
  /** Write a concurrency slot (DE-37) under the lock; false = its primary key refused it. */
  insertSlot(key: string, holder: string, expiresAt: string): Promise<boolean>;
}

/**
 * Serialise the body on `keys` (in order) and hand it a transaction-bound
 * `insertHold`. The body's other reads use the ordinary providers.
 */
export async function withSpendLock<T>(keys: readonly string[], fn: (tx: SpendLockTx) => Promise<T>): Promise<T> {
  if (config.mock.aurora) {
    const releases: Array<() => void> = [];
    try {
      for (const k of keys) releases.push(await acquire(k));
      return await fn({
        lock: async (key) => { releases.push(await acquire(key)); },
        insertHold: async (input) => {
          const row: SpendHold = {
            id: randomUUID(),
            initiativeId: input.initiativeId,
            grantId: input.grantId ?? null,
            actorId: input.actorId ?? null,
            source: input.source,
            sourceId: input.sourceId ?? null,
            amountUsd: input.amountUsd,
            basis: input.basis,
            essential: input.essential === true,
            status: 'held',
            expiresAt: input.expiresAt,
            createdBy: input.actorId ?? null,
            createdAt: clock.nowIso(),
            closedAt: null,
          };
          spendHolds.rows().push(row);
          return { ...row };
        },
        insertSlot: (key, holder, expiresAt) => insertRunSlot(null, key, holder, expiresAt),
      });
    } finally {
      // Release in reverse order, as the transaction's commit does at once.
      for (const release of releases.reverse()) release();
    }
  }
  // Probed outside the transaction (cached): an older cluster takes the row without the flag.
  const withEssential = await hasColumns('spend_holds', ['essential']).catch(() => false);
  return withTransaction(async (tx: TxExec) => {
    const lock = async (key: string): Promise<void> => {
      await tx(`SELECT pg_advisory_xact_lock(hashtext(:k))`, [s('k', key)]);
    };
    for (const k of keys) await lock(k);
    return fn({
      lock,
      insertHold: async (input) => {
        const rows = await tx(
          `INSERT INTO spend_holds (initiative_id, grant_id, actor_id, source, source_id, amount_usd, basis, expires_at, created_by${withEssential ? ', essential' : ''})
           VALUES (:pid, :gid, :actor, :source, :sid, :amount::numeric, :basis, :exp::timestamptz, :actor${withEssential ? ', :essential' : ''})
           RETURNING *`,
          [
            maybe('pid', input.initiativeId), maybe('gid', input.grantId), maybe('actor', input.actorId),
            s('source', input.source), maybe('sid', input.sourceId), num('amount', input.amountUsd),
            s('basis', input.basis), s('exp', input.expiresAt),
            ...(withEssential ? [{ name: 'essential', value: { booleanValue: input.essential === true } }] : []),
          ],
        );
        if (!rows[0]) throw new Error('spend_holds insert returned no row');
        return rowToHold(rows[0]);
      },
      insertSlot: (key, holder, expiresAt) => insertRunSlot(tx, key, holder, expiresAt),
    });
  });
}

// ─── Reads ────────────────────────────────────────────────────────────────────

function openMockHolds(filter: (h: SpendHold) => boolean): SpendHold[] {
  return spendHolds.rows().filter((h) => h.status === 'held' && filter(h));
}

const sumUsd = (holds: readonly SpendHold[]): number =>
  Math.round(holds.reduce((acc, h) => acc + h.amountUsd, 0) * 10_000) / 10_000;

/** Money held on an initiative by dispatches still in flight. */
export async function openHeldUsd(initiativeId: string): Promise<number> {
  if (config.mock.aurora) return sumUsd(openMockHolds((h) => h.initiativeId === initiativeId));
  const rows = await exec(
    `SELECT COALESCE(SUM(amount_usd), 0)::float8 AS held FROM spend_holds WHERE initiative_id = :pid AND status = 'held'`,
    [s('pid', initiativeId)],
  );
  return toNum(rows[0]?.['held']);
}

/** An initiative's open holds split into floor (essential firings) and discretionary money (DE-55). */
export async function openHeldSplit(initiativeId: string): Promise<{ floorUsd: number; discretionaryUsd: number }> {
  if (config.mock.aurora) {
    const open = openMockHolds((h) => h.initiativeId === initiativeId);
    return { floorUsd: sumUsd(open.filter((h) => h.essential)), discretionaryUsd: sumUsd(open.filter((h) => !h.essential)) };
  }
  const withEssential = await hasColumns('spend_holds', ['essential']).catch(() => false);
  const rows = await exec(
    withEssential
      ? `SELECT COALESCE(SUM(amount_usd) FILTER (WHERE essential), 0)::float8 AS floor,
                COALESCE(SUM(amount_usd) FILTER (WHERE NOT essential), 0)::float8 AS disc
           FROM spend_holds WHERE initiative_id = :pid AND status = 'held'`
      : `SELECT 0::float8 AS floor, COALESCE(SUM(amount_usd), 0)::float8 AS disc
           FROM spend_holds WHERE initiative_id = :pid AND status = 'held'`,
    [s('pid', initiativeId)],
  );
  return { floorUsd: toNum(rows[0]?.['floor']), discretionaryUsd: toNum(rows[0]?.['disc']) };
}

/** Every initiative's open holds, split, for the Budgets list. */
export async function openHeldSplitAll(): Promise<Map<string, { floorUsd: number; discretionaryUsd: number }>> {
  const out = new Map<string, { floorUsd: number; discretionaryUsd: number }>();
  if (config.mock.aurora) {
    for (const h of openMockHolds((x) => x.initiativeId != null)) {
      const cur = out.get(h.initiativeId!) ?? { floorUsd: 0, discretionaryUsd: 0 };
      if (h.essential) cur.floorUsd = Math.round((cur.floorUsd + h.amountUsd) * 10_000) / 10_000;
      else cur.discretionaryUsd = Math.round((cur.discretionaryUsd + h.amountUsd) * 10_000) / 10_000;
      out.set(h.initiativeId!, cur);
    }
    return out;
  }
  try {
    const withEssential = await hasColumns('spend_holds', ['essential']).catch(() => false);
    const rows = await exec(
      `SELECT initiative_id,
              ${withEssential ? 'COALESCE(SUM(amount_usd) FILTER (WHERE essential), 0)::float8' : '0::float8'} AS floor,
              COALESCE(SUM(amount_usd)${withEssential ? ' FILTER (WHERE NOT essential)' : ''}, 0)::float8 AS disc
         FROM spend_holds WHERE status = 'held' AND initiative_id IS NOT NULL GROUP BY initiative_id`,
    );
    for (const r of rows) out.set(toStr(r['initiative_id']), { floorUsd: toNum(r['floor']), discretionaryUsd: toNum(r['disc']) });
  } catch (err) {
    if (!missingHoldsTable(err)) throw err;
  }
  return out;
}

/** Money held by one actor across every initiative (the user budget's in-flight burn, DE-54). */
export async function openHeldUsdForActor(actorId: string): Promise<number> {
  if (config.mock.aurora) return sumUsd(openMockHolds((h) => h.actorId === actorId && !h.essential));
  const withEssential = await hasColumns('spend_holds', ['essential']).catch(() => false);
  const rows = await exec(
    `SELECT COALESCE(SUM(amount_usd), 0)::float8 AS held FROM spend_holds
      WHERE actor_id = :a AND status = 'held'${withEssential ? ' AND NOT essential' : ''}`,
    [s('a', actorId)],
  );
  return toNum(rows[0]?.['held']);
}

/** Money held on a grant (the envelope's in-flight burn). */
export async function openHeldUsdForGrant(grantId: string): Promise<number> {
  if (config.mock.aurora) return sumUsd(openMockHolds((h) => h.grantId === grantId));
  const rows = await exec(
    `SELECT COALESCE(SUM(amount_usd), 0)::float8 AS held FROM spend_holds WHERE grant_id = :gid AND status = 'held'`,
    [s('gid', grantId)],
  );
  return toNum(rows[0]?.['held']);
}

/** Open holds on an initiative, for the spend report. */
export async function listOpenHolds(initiativeId: string): Promise<SpendHold[]> {
  if (config.mock.aurora) return openMockHolds((h) => h.initiativeId === initiativeId).map((h) => ({ ...h }));
  const rows = await exec(
    `SELECT * FROM spend_holds WHERE initiative_id = :pid AND status = 'held' ORDER BY created_at`,
    [s('pid', initiativeId)],
  );
  return rows.map(rowToHold);
}

/** Every open hold of one source with its key and amount: the interviews gate sums them per opening and interview. */
export async function openHoldsForSource(source: HoldSource): Promise<Array<{ sourceId: string | null; amountUsd: number }>> {
  if (config.mock.aurora) return openMockHolds((h) => h.source === source).map((h) => ({ sourceId: h.sourceId, amountUsd: h.amountUsd }));
  const rows = await exec(
    `SELECT source_id, amount_usd::float8 AS amount_usd FROM spend_holds WHERE source = :source AND status = 'held'`,
    [s('source', source)],
  );
  return rows.map((r) => ({ sourceId: r['source_id'] != null ? toStr(r['source_id']) : null, amountUsd: toNum(r['amount_usd']) }));
}

/** One hold by id (the run meter reads its parent's amount and binding, DE-35). */
export async function getHold(holdId: string): Promise<SpendHold | null> {
  if (config.mock.aurora) {
    const h = spendHolds.rows().find((x) => x.id === holdId);
    return h ? { ...h } : null;
  }
  const rows = await exec(`SELECT * FROM spend_holds WHERE id = :id::uuid`, [s('id', holdId)]);
  return rows[0] ? rowToHold(rows[0]) : null;
}

/**
 * The open hold of the bot run that owns a queued job (fireBot held it and
 * bound it to the bot_run), so the dispatcher can meter the job against it
 * (DE-35). Null when the job has no owning run or the hold is closed.
 */
export async function openHoldOwningJob(jobId: string): Promise<SpendHold | null> {
  if (config.mock.aurora) {
    const { liveBotRuns } = await import('../mock/bots.js');
    const run = liveBotRuns.rows().find((r) => r.jobId === jobId);
    if (!run) return null;
    const h = openMockHolds((x) => x.source === 'bot_run' && x.sourceId === run.id)[0];
    return h ? { ...h } : null;
  }
  try {
    const rows = await exec(
      `SELECT h.* FROM spend_holds h JOIN bot_runs br ON h.source = 'bot_run' AND h.source_id = br.id::text
        WHERE br.job_id = :jid AND h.status = 'held' ORDER BY h.created_at LIMIT 1`,
      [s('jid', jobId)],
    );
    return rows[0] ? rowToHold(rows[0]) : null;
  } catch (err) {
    if (missingHoldsTable(err)) return null;
    throw err;
  }
}

/** The ledger key of a top-up taken mid-run for attempt `sourceId` (DE-35). */
export function topUpSourceId(sourceId: string, n: number): string {
  return `${sourceId}#topup-${n}`;
}

/** True when `holdSourceId` is the attempt itself or one of its top-ups. */
export function isAttemptHold(holdSourceId: string | null, sourceId: string): boolean {
  return holdSourceId === sourceId || (holdSourceId?.startsWith(`${sourceId}#topup-`) ?? false);
}

// ─── Writes after the hold ────────────────────────────────────────────────────

/** Name the row the hold is for, once that row exists (the bot_run id, the run id). */
export async function bindHoldSource(holdId: string, source: HoldSource, sourceId: string): Promise<void> {
  if (config.mock.aurora) {
    const h = spendHolds.rows().find((x) => x.id === holdId);
    if (h) { h.source = source; h.sourceId = sourceId; }
    return;
  }
  await exec(
    `UPDATE spend_holds SET source = :source, source_id = :sid WHERE id = :id::uuid AND status = 'held'`,
    [s('id', holdId), s('source', source), s('sid', sourceId)],
  );
}

/** A dispatch that failed before its run was live gives the money back. */
export async function releaseHold(holdId: string | null | undefined): Promise<void> {
  if (!holdId) return;
  try {
    if (config.mock.aurora) {
      const h = spendHolds.rows().find((x) => x.id === holdId);
      if (h && h.status === 'held') { h.status = 'released'; h.closedAt = clock.nowIso(); }
      return;
    }
    await exec(
      `UPDATE spend_holds SET status = 'released', closed_at = NOW() WHERE id = :id::uuid AND status = 'held'`,
      [s('id', holdId)],
    );
  } catch (err) {
    console.warn(`[spend-holds] could not release ${holdId}: ${(err as Error).message}`);
  }
}

/**
 * Release the open holds taken under exactly this source and source id (a hold no ledger row settles: Milo's listening hold,
 * whose real costs are booked as rows of their own). Answers how many it released.
 */
export async function releaseHoldsForSource(source: HoldSource, sourceId: string): Promise<number> {
  const ids: string[] = [];
  try {
    if (config.mock.aurora) {
      ids.push(...openMockHolds((h) => h.source === source && h.sourceId === sourceId).map((h) => h.id));
    } else {
      const rows = await exec(
        `SELECT id::text AS id FROM spend_holds WHERE source = :source AND source_id = :sid AND status = 'held'`,
        [s('source', source), s('sid', sourceId)],
      );
      ids.push(...rows.map((r) => toStr(r['id'])));
    }
  } catch (err) {
    // Thrown, not swallowed: the caller's settlement gives its claim back and a later pass retries, so the hold is never left
    // standing against the payer until it expires.
    throw new Error(`[spend-holds] could not read the holds of ${sourceId}: ${(err as Error).message}`);
  }
  for (const id of ids) await releaseHold(id);
  return ids.length;
}

/**
 * A call's envelope: the open holds under `source` whose source id is `base` or starts with one of `prefixes` (Milo's invite hold,
 * its extensions and the holds for people who joined later). What is left of them, and whether the payer took any of them past
 * their own budget (`confirmed_over`).
 */
export interface Envelope { leftUsd: number; confirmed: boolean; holds: Array<{ id: string; amountUsd: number }> }
export async function openEnvelope(source: HoldSource, base: string, prefixes: readonly string[]): Promise<Envelope> {
  const inEnvelope = (sid: string | null): boolean => !!sid && (sid === base || prefixes.some((p) => sid.startsWith(p)));
  let rows: Array<{ id: string; amountUsd: number; basis: string; sourceId: string | null; createdAt: string }>;
  if (config.mock.aurora) {
    const now = clock.nowIso();
    rows = openMockHolds((h) => h.source === source && inEnvelope(h.sourceId) && h.expiresAt > now)
      .map((h) => ({ id: h.id, amountUsd: h.amountUsd, basis: h.basis, sourceId: h.sourceId, createdAt: h.createdAt }));
  } else {
    const found = await exec(
      `SELECT id::text AS id, amount_usd::float8 AS amount_usd, basis, source_id, created_at::text AS created_at FROM spend_holds
        WHERE source = :source AND status = 'held' AND expires_at > NOW()
          AND (source_id = :base ${prefixes.map((_, i) => `OR source_id LIKE :p${i}`).join(' ')})`,
      [s('source', source), s('base', base), ...prefixes.map((p, i) => s(`p${i}`, `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`))],
    );
    rows = found.map((r) => ({ id: toStr(r['id']), amountUsd: toNum(r['amount_usd']), basis: toStr(r['basis']), sourceId: toStr(r['source_id']), createdAt: toStr(r['created_at']) }));
  }
  rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const leftUsd = Math.round(rows.reduce((acc, h) => acc + h.amountUsd, 0) * 10_000) / 10_000;
  return { leftUsd, confirmed: rows.some((h) => h.basis === 'confirmed_over'), holds: rows.map((h) => ({ id: h.id, amountUsd: h.amountUsd })) };
}

/**
 * Release every open hold of a call's envelope (the invite's, its extensions', its late joiners'), by the call's source ids, not by
 * the ids a session remembered. Thrown, never swallowed (review 2): the caller's settlement gives its claim back and a later pass
 * retries, so no join or extension hold is left standing against the payer until it expires. Answers how many it released.
 */
export async function releaseEnvelope(source: HoldSource, base: string, prefixes: readonly string[]): Promise<number> {
  envelopeCarry.delete(`${source}|${base}`);
  try {
    if (config.mock.aurora) {
      const inEnvelope = (sid: string | null): boolean => !!sid && (sid === base || prefixes.some((p) => sid.startsWith(p)));
      const open = openMockHolds((h) => h.source === source && inEnvelope(h.sourceId));
      for (const h of open) { h.status = 'released'; h.closedAt = clock.nowIso(); }
      return open.length;
    }
    const rows = await exec(
      `UPDATE spend_holds SET status = 'released', closed_at = NOW()
        WHERE source = :source AND status = 'held' AND (source_id = :base ${prefixes.map((_, i) => `OR source_id LIKE :p${i}`).join(' ')})
        RETURNING id::text AS id`,
      [s('source', source), s('base', base), ...prefixes.map((p, i) => s(`p${i}`, `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`))],
    );
    return rows.length;
  } catch (err) {
    throw new Error(`[spend-holds] could not release the holds of ${base}: ${(err as Error).message}`);
  }
}

/**
 * Holds are stored to four decimals (NUMERIC(10,4)) and meter rows to six. Every draw-down converts money here and nowhere else:
 * booked spend is counted in micro-dollars, and only whole hold units (0.0001) are drawn; the part under one unit is carried, per
 * envelope, to that envelope's next row. So the held amount never drifts from (reserved - spent) by more than one unit, however
 * many rows a call books. Truncation, never rounding up: the carry is never lost, only deferred to the next row (or dropped, under
 * one unit, when the call's envelope is released).
 */
const MICRO_PER_USD = 1_000_000;
const MICRO_PER_HOLD_UNIT = 100;
const toMicro = (usd: number): number => Math.round(usd * MICRO_PER_USD);
const fromMicro = (micro: number): number => micro / MICRO_PER_USD;
const envelopeCarry = new Map<string, number>();
/** For tests: forget the sub-unit carries. */
export function _resetEnvelopeCarry(): void { envelopeCarry.clear(); }

/** What a draw-down did: the part of the row the envelope covered, and the part beyond it (spent with nothing held for it). */
export interface DrawDown { coveredUsd: number; beyondUsd: number }

/**
 * Draw `usd` of real, booked spend down from a call's envelope, so the payer's budget counts that money once: as spent, no longer
 * also as held. Atomic per envelope (the mock runs it with no await between read and write; SQL serialises it on the envelope's
 * advisory lock and draws in one statement). Holds are taken oldest first, each floored at zero; what one hold cannot cover is
 * carried to the next hold of the same envelope; only what the whole envelope cannot cover comes back as `beyondUsd`.
 */
export async function drawDownEnvelope(source: HoldSource, base: string, prefixes: readonly string[], usd: number): Promise<DrawDown> {
  if (!(usd > 0)) return { coveredUsd: 0, beyondUsd: 0 };
  const key = `${source}|${base}`;
  const inEnvelope = (sid: string | null): boolean => !!sid && (sid === base || prefixes.some((p) => sid.startsWith(p)));
  const split = (wantMicro: number, availableUnits: number): { units: number; beyondMicro: number; carry: number } => {
    const owedUnits = Math.floor(wantMicro / MICRO_PER_HOLD_UNIT);
    if (owedUnits <= availableUnits) return { units: owedUnits, beyondMicro: 0, carry: wantMicro - owedUnits * MICRO_PER_HOLD_UNIT };
    // The envelope runs out: everything past it is beyond, and nothing is carried (there is nothing left to carry it to).
    return { units: availableUnits, beyondMicro: wantMicro - availableUnits * MICRO_PER_HOLD_UNIT, carry: 0 };
  };
  const result = (beyondMicro: number): DrawDown => {
    const beyondUsd = Math.min(usd, fromMicro(beyondMicro));
    return { coveredUsd: fromMicro(toMicro(usd) - toMicro(beyondUsd)), beyondUsd };
  };
  if (config.mock.aurora) {
    // No await from here to the end of the branch: no other draw-down can interleave.
    const now = clock.nowIso();
    const holds = openMockHolds((h) => h.source === source && inEnvelope(h.sourceId) && h.expiresAt > now)
      .map((h, i) => ({ h, i }))
      .sort((a, b) => a.h.createdAt.localeCompare(b.h.createdAt) || a.i - b.i)
      .map(({ h }) => spendHolds.rows().find((x) => x.id === h.id)!);
    const units = holds.map((h) => Math.max(0, Math.round(h.amountUsd * 10_000)));
    const wantMicro = toMicro(usd) + (envelopeCarry.get(key) ?? 0);
    const { units: take, beyondMicro, carry } = split(wantMicro, units.reduce((a, b) => a + b, 0));
    let left = take;
    holds.forEach((h, i) => {
      const t = Math.min(units[i]!, left);
      left -= t;
      h.amountUsd = (units[i]! - t) / 10_000;
    });
    if (carry > 0) envelopeCarry.set(key, carry); else envelopeCarry.delete(key);
    return result(beyondMicro);
  }
  return withTransaction(async (tx: TxExec) => {
    await tx(`SELECT pg_advisory_xact_lock(hashtext(:k))`, [s('k', `envelope:${key}`)]);
    const wantMicro = toMicro(usd) + (envelopeCarry.get(key) ?? 0);
    const params = [s('source', source), s('base', base), ...prefixes.map((p, i) => s(`p${i}`, `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`))];
    const scope = `source = :source AND status = 'held' AND expires_at > NOW() AND (source_id = :base ${prefixes.map((_, i) => `OR source_id LIKE :p${i}`).join(' ')})`;
    const avail = await tx(`SELECT COALESCE(SUM(amount_usd), 0)::float8 AS left_usd FROM spend_holds WHERE ${scope}`, params);
    const { units: take, beyondMicro, carry } = split(wantMicro, Math.max(0, Math.round(toNum(avail[0]?.['left_usd']) * 10_000)));
    if (take > 0) {
      // Oldest first: each hold gives min(its amount, what the holds before it left owing), so none goes below zero and the rest
      // carries to the next.
      await tx(
        `WITH env AS (
           SELECT id, amount_usd, COALESCE(SUM(amount_usd) OVER (ORDER BY created_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
             FROM spend_holds WHERE ${scope}
         )
         UPDATE spend_holds h SET amount_usd = h.amount_usd - LEAST(env.amount_usd, GREATEST(0, :take::numeric - env.before))
           FROM env WHERE h.id = env.id AND :take::numeric - env.before > 0`,
        [...params, num('take', take / 10_000)],
      );
    }
    if (carry > 0) envelopeCarry.set(key, carry); else envelopeCarry.delete(key);
    return result(beyondMicro);
  });
}

/**
 * Release every open hold a cancelled job carries (ledger W-6): its own attempt
 * holds (`job` source, `<jobId>:<attempt>` and their top-ups) and the hold of the
 * bot run that owns it. Answers how many it released.
 */
export async function releaseHoldsForJob(jobId: string): Promise<number> {
  const ids: string[] = [];
  try {
    if (config.mock.aurora) {
      ids.push(...openMockHolds((h) => h.source === 'job' && !!h.sourceId && h.sourceId.startsWith(`${jobId}:`)).map((h) => h.id));
    } else {
      const rows = await exec(
        `SELECT id::text AS id FROM spend_holds WHERE source = 'job' AND starts_with(source_id, :prefix) AND status = 'held'`,
        [s('prefix', `${jobId}:`)],
      );
      ids.push(...rows.map((r) => toStr(r['id'])));
    }
    const owning = await openHoldOwningJob(jobId);
    if (owning) ids.push(owning.id);
  } catch (err) {
    console.warn(`[spend-holds] could not read the holds of job ${jobId}: ${(err as Error).message}`);
  }
  for (const id of ids) await releaseHold(id);
  return ids.length;
}

/** The statement `settleHold` runs: settle the hold whose ledger entry has a KNOWN cost,
 *  with every mid-run top-up taken for the same attempt (`<sid>#topup-<n>`, DE-35). */
export const SETTLE_HOLD_SQL = `
  UPDATE spend_holds SET status = 'settled', closed_at = NOW()
   WHERE source = :source AND (source_id = :sid OR starts_with(source_id, :sid || '#topup-')) AND status = 'held'
     AND EXISTS (SELECT 1 FROM spend_entries se
                  WHERE se.source = :source AND se.source_id = :sid AND se.cost_usd IS NOT NULL)`;

/**
 * Settle the hold behind a ledger entry. Called by the ledger writers after
 * their insert, through the same transaction when they have one. A hold whose
 * entry is still unknown-cost stays held (see the header). Idempotent: a
 * settled hold is not re-settled, so a retried settle changes nothing.
 */
export async function settleHold(
  source: HoldSource, sourceId: string, run: TxExec = exec, costKnown?: boolean,
): Promise<void> {
  if (config.mock.aurora) {
    if (costKnown === false) return;
    for (const h of spendHolds.rows()) {
      if (h.source !== source || h.status !== 'held' || !isAttemptHold(h.sourceId, sourceId)) continue;
      h.status = 'settled'; h.closedAt = clock.nowIso();
    }
    return;
  }
  try {
    await run(SETTLE_HOLD_SQL, [s('source', source), s('sid', sourceId)]);
  } catch (err) {
    if (missingHoldsTable(err)) return;
    throw err;
  }
}

/**
 * Close one hold whose deadline has passed (the voice reaper, after booking an
 * unknown-cost entry that leaves it held). A hold not yet due is left alone,
 * so this never frees money early. True when it changed the hold.
 */
export async function expireHoldIfDue(holdId: string | null | undefined): Promise<boolean> {
  if (!holdId) return false;
  if (config.mock.aurora) {
    const h = spendHolds.rows().find((x) => x.id === holdId);
    if (!h || h.status !== 'held' || Date.parse(h.expiresAt) > clock.now().getTime()) return false;
    h.status = 'expired'; h.closedAt = clock.nowIso();
    return true;
  }
  try {
    const rows = await exec(
      `UPDATE spend_holds SET status = 'expired', closed_at = NOW()
        WHERE id = :id::uuid AND status = 'held' AND expires_at <= NOW() RETURNING id`,
      [s('id', holdId)],
    );
    return rows.length > 0;
  } catch (err) {
    if (missingHoldsTable(err)) return false;
    throw err;
  }
}

/** The reconcile tick's statement: holds past their expiry are closed. Returns how many. */
export async function expireHolds(): Promise<number> {
  if (config.mock.aurora) {
    const now = clock.now().getTime();
    let n = 0;
    for (const h of spendHolds.rows()) {
      if (h.status === 'held' && Date.parse(h.expiresAt) < now) { h.status = 'expired'; h.closedAt = clock.nowIso(); n++; }
    }
    return n;
  }
  try {
    const rows = await exec(
      `UPDATE spend_holds SET status = 'expired', closed_at = NOW()
        WHERE status = 'held' AND expires_at < NOW() RETURNING id`,
    );
    return rows.length;
  } catch (err) {
    if (missingHoldsTable(err)) return 0;
    throw err;
  }
}

/**
 * The boot sweep's statement: a hold whose owner row is already terminal can
 * never settle through that row's own path, so it is expired now rather than
 * at its deadline. Box tasks have no owner row and expire by time only.
 */
export async function expireHoldsWithTerminalOwners(): Promise<number> {
  if (config.mock.aurora) return 0;
  try {
    const rows = await exec(
      `UPDATE spend_holds h SET status = 'expired', closed_at = NOW()
        WHERE h.status = 'held' AND h.source_id IS NOT NULL AND (
          (h.source = 'bot_run' AND EXISTS (
             SELECT 1 FROM bot_runs br WHERE br.id::text = split_part(h.source_id, '#', 1) AND br.status <> 'running'))
          OR (h.source = 'agent_project_run' AND EXISTS (
             SELECT 1 FROM agent_project_runs r WHERE r.id::text = split_part(h.source_id, '#', 1) AND r.status IN ('done', 'failed')))
          OR (h.source = 'job' AND EXISTS (
             SELECT 1 FROM agent_jobs j WHERE j.id = split_part(h.source_id, ':', 1)
                AND j.status IN ('done', 'awaiting_review', 'failed', 'cancelled')))
        ) RETURNING id`,
    );
    return rows.length;
  } catch (err) {
    if (missingHoldsTable(err)) return 0;
    throw err;
  }
}

/** The stored mock rows. For tests and the mock report. */
export function mockHolds(): SpendHold[] {
  return spendHolds.rows();
}

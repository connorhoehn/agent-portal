// The eight row arrays providers/access.ts reads and writes (ledger P-23).
//
// Mock (the default): the registered fixtures, so `POST /api/__mock/reset`
// and request scopes behave as before and nothing is persisted.
//
// Durable (ACCESS_STORE=dynamo, or ACCESS_DYNAMODB_ENDPOINT / ACCESS_TABLE):
// in-process arrays hydrated from an AccessRowStore at boot (an empty store is
// seeded once from the fixtures' seed). The provider's rules stay synchronous;
// after each write it calls `noteAccessWrite()`, and the changed rows (a diff
// against what was last committed) go to the store in one guarded commit,
// serialized. A route answers only after `settleAccessWrites(since)` resolves;
// when a commit fails the arrays are reloaded from the store (the durable
// truth) and every request whose write was in that commit answers 503.
//
// One middleware process owns the arrays: another writer's change to a row is
// refused at commit (revision check), but this process does not re-read rows
// another process wrote until it restarts.

import { accessCatalogFixture } from '../../mock/access-catalog.js';
import { accessPoliciesFixture } from '../../mock/access-policies.js';
import { accessEventsFixture, accessRequestsFixture, accessStepsFixture } from '../../mock/access-requests.js';
import { accessReviewItemsFixture, accessReviewsFixture } from '../../mock/access-reviews.js';
import { accessDelegationsFixture } from '../../mock/access-delegations.js';
import {
  ACCESS_TABLE_NAMES, accessRowKey,
  type AccessRowStore, type AccessRowsByTable, type AccessSnapshot, type AccessTableName, type AccessWrite,
} from './store.js';
import { accessStoreConfig, createAccessDynamoClient, DynamoAccessRowStore, ensureAccessTable, type AccessStoreConfig } from './store-dynamo.js';

type Rows = { [T in AccessTableName]: Array<AccessRowsByTable[T]> };

export interface AccessTables {
  readonly kind: 'mock' | 'durable';
  rows<T extends AccessTableName>(table: T): Array<AccessRowsByTable[T]>;
}

const fixtures = {
  catalog: accessCatalogFixture, policies: accessPoliciesFixture, requests: accessRequestsFixture, steps: accessStepsFixture,
  events: accessEventsFixture, reviews: accessReviewsFixture, reviewItems: accessReviewItemsFixture, delegations: accessDelegationsFixture,
} as const;

const mockTables: AccessTables = {
  kind: 'mock',
  rows: <T extends AccessTableName>(table: T) => (fixtures[table] as unknown as { rows(): Array<AccessRowsByTable[T]> }).rows(),
};

/** The fixtures' current rows (the seed, on a fresh process), copied. */
export function fixtureSnapshot(): AccessSnapshot {
  const out = {} as Record<AccessTableName, Array<{ row: unknown; rev: number }>>;
  for (const t of ACCESS_TABLE_NAMES) out[t] = mockTables.rows(t).map((row) => ({ row: structuredClone(row), rev: 0 }));
  return out as AccessSnapshot;
}

export class DurableAccessTables implements AccessTables {
  readonly kind = 'durable' as const;
  private readonly arrays = {} as Rows;
  /** `<table>|<key>` → the committed row's JSON and revision. */
  private committed = new Map<string, { table: AccessTableName; key: string; json: string; rev: number }>();
  private writeSeq = 0;
  private committedSeq = 0;
  private failures: Array<{ from: number; to: number; error: Error }> = [];
  private chain: Promise<void> = Promise.resolve();
  private scheduled = false;

  /**
   * `source` is where the live arrays come from: by default this object's own
   * (hydrated from `snapshot`). The store contract harness
   * (test-support/access-store-contract.ts) passes the fixtures' arrays and no
   * snapshot, so the mock suites' own writes are what get committed and re-read.
   */
  constructor(readonly store: AccessRowStore, snapshot: AccessSnapshot | null, source?: <T extends AccessTableName>(table: T) => Array<AccessRowsByTable[T]>) {
    for (const t of ACCESS_TABLE_NAMES) (this.arrays as Record<string, unknown[]>)[t] = [];
    this.source = source ?? ((t) => this.arrays[t]);
    if (snapshot) this.hydrate(snapshot);
  }
  private readonly source: <T extends AccessTableName>(table: T) => Array<AccessRowsByTable[T]>;

  rows<T extends AccessTableName>(table: T): Array<AccessRowsByTable[T]> { return this.source(table); }

  /** The write sequence now: a route reads it before its writes and settles from it. */
  seq(): number { return this.writeSeq; }

  /** A provider write happened: schedule one commit of everything changed. */
  noteWrite(): void {
    this.writeSeq += 1;
    if (this.scheduled) return;
    this.scheduled = true;
    this.chain = this.chain.then(() => { this.scheduled = false; return this.flush(); });
  }

  /**
   * Resolves once every write made up to now is committed; rejects when any
   * write after `since` was in a commit that failed (its change was rolled back).
   */
  async settle(since: number): Promise<void> {
    const upTo = this.writeSeq;
    // The chain now ends in a flush that starts after every write up to `upTo` (noteWrite schedules one).
    await this.chain;
    const failed = this.failures.find((f) => f.to > since && f.from <= upTo);
    if (failed) throw failed.error;
  }

  /** The writes that would make the store match the arrays now. */
  diff(): AccessWrite[] {
    const writes: AccessWrite[] = [];
    const seen = new Set<string>();
    for (const t of ACCESS_TABLE_NAMES) {
      for (const row of this.rows(t)) {
        const key = accessRowKey(t, row);
        const id = `${t}|${key}`;
        seen.add(id);
        const have = this.committed.get(id);
        const json = JSON.stringify(row);
        if (!have) writes.push({ op: 'put', table: t, key, row: structuredClone(row), rev: 0 });
        else if (have.json !== json) writes.push({ op: 'put', table: t, key, row: structuredClone(row), rev: have.rev });
      }
    }
    for (const [id, have] of this.committed) if (!seen.has(id)) writes.push({ op: 'delete', table: have.table, key: have.key, rev: have.rev });
    return writes;
  }

  private async flush(): Promise<void> {
    const upTo = this.writeSeq;
    const from = this.committedSeq + 1;
    const writes = this.diff();
    try {
      if (writes.length) await this.store.commit(writes);
      for (const w of writes) {
        const id = `${w.table}|${w.key}`;
        if (w.op === 'delete') this.committed.delete(id);
        else this.committed.set(id, { table: w.table, key: w.key, json: JSON.stringify(w.row), rev: w.rev + 1 });
      }
      this.committedSeq = upTo;
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      console.warn('[access] store commit failed; reloading from the store:', error.message);
      this.failures = [...this.failures.slice(-15), { from, to: upTo, error }];
      this.committedSeq = upTo;
      try {
        const snap = await this.store.load();
        if (snap) this.hydrate(snap);
      } catch (reloadErr) {
        console.warn('[access] reload after a failed commit failed too:', (reloadErr as Error).message);
      }
    }
  }

  private hydrate(snapshot: AccessSnapshot): void {
    this.committed = new Map();
    for (const t of ACCESS_TABLE_NAMES) {
      const arr = this.rows(t) as unknown[];
      arr.splice(0, arr.length, ...snapshot[t].map((e) => structuredClone(e.row)));
      for (const e of snapshot[t]) {
        const key = accessRowKey(t, e.row);
        this.committed.set(`${t}|${key}`, { table: t, key, json: JSON.stringify(e.row), rev: e.rev });
      }
    }
  }
}

// ── selection ────────────────────────────────────────────────────────────────

let durable: DurableAccessTables | null = null;
/** Set when a durable store is configured but could not be read: Access answers 503 rather than fall back to the mock. */
let unavailable: string | null = null;

export function accessTables(): AccessTables { return durable ?? mockTables; }
export function durableAccessTables(): DurableAccessTables | null { return durable; }
export function accessStoreUnavailable(): string | null { return unavailable; }

/** Hydrate from `store`, seeding an empty one from the fixtures' seed first. */
export async function useAccessRowStore(store: AccessRowStore): Promise<DurableAccessTables> {
  let snap = await store.load();
  if (!snap) {
    const seed = fixtureSnapshot();
    const writes: AccessWrite[] = [];
    for (const t of ACCESS_TABLE_NAMES) for (const e of seed[t]) writes.push({ op: 'put', table: t, key: accessRowKey(t, e.row), row: e.row, rev: 0 });
    await store.commit(writes);
    await store.markSeeded();
    snap = (await store.load())!;
  }
  durable = new DurableAccessTables(store, snap);
  unavailable = null;
  return durable;
}

/** Durable tables over the fixtures' own arrays, committing to `store` (the contract harness only). */
export function useAccessStoreOverFixtures(store: AccessRowStore): DurableAccessTables {
  durable = new DurableAccessTables(store, null, mockTables.rows);
  unavailable = null;
  return durable;
}

/** Back to the mock tables (tests). */
export function useMockAccessTables(): void { durable = null; unavailable = null; }

/** Boot: select and hydrate the configured store. Never throws; a failure leaves Access answering 503. */
export async function initAccessStore(cfg: AccessStoreConfig = accessStoreConfig()): Promise<void> {
  if (cfg.store !== 'dynamo') return;
  const client = createAccessDynamoClient(cfg);
  try {
    // A local emulator starts empty; create the table on first use. A cloud table is provisioned, never created here.
    if (cfg.endpoint) await ensureAccessTable(client, cfg.table);
    const t = await useAccessRowStore(new DynamoAccessRowStore(client, cfg.table));
    console.log(`[access] durable store: table ${cfg.table}${cfg.endpoint ? ` at ${cfg.endpoint}` : ''} (${t.rows('requests').length} requests)`);
  } catch (e) {
    unavailable = (e as Error).message;
    console.warn(`[access] durable store ${cfg.table} unreadable; the Access tenant answers 503 until a restart reaches it:`, unavailable);
  }
}

let retrying: Promise<void> | null = null;
/**
 * Try the configured store again after a failed boot (D-11): the health probe calls this while Access is
 * unavailable, so Access comes back when its table does instead of answering 503 until a restart. One attempt
 * at a time; resolves when that attempt ends, whatever its outcome (accessStoreUnavailable() says which).
 */
export function retryAccessStore(cfg: AccessStoreConfig = accessStoreConfig()): Promise<void> {
  if (!unavailable || durable) return Promise.resolve();
  retrying ??= initAccessStore(cfg).finally(() => { retrying = null; });
  return retrying;
}

/** A provider write happened (no-op on the mock). */
export function noteAccessWrite(): void { durable?.noteWrite(); }
/** The write sequence a route settles from (0 on the mock). */
export function accessWriteSeq(): number { return durable?.seq() ?? 0; }
/** Wait until the writes made since `since` are committed (immediately on the mock). */
export async function settleAccessWrites(since: number): Promise<void> { if (durable) await durable.settle(since); }

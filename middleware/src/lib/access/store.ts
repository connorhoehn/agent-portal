// The Access tenant's durable store (ledger P-23), storage-agnostic.
//
// providers/access.ts keeps its rules synchronous over eight row arrays
// (lib/access/tables.ts). On the mock plane those arrays are the registered
// fixtures and nothing is persisted. With a durable store selected
// (ACCESS_STORE / ACCESS_DYNAMODB_ENDPOINT / ACCESS_TABLE, store-select.ts) the
// arrays are hydrated from an AccessRowStore at boot, and every write's changed
// rows are committed back through `commit` before the route answers.
//
// An AccessRowStore only stores rows by (table, key) with a revision number.
// `commit` is a batch of puts and deletes, each guarded by the revision the
// writer last read: a row another process changed meanwhile fails the whole
// batch with AccessStoreConflictError, never a silent overwrite. Implementations:
// MemoryAccessRowStore (below, tests and the contract), DynamoAccessRowStore
// (store-dynamo.ts: DynamoDB Local, the managed-nosql-store, or AWS DynamoDB).
// An Aurora one would implement the same interface over schema/access_schema.sql.

import type { AccessCatalogRow } from '../../mock/access-catalog.js';
import type { AccessPolicyRow } from '../../mock/access-policies.js';
import type { AccessEventRow, AccessRequestRow, AccessStepRow } from '../../mock/access-requests.js';
import type { AccessReviewItemRow, AccessReviewRow } from '../../mock/access-reviews.js';
import type { AccessDelegationRow } from '../../mock/access-delegations.js';
import type { AccessRuleRow } from '../../mock/access-rules.js';

export interface AccessRowsByTable {
  catalog: AccessCatalogRow;
  policies: AccessPolicyRow;
  requests: AccessRequestRow;
  steps: AccessStepRow;
  events: AccessEventRow;
  reviews: AccessReviewRow;
  reviewItems: AccessReviewItemRow;
  delegations: AccessDelegationRow;
  rules: AccessRuleRow;
}
export type AccessTableName = keyof AccessRowsByTable;
export const ACCESS_TABLE_NAMES: readonly AccessTableName[] = ['catalog', 'policies', 'requests', 'steps', 'events', 'reviews', 'reviewItems', 'delegations', 'rules'];

/** A row's key inside its table: its id, or `<requestId>#<step>` for an approval step. */
export function accessRowKey(table: AccessTableName, row: unknown): string {
  if (table === 'steps') { const s = row as AccessStepRow; return `${s.requestId}#${s.step}`; }
  return (row as { id: string }).id;
}

export type AccessSnapshot = { [T in AccessTableName]: Array<{ row: AccessRowsByTable[T]; rev: number }> };

/** One guarded write: `rev` is the revision the writer read (0 = must not exist yet); a put stores rev + 1. */
export type AccessWrite =
  | { op: 'put'; table: AccessTableName; key: string; row: unknown; rev: number }
  | { op: 'delete'; table: AccessTableName; key: string; rev: number };

export class AccessStoreConflictError extends Error {
  constructor(readonly table: AccessTableName, readonly key: string) {
    super(`Access store: ${table} ${key} was changed by another writer`);
    this.name = 'AccessStoreConflictError';
  }
}

/**
 * The most rows one commit may carry: DynamoDB's TransactWriteItems limit. A commit is one transaction, so "every
 * write, or none" holds; a larger one is refused before anything is written (AccessCommitTooLargeError), never
 * split into transactions that could half-land (audit D-7). The first-boot seed is the one multi-transaction write,
 * and it is resumable instead (tables.ts useAccessRowStore).
 */
export const ACCESS_COMMIT_MAX_ROWS = 100;

export class AccessCommitTooLargeError extends Error {
  constructor(readonly rows: number) {
    super(`Access store: one commit carries at most ${ACCESS_COMMIT_MAX_ROWS} rows; this one had ${rows}, so nothing was written`);
    this.name = 'AccessCommitTooLargeError';
  }
}

export interface AccessRowStore {
  readonly kind: 'memory' | 'dynamo';
  /** Every row with its revision, or null until the store is marked seeded (a half-copied seed reads null). */
  load(): Promise<AccessSnapshot | null>;
  /** Every row present, seeded or not: what a first boot that died part-way left behind. */
  loadRows(): Promise<AccessSnapshot>;
  /** Mark the store seeded: written only after the whole seed is in. */
  markSeeded(): Promise<void>;
  /**
   * Apply every write, or none: one transaction. A stale revision throws AccessStoreConflictError; more than
   * ACCESS_COMMIT_MAX_ROWS rows throws AccessCommitTooLargeError before anything is written.
   */
  commit(writes: readonly AccessWrite[]): Promise<void>;
  close?(): Promise<void>;
}

export function emptySnapshot(): AccessSnapshot {
  return { catalog: [], policies: [], requests: [], steps: [], events: [], reviews: [], reviewItems: [], delegations: [], rules: [] };
}

/** In-process AccessRowStore: the contract's reference, and what tests hydrate from. */
export class MemoryAccessRowStore implements AccessRowStore {
  readonly kind = 'memory' as const;
  private seeded = false;
  private readonly rows = new Map<string, { table: AccessTableName; key: string; row: unknown; rev: number }>();
  /** Writes the next commit throws on (a test's injected outage), then clears. */
  failNext: Error | null = null;

  async load(): Promise<AccessSnapshot | null> {
    return this.seeded ? this.loadRows() : null;
  }
  async loadRows(): Promise<AccessSnapshot> {
    const out = emptySnapshot();
    for (const r of this.rows.values()) (out[r.table] as Array<{ row: unknown; rev: number }>).push({ row: structuredClone(r.row), rev: r.rev });
    return out;
  }
  async markSeeded(): Promise<void> { this.seeded = true; }
  async commit(writes: readonly AccessWrite[]): Promise<void> {
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
    if (writes.length > ACCESS_COMMIT_MAX_ROWS) throw new AccessCommitTooLargeError(writes.length);
    for (const w of writes) {
      const have = this.rows.get(`${w.table}|${w.key}`);
      if ((have?.rev ?? 0) !== w.rev) throw new AccessStoreConflictError(w.table, w.key);
    }
    for (const w of writes) {
      const id = `${w.table}|${w.key}`;
      if (w.op === 'delete') this.rows.delete(id);
      else this.rows.set(id, { table: w.table, key: w.key, row: structuredClone(w.row), rev: w.rev + 1 });
    }
  }
  /** Another process's write, for the conflict tests. */
  bump(table: AccessTableName, key: string, row: unknown): void {
    const id = `${table}|${key}`;
    this.rows.set(id, { table, key, row: structuredClone(row), rev: (this.rows.get(id)?.rev ?? 0) + 1 });
  }
}

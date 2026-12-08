// Which RunbookStore the process uses (the lib/social-chat.ts rule): the mock
// is the default; Dynamo is opt-in via RUNBOOK_DYNAMODB_ENDPOINT / RUNBOOK_TABLE
// or RUNBOOK_STORE=dynamo. Off the mock plane with no table configured, the
// boot (store-init.ts) swaps in a store that answers 503 rather than the
// fixtures (ledger P-23). Cached per process; tests inject with setRunbookStore.
import { fixtureRunbookSources } from '../../mock/runbooks.js';
import { RowsRunbookStore } from './store-rows.js';
import { DynamoRunbookStore, createRunbookDynamoClient, runbookStoreConfig, type RunbookStoreConfig } from './store-dynamo.js';
import { ensureRunbookTableOnce } from './store-table.js';
import type { RunbookStore } from './store.js';

let current: RunbookStore | null = null;

export function createRunbookStore(cfg: RunbookStoreConfig = runbookStoreConfig()): RunbookStore {
  if (cfg.store !== 'dynamo') return new RowsRunbookStore(fixtureRunbookSources);
  const client = createRunbookDynamoClient(cfg);
  // A local emulator starts empty; create the table on first use. The cloud table is CDK's, so never create there.
  if (cfg.endpoint) void ensureRunbookTableOnce(client, cfg.table).catch((e: unknown) => console.warn('[runbooks] could not ensure table', cfg.table, e));
  return new DynamoRunbookStore(client, cfg.table);
}

export function runbookStore(): RunbookStore { return (current ??= createRunbookStore()); }
export function setRunbookStore(next: RunbookStore | null): void { current = next; }

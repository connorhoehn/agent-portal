// Boot step for runbooks and run reports (ledger P-23), the Access store's
// shape. With a table configured: on a local emulator create it, and on the
// mock plane seed it once, when empty, from the mock's rows, so a durable dev
// run opens on the library the mock shows (off the mock a real table starts
// empty). With none configured off the mock plane: every read and write
// answers 503 naming RUNBOOK_TABLE, instead of the fixtures whose writes a
// restart loses; RUNBOOK_STORE=memory keeps the fixtures on purpose.
// Only index.ts calls this, so tests and scripts keep the fixture default.
// Never fails the boot.
import { config } from '../../config.js';
import { setRunReportStore } from '../run-reports/store-select.js';
import { fixtureTableRows } from './fixture-rows.js';
import { createRunbookDynamoClient, runbookStoreConfig, type RunbookStoreConfig } from './store-dynamo.js';
import { setRunbookStore } from './store-select.js';
import { ensureRunbookTableOnce, seedRunbookTableIfEmpty } from './store-table.js';
import { unavailableRunReportStore, unavailableRunbookStore } from './store-unavailable.js';

export async function initRunbookStores(cfg: RunbookStoreConfig = runbookStoreConfig(), mockPlane: boolean = config.mock.aurora): Promise<'fixtures' | 'unavailable' | 'durable'> {
  if (cfg.store !== 'dynamo') {
    if (mockPlane || cfg.explicit) return 'fixtures';
    setRunbookStore(unavailableRunbookStore());
    setRunReportStore(unavailableRunReportStore());
    console.warn('[runbooks] no runbook table is configured (RUNBOOK_TABLE): runbooks and run reports answer 503 until one is');
    return 'unavailable';
  }
  const client = createRunbookDynamoClient(cfg);
  try {
    if (cfg.endpoint) await ensureRunbookTableOnce(client, cfg.table);
    const n = mockPlane ? await seedRunbookTableIfEmpty(client, cfg.table, fixtureTableRows()) : 0;
    console.log(`[runbooks] durable store: table ${cfg.table}${n ? `, seeded ${n} items from the mock` : ''}`);
  } catch (e) {
    console.warn(`[runbooks] durable store ${cfg.table} is not reachable yet; reads and writes fail until it is:`, (e as Error).message);
  } finally {
    client.destroy();
  }
  return 'durable';
}

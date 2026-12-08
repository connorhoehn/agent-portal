// Boot step for design reviews (ledger P-23), the runbook store's shape. With a
// table configured: on a local emulator create it, and on the mock plane seed
// it once, when empty, from the mock's threads (off the mock a real table
// starts empty). With none configured off the mock plane: every read and write
// answers 503 naming DESIGN_REVIEW_TABLE, instead of the fixtures whose writes
// a restart loses; DESIGN_REVIEW_STORE=memory keeps the fixtures on purpose.
// Only index.ts calls this, so tests and scripts keep the fixture default.
// Never fails the boot.
import { config } from '../../config.js';
import { designReviewDocs } from '../../mock/design-reviews.js';
import {
  DynamoDesignReviewStore, createDesignReviewDynamoClient, designReviewStoreConfig, ensureDesignReviewTable,
  seedDesignReviewTableIfEmpty, type DesignReviewStoreConfig,
} from './store-dynamo.js';
import { setDesignReviewStore, unavailableDesignReviewStore } from './store.js';

export async function initDesignReviewStore(
  cfg: DesignReviewStoreConfig = designReviewStoreConfig(), mockPlane: boolean = config.mock.aurora,
): Promise<'fixtures' | 'unavailable' | 'durable'> {
  if (cfg.store !== 'dynamo') {
    if (mockPlane || cfg.explicit) return 'fixtures';
    setDesignReviewStore(unavailableDesignReviewStore());
    console.warn('[design-reviews] no design review table is configured (DESIGN_REVIEW_TABLE): design reviews answer 503 until one is');
    return 'unavailable';
  }
  const client = createDesignReviewDynamoClient(cfg);
  setDesignReviewStore(new DynamoDesignReviewStore(client, cfg.table));
  try {
    if (cfg.endpoint) await ensureDesignReviewTable(client, cfg.table);
    const n = mockPlane ? await seedDesignReviewTableIfEmpty(client, cfg.table, designReviewDocs.rows('default')) : 0;
    console.log(`[design-reviews] durable store: table ${cfg.table}${n ? `, seeded ${n} reviews from the mock` : ''}`);
  } catch (e) {
    console.warn(`[design-reviews] durable store ${cfg.table} is not reachable yet; reads and writes fail until it is:`, (e as Error).message);
  }
  return 'durable';
}

// The Access store contract (ledger P-23): run the Access mock suites with
// their rows committed to a real AccessRowStore, and after every test read the
// store back and require it to equal what the suite left in the tables.
//
//   ACCESS_CONTRACT_STORE=memory npm test -- access                 (MemoryAccessRowStore)
//   ACCESS_CONTRACT_STORE=dynamo ACCESS_DYNAMODB_ENDPOINT=http://127.0.0.1:8000 npm test -- access
//                                                                   (DynamoDB Local / managed-nosql-store; one table per file)
//
// jest.config.cjs adds this file to setupFilesAfterEnv only when
// ACCESS_CONTRACT_STORE is set, so the ordinary run is untouched. Modules are
// imported inside the hooks, after the test file's own jest.mock calls.
import { randomBytes } from 'node:crypto';

const which = (process.env['ACCESS_CONTRACT_STORE'] ?? '').trim();

type Snap = Record<string, Array<{ row: unknown }>>;
const canon = (rows: readonly unknown[], key: (r: unknown) => string) =>
  [...rows].map((r) => JSON.parse(JSON.stringify(r)) as unknown).sort((a, b) => key(a).localeCompare(key(b)));

if (which === 'memory' || which === 'dynamo') {
  let close: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    const tables = await import('../lib/access/tables.js');
    if (which === 'memory') {
      const { MemoryAccessRowStore } = await import('../lib/access/store.js');
      tables.useAccessStoreOverFixtures(new MemoryAccessRowStore());
      return;
    }
    const d = await import('../lib/access/store-dynamo.js');
    const cfg = { ...d.accessStoreConfig({ ...process.env, ACCESS_STORE: 'dynamo' }), table: `acctest-${randomBytes(5).toString('hex')}` };
    const client = d.createAccessDynamoClient(cfg);
    await d.ensureAccessTable(client, cfg.table);
    tables.useAccessStoreOverFixtures(new d.DynamoAccessRowStore(client, cfg.table));
    close = async () => { await d.dropAccessTable(client, cfg.table); client.destroy(); };
  }, 30_000);

  afterEach(async () => {
    const tables = await import('../lib/access/tables.js');
    const { ACCESS_TABLE_NAMES, accessRowKey } = await import('../lib/access/store.js');
    const t = tables.durableAccessTables();
    if (!t) throw new Error('access store contract: the durable tables were replaced during the test');
    // Commit whatever the test left (including its direct fixture edits), then read the store back.
    t.noteWrite();
    await tables.settleAccessWrites(0);
    const snap = (await t.store.load()) as unknown as Snap | null;
    if (!snap) throw new Error('access store contract: the store is empty after a commit');
    for (const name of ACCESS_TABLE_NAMES) {
      const key = (r: unknown) => accessRowKey(name, r);
      expect({ table: name, rows: canon(snap[name]!.map((e) => e.row), key) }).toEqual({ table: name, rows: canon(t.rows(name), key) });
    }
  }, 30_000);

  afterAll(async () => {
    const tables = await import('../lib/access/tables.js');
    tables.useMockAccessTables();
    await close?.();
  }, 30_000);
}

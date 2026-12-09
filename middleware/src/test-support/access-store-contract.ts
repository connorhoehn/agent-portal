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
import { readFileSync } from 'node:fs';

const which = (process.env['ACCESS_CONTRACT_STORE'] ?? '').trim();

// Suites that open their own AccessRowStore in every test (and break it on purpose) cannot also
// have this file's store under them: its afterEach would read back a store the test replaced, or
// retry a write the test made conflict. They are named here, and the name only counts while the
// file still drives a real store itself, on both backends.
const OWNS_THE_STORE: Record<string, string> = {
  'src/lib/access/__tests__/access-store.test.ts':
    'the store\'s own suite: each test opens a MemoryAccessRowStore, and a DynamoAccessRowStore when ACCESS_DYNAMODB_ENDPOINT is set',
};
function ownsTheStore(): boolean {
  const path = (expect.getState().testPath ?? '').replace(/\\/g, '/');
  const key = Object.keys(OWNS_THE_STORE).find((k) => path.endsWith(`/${k}`));
  if (!key) return false;
  const src = readFileSync(path, 'utf8');
  for (const must of ['useAccessRowStore(', 'new MemoryAccessRowStore(', 'new DynamoAccessRowStore(']) {
    if (!src.includes(must)) throw new Error(`access store contract: ${key} is listed as owning the store but no longer calls ${must}`);
  }
  return true;
}

type Snap = Record<string, Array<{ row: unknown }>>;
const canon = (rows: readonly unknown[], key: (r: unknown) => string) =>
  [...rows].map((r) => JSON.parse(JSON.stringify(r)) as unknown).sort((a, b) => key(a).localeCompare(key(b)));

if (which === 'memory' || which === 'dynamo') {
  let close: (() => Promise<void>) | null = null;
  let own = false;

  beforeAll(async () => {
    own = ownsTheStore();
    if (own) return;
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
    if (own) return;
    const tables = await import('../lib/access/tables.js');
    const { ACCESS_TABLE_NAMES, accessRowKey } = await import('../lib/access/store.js');
    const t = tables.durableAccessTables();
    if (!t) throw new Error('access store contract: the durable tables were replaced during the test');
    // Commit whatever the test left (including its direct fixture edits), then read the store back.
    t.noteWrite();
    await tables.settleAccessWrites(0);
    const snap = (await t.store.loadRows()) as unknown as Snap | null;
    if (!snap) throw new Error('access store contract: the store is empty after a commit');
    for (const name of ACCESS_TABLE_NAMES) {
      const key = (r: unknown) => accessRowKey(name, r);
      expect({ table: name, rows: canon(snap[name]!.map((e) => e.row), key) }).toEqual({ table: name, rows: canon(t.rows(name), key) });
    }
  }, 30_000);

  afterAll(async () => {
    if (own) return;
    const tables = await import('../lib/access/tables.js');
    tables.useMockAccessTables();
    await close?.();
  }, 30_000);
}

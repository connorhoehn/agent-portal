// The design review store contract (ledger P-23): run the design review suites
// with every store call answered by a real store, the runbook harness's shape
// (runbook-store-contract.ts).
//
//   DESIGN_REVIEW_CONTRACT_STORE=memory npm test -- design     (a second FixtureDesignReviewStore on private rows)
//   DESIGN_REVIEW_CONTRACT_STORE=dynamo DESIGN_REVIEW_DYNAMODB_ENDPOINT=http://127.0.0.1:8000 npm test -- design
//                                       (DynamoDB Local / managed-nosql-store; one table per file)
//
// How: designReviewStore() becomes a contract store. Before each call the
// durable store is brought level with the mock fixture (a suite resets it); a
// read is answered by the durable store; a write runs on the durable store and
// then on the fixture store, and the two must agree on success or the same
// error. After every test the durable store is read back and must equal the
// fixture. Calls are serialised, so a race still sees exactly one winner, from
// the durable store's own revision check.
//
// jest.config.cjs adds this file to setupFilesAfterEnv only when
// DESIGN_REVIEW_CONTRACT_STORE is set, so the ordinary run is untouched.
import { randomBytes } from 'node:crypto';
import type { DesignReviewStore, StoredDesignReview } from '../lib/design-reviews/store.js';

const which = (process.env['DESIGN_REVIEW_CONTRACT_STORE'] ?? '').trim();

interface Durable {
  store: DesignReviewStore;
  level(rows: StoredDesignReview[]): Promise<void>;
  close(): Promise<void>;
}

function stableJson(v: unknown): string {
  return JSON.stringify(JSON.parse(JSON.stringify(v ?? null)), (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x));
}
const canon = (rows: StoredDesignReview[]): string => stableJson(rows.map((r) => stableJson(r)).sort());

if (which === 'memory' || which === 'dynamo') {
  if (which === 'dynamo') jest.setTimeout(30_000);
  let durable: Durable | null = null;
  let oracle: DesignReviewStore | null = null;
  let levelled: string | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  async function levelWithFixtures(): Promise<void> {
    const rows = await oracle!.list();
    const fp = canon(rows);
    if (fp === levelled) return;
    await durable!.level(rows);
    levelled = fp;
  }
  async function settle(fn: () => Promise<unknown>): Promise<{ ok: true; value: unknown } | { ok: false; err: unknown }> {
    try { return { ok: true, value: await fn() }; } catch (err) { return { ok: false, err }; }
  }
  const said = (r: { ok: boolean; err?: unknown }) => (r.ok ? 'succeeded' : `threw ${(r.err as Error).name}: ${(r.err as Error).message}`);

  const contract: DesignReviewStore = {
    kind: 'fixtures',
    list: () => serial(async () => { await levelWithFixtures(); return durable!.store.list(); }),
    get: (id) => serial(async () => { await levelWithFixtures(); return durable!.store.get(id); }),
    put: (doc, prevRev) => serial(async () => {
      await levelWithFixtures();
      const dr = await settle(() => durable!.store.put(structuredClone(doc), prevRev));
      const fr = await settle(() => oracle!.put(structuredClone(doc), prevRev));
      levelled = canon(await oracle!.list());
      if (dr.ok !== fr.ok || (!dr.ok && !fr.ok && (dr.err as Error).constructor !== (fr.err as Error).constructor)) {
        throw new Error(`design review store contract: put disagrees — durable ${said(dr)}, fixtures ${said(fr)}`);
      }
      if (!dr.ok) throw dr.err;
    }),
  };
  function serial<T>(run: () => Promise<T>): Promise<T> {
    const p = queue.then(run, run);
    queue = p.catch(() => undefined);
    return p;
  }

  beforeAll(async () => {
    const s = await import('../lib/design-reviews/store.js');
    oracle = new s.FixtureDesignReviewStore();
    if (which === 'memory') {
      let mine = new s.FixtureDesignReviewStore(() => []);
      durable = {
        get store() { return mine; },
        async level(rows) {
          const docs = rows.map((r) => structuredClone(r.doc));
          mine = new s.FixtureDesignReviewStore(() => docs, new Map(rows.map((r) => [r.doc.id, r.rev])));
        },
        async close() { /* nothing to drop */ },
      };
    } else {
      const d = await import('../lib/design-reviews/store-dynamo.js');
      const { DeleteTableCommand } = await import('@aws-sdk/client-dynamodb');
      const cfg = { ...d.designReviewStoreConfig({ ...process.env, DESIGN_REVIEW_STORE: 'dynamo' }), table: `drcontract-${randomBytes(5).toString('hex')}` };
      const client = d.createDesignReviewDynamoClient(cfg);
      await d.ensureDesignReviewTable(client, cfg.table);
      const store = new d.DynamoDesignReviewStore(client, cfg.table);
      durable = {
        store,
        async level(rows) {
          // Diff against what the table holds (the store's own writes included), not against the last level.
          const held = new Map((await store.list()).map((r) => [r.doc.id, stableJson(r)]));
          const put = rows.filter((r) => held.get(r.doc.id) !== stableJson(r));
          const del = [...held.keys()].filter((id) => !rows.some((r) => r.doc.id === id));
          await d.writeDesignReviewItems(client, cfg.table, JSON.parse(JSON.stringify(put)) as StoredDesignReview[], del);
        },
        async close() { await client.send(new DeleteTableCommand({ TableName: cfg.table })).catch(() => undefined); client.destroy(); },
      };
    }
    s.setDesignReviewStore(contract);
  }, 30_000);

  afterEach(async () => {
    if (!durable || !oracle) return;
    await queue;
    if (levelled === null) return; // the test never touched the store
    // The durable store must hold exactly what the fixture held after the last call.
    const want = canon(await oracle.list());
    if (want !== levelled) { levelled = null; return; } // the test reset the fixture after its last call; the next call re-levels
    expect(canon(await durable.store.list())).toEqual(want);
  }, 30_000);

  afterAll(async () => {
    const s = await import('../lib/design-reviews/store.js');
    s.setDesignReviewStore(null);
    await queue;
    await durable?.close();
  }, 30_000);
}

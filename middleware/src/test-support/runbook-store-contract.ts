// The runbook store contract (ledger P-23): run the runbook and run-report
// suites with every store call answered by a real durable store, the Access
// harness's shape (access-store-contract.ts).
//
//   RUNBOOK_CONTRACT_STORE=memory npm test -- runbook run-report      (a private RowsRunbookStore)
//   RUNBOOK_CONTRACT_STORE=dynamo RUNBOOK_DYNAMODB_ENDPOINT=http://127.0.0.1:8000 npm test -- runbook run-report
//                                       (DynamoDB Local / managed-nosql-store; one table per file)
//
// How: runbookStore() and runReportStore() become a contract store. Before each
// call the durable table is brought level with the mock fixtures (a suite resets
// or edits them directly); a read is answered by the durable store; a write
// runs on the durable store and then on the fixture store, and the two must
// agree on success or the same error. After every test the durable table is
// read back and must equal what the fixtures hold. Calls are serialised, so a
// race test still sees exactly one winner, from the durable store's own guard.
//
// jest.config.cjs adds this file to setupFilesAfterEnv only when
// RUNBOOK_CONTRACT_STORE is set, so the ordinary run is untouched.
import { randomBytes } from 'node:crypto';
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { RunbookStore } from '../lib/runbooks/store.js';
import type { RunReportStore } from '../lib/run-reports/store.js';
import type { RunbookTableRows, TableItem } from '../lib/runbooks/store-table.js';

const which = (process.env['RUNBOOK_CONTRACT_STORE'] ?? '').trim();

/** A durable backend the harness can level with the fixtures and read back. */
interface Durable {
  runbooks: RunbookStore;
  reports: RunReportStore;
  /** Make the store hold exactly these rows. */
  level(rows: RunbookTableRows): Promise<void>;
  dump(): Promise<RunbookTableRows>;
  close(): Promise<void>;
}

const READS = new Set(['getRunbook', 'listRunbooks', 'getVersion', 'listVersions', 'getProposal', 'listProposals', 'listApplications', 'getBrief', 'listBriefs', 'getReport', 'listReports']);

function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x));
}
const canonRows = (rows: RunbookTableRows): Record<string, string[]> =>
  Object.fromEntries(Object.entries(rows).map(([k, list]) => [k, (list as unknown[]).map((r) => stableJson(JSON.parse(JSON.stringify(r)))).sort()]));

if (which === 'memory' || which === 'dynamo') {
  // Every store call levels and reads a real table, so a suite's own 5s default is too tight under parallel workers.
  if (which === 'dynamo') jest.setTimeout(30_000);
  let durable: Durable | null = null;
  let levelled: string | null = null; // canon of the fixture rows the durable store was last levelled to
  let queue: Promise<unknown> = Promise.resolve();

  const fixtureRows = async (): Promise<RunbookTableRows> => (await import('../lib/runbooks/fixture-rows.js')).fixtureTableRows();
  async function levelWithFixtures(): Promise<void> {
    const rows = await fixtureRows();
    const fp = stableJson(canonRows(rows));
    if (fp === levelled) return;
    await durable!.level(rows);
    levelled = fp;
  }

  function contract<S extends object>(durableOf: () => S, fixtureOf: () => S): S {
    return new Proxy({} as S, {
      get(_t, prop) {
        if (prop === 'kind') return 'contract';
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return (...args: unknown[]) => {
          const run = async () => {
            await levelWithFixtures();
            const d = durableOf() as Record<string, (...a: unknown[]) => Promise<unknown>>;
            if (READS.has(prop)) return d[prop]!(...args);
            const f = fixtureOf() as Record<string, (...a: unknown[]) => Promise<unknown>>;
            const [dr, fr] = [await settle(() => d[prop]!(...structuredClone(args))), await settle(() => f[prop]!(...structuredClone(args)))];
            levelled = stableJson(canonRows(await fixtureRows()));
            if (dr.ok !== fr.ok || (!dr.ok && !fr.ok && (dr.err as Error).constructor !== (fr.err as Error).constructor)) {
              throw new Error(`runbook store contract: ${prop} disagrees — durable ${dr.ok ? 'succeeded' : `threw ${(dr.err as Error).name}: ${(dr.err as Error).message}`}, fixtures ${fr.ok ? 'succeeded' : `threw ${(fr.err as Error).name}: ${(fr.err as Error).message}`}`);
            }
            if (!dr.ok) throw dr.err;
            const [dv, fv] = [stableJson(JSON.parse(JSON.stringify(dr.value ?? null))), stableJson(JSON.parse(JSON.stringify(fr.ok ? fr.value ?? null : null)))];
            if (dv !== fv) throw new Error(`runbook store contract: ${prop} answered differently — durable ${dv.slice(0, 300)}, fixtures ${fv.slice(0, 300)}`);
            return dr.value;
          };
          const p = queue.then(run, run);
          queue = p.catch(() => undefined);
          return p;
        };
      },
    });
  }
  async function settle(fn: () => Promise<unknown>): Promise<{ ok: true; value: unknown } | { ok: false; err: unknown }> {
    try { return { ok: true, value: await fn() }; } catch (err) { return { ok: false, err }; }
  }

  beforeAll(async () => {
    const rowsMod = await import('../lib/runbooks/store-rows.js');
    const reportRows = await import('../lib/run-reports/store-rows.js');
    if (which === 'memory') {
      let src = rowsMod.privateRowSources();
      let rep = reportRows.privateRunReportSources();
      durable = {
        get runbooks() { return new rowsMod.RowsRunbookStore(src); },
        get reports() { return new reportRows.RowsRunReportStore(rep); },
        async level(rows) {
          const c = structuredClone(rows);
          src = { runbooks: () => c.runbooks, versions: () => c.versions, proposals: () => c.proposals, applications: () => c.applications, briefs: () => c.briefs };
          rep = { reports: () => c.reports };
        },
        async dump() {
          return structuredClone({ runbooks: src.runbooks(), versions: src.versions(), proposals: src.proposals(), applications: src.applications(), briefs: src.briefs(), reports: rep.reports() });
        },
        async close() { /* nothing to drop */ },
      };
    } else {
      const d = await import('../lib/runbooks/store-dynamo.js');
      const r = await import('../lib/run-reports/store-dynamo.js');
      const t = await import('../lib/runbooks/store-table.js');
      const cfg = { ...d.runbookStoreConfig({ ...process.env, RUNBOOK_STORE: 'dynamo' }), table: `rbcontract-${randomBytes(5).toString('hex')}` };
      const client: DynamoDBClient = d.createRunbookDynamoClient(cfg);
      await t.ensureRunbookTableOnce(client, cfg.table);
      const runbooks = new d.DynamoRunbookStore(client, cfg.table);
      const reports = new r.DynamoRunReportStore(client, cfg.table);
      const scanMap = async () => new Map((await t.scanTable(client, cfg.table)).map((i: TableItem) => [t.itemKey(i), stableJson(i)]));
      durable = {
        runbooks, reports,
        async level(rows) {
          // Diff against what the table holds (the store's own writes included), not against the last level.
          const held = await scanMap();
          const want = new Map(t.tableItems(JSON.parse(JSON.stringify(rows)) as RunbookTableRows).map((i) => [t.itemKey(i), i]));
          const put = [...want.entries()].filter(([k, i]) => held.get(k) !== stableJson(i)).map(([, i]) => i);
          const del = [...held.keys()].filter((k) => !want.has(k)).map((k) => { const [PK, SK] = k.split('\u0000'); return { PK, SK }; });
          await t.writeTableItems(client, cfg.table, put, del);
        },
        async dump() { return t.rowsFromItems(await t.scanTable(client, cfg.table)); },
        async close() { await d.dropRunbookTable(client, cfg.table); client.destroy(); },
      };
    }
    const fx = await import('../mock/runbooks.js');
    const fr = await import('../mock/run-reports.js');
    const selRb = await import('../lib/runbooks/store-select.js');
    const selRr = await import('../lib/run-reports/store-select.js');
    selRb.setRunbookStore(contract(() => durable!.runbooks, () => new rowsMod.RowsRunbookStore(fx.fixtureRunbookSources)));
    selRr.setRunReportStore(contract(() => durable!.reports, () => new reportRows.RowsRunReportStore(fr.fixtureRunReportSources)));
  }, 30_000);

  afterEach(async () => {
    if (!durable) return;
    await queue;
    if (levelled === null) return; // the test never touched the store
    // The durable table must hold exactly what the fixtures held after the last call.
    const fixtures = await fixtureRows();
    const fp = stableJson(canonRows(fixtures));
    if (fp !== levelled) { levelled = null; return; } // the test edited the fixtures after its last call; the next call re-levels
    expect(canonRows(await durable.dump())).toEqual(canonRows(fixtures));
  }, 30_000);

  afterAll(async () => {
    await queue;
    const selRb = await import('../lib/runbooks/store-select.js');
    const selRr = await import('../lib/run-reports/store-select.js');
    selRb.setRunbookStore(null);
    selRr.setRunReportStore(null);
    await durable?.close();
  }, 30_000);
}

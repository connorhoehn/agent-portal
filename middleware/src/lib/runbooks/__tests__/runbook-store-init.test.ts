// The boot step for runbooks and run reports (ledger P-23): off the mock plane
// with no table the stores answer 503 naming RUNBOOK_TABLE instead of serving
// the fixtures; on the mock plane an empty durable table is seeded once from
// the mock's rows, and what a store writes is read back by a fresh process.
// The durable cases run when RUNBOOK_DYNAMODB_ENDPOINT is set (DynamoDB Local or
// the managed-nosql-store).
jest.mock('../../../config.js', () => ({ config: { mock: { aurora: true } } }));

import { randomBytes } from 'node:crypto';
import { AppError } from '../../async-handler.js';
import { initRunbookStores } from '../store-init.js';
import { runbookStore, setRunbookStore } from '../store-select.js';
import { runReportStore, setRunReportStore } from '../../run-reports/store-select.js';
import { RUNBOOK_STORE_UNAVAILABLE } from '../store-unavailable.js';
import { DynamoRunbookStore, createRunbookDynamoClient, dropRunbookTable, runbookStoreConfig } from '../store-dynamo.js';
import { DynamoRunReportStore } from '../../run-reports/store-dynamo.js';
import { fixtureTableRows } from '../fixture-rows.js';
import { scanTable } from '../store-table.js';

jest.setTimeout(30_000);
afterEach(() => { setRunbookStore(null); setRunReportStore(null); });

const memory = runbookStoreConfig({});

describe('with no runbook table', () => {
  const saved = process.env['RUNBOOK_DYNAMODB_ENDPOINT'];
  beforeEach(() => { delete process.env['RUNBOOK_DYNAMODB_ENDPOINT']; });
  afterEach(() => { if (saved !== undefined) process.env['RUNBOOK_DYNAMODB_ENDPOINT'] = saved; });

  it('off the mock plane, every read and write answers 503 and names RUNBOOK_TABLE', async () => {
    expect(await initRunbookStores(memory, false)).toBe('unavailable');
    const err = await runbookStore().listRunbooks().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, message: RUNBOOK_STORE_UNAVAILABLE });
    await expect(runbookStore().putProposal({} as never)).rejects.toMatchObject({ status: 503 });
    await expect(runReportStore().listReports()).rejects.toMatchObject({ status: 503 });
    expect(RUNBOOK_STORE_UNAVAILABLE).toMatch(/RUNBOOK_TABLE/);
    expect(RUNBOOK_STORE_UNAVAILABLE).not.toMatch(/docs\/|\.md\b|ledger|P-23/);
  });

  it('is never a thenable, so awaiting the store itself does not throw', async () => {
    await initRunbookStores(memory, false);
    const s = runbookStore();
    await expect(Promise.resolve(s)).resolves.toBe(s);
  });

  it('on the mock plane, or with RUNBOOK_STORE=memory, keeps the fixtures', async () => {
    expect(await initRunbookStores(memory, true)).toBe('fixtures');
    expect((await runbookStore().listRunbooks()).items.length).toBeGreaterThan(0);
    setRunbookStore(null);
    expect(await initRunbookStores(runbookStoreConfig({ RUNBOOK_STORE: 'memory' }), false)).toBe('fixtures');
    expect((await runbookStore().listRunbooks()).items.length).toBeGreaterThan(0);
  });
});

const endpoint = process.env['RUNBOOK_DYNAMODB_ENDPOINT']?.trim();
(endpoint ? describe : describe.skip)('with a durable runbook table', () => {
  const cfg = { ...runbookStoreConfig({ ...process.env, RUNBOOK_STORE: 'dynamo' }), table: `rbinit-${randomBytes(5).toString('hex')}` };
  const client = createRunbookDynamoClient(cfg);
  afterAll(async () => { await dropRunbookTable(client, cfg.table); client.destroy(); });

  it('creates the table and seeds it once from the mock, then never again', async () => {
    expect(await initRunbookStores(cfg, true)).toBe('durable');
    const rows = fixtureTableRows();
    const want = rows.runbooks.length + rows.versions.length + rows.proposals.length + rows.applications.length + rows.briefs.length + rows.reports.length;
    expect((await scanTable(client, cfg.table)).length).toBe(want);
    const store = new DynamoRunbookStore(client, cfg.table);
    const first = rows.runbooks[0]!;
    expect(await store.getRunbook(first.id)).toEqual(JSON.parse(JSON.stringify(first)));
    // A write survives a second boot: the table is not reseeded over it.
    await store.putRunbook({ ...first, updated_at: '2026-12-08T00:00:00.000Z' }, first.updated_at);
    expect(await initRunbookStores(cfg, true)).toBe('durable');
    expect((await new DynamoRunbookStore(client, cfg.table).getRunbook(first.id))?.updated_at).toBe('2026-12-08T00:00:00.000Z');
    expect((await scanTable(client, cfg.table)).length).toBe(want);
  });

  it('reads back a run report and its debrief through a fresh store (a restart)', async () => {
    const report = fixtureTableRows().reports[0]!;
    const reports = new DynamoRunReportStore(client, cfg.table);
    expect(await reports.getReport(report.runRef)).toEqual(JSON.parse(JSON.stringify(report)));
    const again = new DynamoRunReportStore(createRunbookDynamoClient(cfg), cfg.table);
    expect((await again.listReports({ limit: 200 })).items.map((r) => r.runRef)).toContain(report.runRef);
  });

  it('off the mock plane a durable table is not seeded', async () => {
    const empty = { ...cfg, table: `${cfg.table}-off` };
    expect(await initRunbookStores(empty, false)).toBe('durable');
    expect(await scanTable(client, empty.table)).toEqual([]);
    await dropRunbookTable(client, empty.table);
  });
});

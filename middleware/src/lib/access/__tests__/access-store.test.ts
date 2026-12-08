// The Access tenant's durable store (ledger P-23): seeding, a restart that
// reads back every kind of write, a failed commit's rollback and 503, another
// writer's conflict, and the gate when a configured store is unreadable. Runs
// on MemoryAccessRowStore, and also on DynamoAccessRowStore when
// ACCESS_DYNAMODB_ENDPOINT is set (DynamoDB Local or the managed-nosql-store).
//
// The whole Access suite runs against a real store too, through the contract
// harness: ACCESS_CONTRACT_STORE=memory|dynamo (test-support/access-store-contract.ts).
import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';

jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));

import {
  casRequest, endDelegation, findRequest, insertDelegation, insertReview, listEvents, listRequests, listReviewItems,
  listReviews, listDelegations, casReviewItem, ACCESS_STORE_UNAVAILABLE,
} from '../../../providers/access.js';
import { MemoryAccessRowStore, type AccessRowStore } from '../store.js';
import { accessStoreConfig, createAccessDynamoClient, dropAccessTable, DynamoAccessRowStore, ensureAccessTable } from '../store-dynamo.js';
import {
  accessTables, durableAccessTables, initAccessStore, settleAccessWrites, accessWriteSeq, useAccessRowStore, useMockAccessTables,
} from '../tables.js';
import { settleAccessReply, ACCESS_STORE_WRITE_FAILED } from '../settle-reply.js';
import { fixtureRegistry } from '../../../mock/core/index.js';

jest.setTimeout(30_000);

const endpoint = process.env['ACCESS_DYNAMODB_ENDPOINT']?.trim();
type Backend = { name: string; open: () => Promise<{ store: AccessRowStore; reopen: () => AccessRowStore; close: () => Promise<void> }> };
const backends: Backend[] = [
  { name: 'MemoryAccessRowStore', open: async () => { const s = new MemoryAccessRowStore(); return { store: s, reopen: () => s, close: async () => undefined }; } },
];
if (endpoint) {
  backends.push({
    name: 'DynamoAccessRowStore',
    open: async () => {
      const cfg = { ...accessStoreConfig({ ...process.env, ACCESS_STORE: 'dynamo' }), table: `acctest-${randomBytes(5).toString('hex')}` };
      const client = createAccessDynamoClient(cfg);
      await ensureAccessTable(client, cfg.table);
      return {
        store: new DynamoAccessRowStore(client, cfg.table),
        reopen: () => new DynamoAccessRowStore(createAccessDynamoClient(cfg), cfg.table),
        close: async () => { await dropAccessTable(client, cfg.table); client.destroy(); },
      };
    },
  });
}

const at = '2026-12-08T10:00:00.000Z';

afterEach(() => { useMockAccessTables(); fixtureRegistry.resetAll('default'); });

describe.each(backends)('$name', ({ open }) => {
  it('seeds an empty store from the mock seed once, then a restart reads every kind of write back', async () => {
    const { store, reopen, close } = await open();
    try {
      const t = await useAccessRowStore(store);
      expect(t.rows('requests').length).toBeGreaterThan(0);
      const seededRequests = listRequests().length;

      // A grant provisioned, then revoked; a renewal-style patch; a delegation started and ended; a campaign and a decided item.
      const pending = listRequests().find((r) => r.status === 'approved') ?? listRequests()[0]!;
      const since = accessWriteSeq();
      const moved = casRequest(pending.id, { from: [pending.status] }, { status: 'provisioned', provisionedAt: at }, [{ kind: 'provisioned', before: pending.status, after: 'provisioned', reason: 'test' }], null, at);
      expect(moved?.status).toBe('provisioned');
      casRequest(pending.id, { from: ['provisioned'] }, { status: 'revoked' }, [{ kind: 'revoked', before: 'provisioned', after: 'revoked', reason: 'left the team' }], 'u-priya', at);
      const dlg = insertDelegation({ delegatorId: 'u-priya', delegateId: 'u-nora', startsAt: at, endsAt: '2026-12-20T00:00:00.000Z', reason: 'leave', createdAt: at, endedAt: null, endedBy: null } as never, 'leave');
      endDelegation(dlg.id, 'u-priya', 'back early', at);
      const { review, items } = insertReview({ tenant: 'orgiq', title: 'Contract campaign', status: 'open', openedBy: 'u-priya', openedAt: at, closesAt: '2026-12-22T00:00:00.000Z', closedAt: null } as never, [{ userId: 'u-eli', tenant: 'orgiq', role: 'sme', decision: null, decidedBy: null, decidedAt: null, comment: null, revocationRequestId: null } as never]);
      casReviewItem(items[0]!.id, { decided: null }, { decision: 'keep', decidedBy: 'u-priya', decidedAt: at, comment: 'still needed' });
      await settleAccessWrites(since);

      const before = { requests: listRequests(), events: listEvents(), reviews: listReviews(), items: listReviewItems(), delegations: listDelegations() };

      // "Restart": a new process hydrates from the same store; nothing is re-seeded.
      useMockAccessTables();
      await useAccessRowStore(reopen());
      const sortById = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
      expect(sortById(listRequests())).toEqual(sortById(before.requests));
      expect(sortById(listEvents())).toEqual(sortById(before.events));
      expect(sortById(listReviews())).toEqual(sortById(before.reviews));
      expect(sortById(listReviewItems())).toEqual(sortById(before.items));
      expect(sortById(listDelegations())).toEqual(sortById(before.delegations));
      expect(listRequests()).toHaveLength(seededRequests);
      expect(findRequest(pending.id)?.status).toBe('revoked');
      expect(listReviews().some((r) => r.id === review.id)).toBe(true);
      expect(listEvents().filter((e) => e.requestId === pending.id).map((e) => e.kind)).toEqual(expect.arrayContaining(['provisioned', 'revoked']));
    } finally { await close(); }
  });

  it('refuses a write over a row another writer changed, and reloads that writer\'s row', async () => {
    const { store, reopen, close } = await open();
    try {
      await useAccessRowStore(store);
      const target = listRequests()[0]!;
      // Another process moves the same request first.
      const other = new (await import('../tables.js')).DurableAccessTables(reopen(), (await reopen().load())!);
      other.rows('requests').find((r) => r.id === target.id)!.justification = 'changed elsewhere';
      other.noteWrite();
      await other.settle(0);

      const since = accessWriteSeq();
      casRequest(target.id, { from: [target.status] }, { justification: 'changed here' }, [], null, at);
      await expect(settleAccessWrites(since)).rejects.toThrow(/changed by another writer/);
      expect(findRequest(target.id)?.justification).toBe('changed elsewhere');
    } finally { await close(); }
  });
});

describe('a failed commit', () => {
  it('rolls the change back and the write route answers 503', async () => {
    const store = new MemoryAccessRowStore();
    await useAccessRowStore(store);
    const target = listRequests()[0]!;
    const app = express();
    app.use(express.json());
    app.use('/api/access', settleAccessReply);
    app.post('/api/access/touch', (_req, res) => {
      casRequest(target.id, { from: [target.status] }, { justification: 'not saved' }, [], null, at);
      res.json({ ok: true });
    });
    store.failNext = new Error('store offline');
    const res = await request(app).post('/api/access/touch').send({});
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: ACCESS_STORE_WRITE_FAILED });
    expect(findRequest(target.id)?.justification).toBe(target.justification);

    // The next write goes through.
    const ok = await request(app).post('/api/access/touch').send({});
    expect(ok.status).toBe(200);
    expect(findRequest(target.id)?.justification).toBe('not saved');
    expect((await store.load())!.requests.find((e) => e.row.id === target.id)!.row.justification).toBe('not saved');
  });
});

describe('selection', () => {
  it('is the mock unless a store is configured, and a configured store that cannot be read answers 503, never the mock', async () => {
    await initAccessStore(accessStoreConfig({}));
    expect(accessTables().kind).toBe('mock');
    expect(durableAccessTables()).toBeNull();

    const prev = console.warn; console.warn = () => undefined;
    try {
      // Nothing listens on port 9: the hydrate fails within the client's timeouts.
      await initAccessStore(accessStoreConfig({ ACCESS_DYNAMODB_ENDPOINT: 'http://127.0.0.1:9', ACCESS_TABLE: 'nope' }));
    } finally { console.warn = prev; }
    expect(() => listRequests()).toThrow(ACCESS_STORE_UNAVAILABLE);
  });

  it('reads ACCESS_STORE, ACCESS_DYNAMODB_ENDPOINT and ACCESS_TABLE', () => {
    expect(accessStoreConfig({}).store).toBe('mock');
    expect(accessStoreConfig({ ACCESS_DYNAMODB_ENDPOINT: 'http://127.0.0.1:8000' })).toMatchObject({ store: 'dynamo', table: 'orgiq-access' });
    expect(accessStoreConfig({ ACCESS_TABLE: 't' })).toMatchObject({ store: 'dynamo', table: 't' });
    expect(accessStoreConfig({ ACCESS_TABLE: 't', ACCESS_STORE: 'mock' }).store).toBe('mock');
  });
});

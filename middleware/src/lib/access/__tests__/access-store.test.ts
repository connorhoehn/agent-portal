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
import { ACCESS_COMMIT_MAX_ROWS, AccessCommitTooLargeError, ACCESS_TABLE_NAMES, accessRowKey, MemoryAccessRowStore, type AccessRowStore, type AccessWrite } from '../store.js';
import { accessStoreConfig, createAccessDynamoClient, dropAccessTable, DynamoAccessRowStore, ensureAccessTable } from '../store-dynamo.js';
import {
  accessTables, durableAccessTables, fixtureSnapshot, initAccessStore, settleAccessWrites, accessWriteSeq, useAccessRowStore, useMockAccessTables,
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

// ── D-6, D-7: a failed commit never lands later; every write or none; a half-copied seed completes ─────────────

const seedWrites = (): AccessWrite[] => {
  const seed = fixtureSnapshot();
  return ACCESS_TABLE_NAMES.flatMap((t) => seed[t].map((e) => ({ op: 'put' as const, table: t, key: accessRowKey(t, e.row), row: e.row, rev: 0 })));
};

describe.each(backends)('$name: the store\'s limits', ({ open }) => {
  it(`refuses a commit of more than ${ACCESS_COMMIT_MAX_ROWS} rows and writes none of it`, async () => {
    const { store, close } = await open();
    try {
      const base = fixtureSnapshot().requests[0]!.row as { id: string };
      const writes: AccessWrite[] = Array.from({ length: ACCESS_COMMIT_MAX_ROWS + 1 }, (_, i) => {
        const row = { ...base, id: `${base.id}-bulk-${i}` };
        return { op: 'put', table: 'requests', key: accessRowKey('requests', row), row, rev: 0 };
      });
      await expect(store.commit(writes)).rejects.toBeInstanceOf(AccessCommitTooLargeError);
      const rows = await store.loadRows();
      expect(ACCESS_TABLE_NAMES.reduce((n, t) => n + rows[t].length, 0)).toBe(0);
    } finally { await close(); }
  });

  it('a first boot that died part-way reads as unseeded, and the next boot copies only what is missing', async () => {
    const { store, reopen, close } = await open();
    try {
      const writes = seedWrites();
      await store.commit(writes.slice(0, Math.floor(writes.length / 2))); // one chunk landed, then the process died
      expect(await store.load()).toBeNull();
      const t = await useAccessRowStore(reopen());
      const all = await reopen().load();
      expect(all).not.toBeNull();
      expect(ACCESS_TABLE_NAMES.reduce((n, tb) => n + all![tb].length, 0)).toBe(writes.length);
      expect(t.rows('policies').length).toBe(fixtureSnapshot().policies.length);
    } finally { await close(); }
  });
});

describe('a failed commit whose reload also fails (D-6)', () => {
  it('puts back the last committed rows, so the refused change neither shows nor lands with the next write', async () => {
    const store = new MemoryAccessRowStore();
    await useAccessRowStore(store);
    const target = listRequests()[0]!;
    const realLoad = store.load.bind(store);
    store.failNext = new Error('store offline');
    store.load = async () => { throw new Error('still offline'); };
    const seq = accessWriteSeq();
    casRequest(target.id, { from: [target.status] }, { justification: 'refused' }, [], null, at);
    await expect(settleAccessWrites(seq)).rejects.toThrow('store offline');
    expect(findRequest(target.id)?.justification).toBe(target.justification);

    // The store is back; an unrelated write commits, and the refused change is not in it.
    store.load = realLoad;
    const other = listRequests()[1]!;
    const seq2 = accessWriteSeq();
    casRequest(other.id, { from: [other.status] }, { justification: 'later write' }, [], null, at);
    await settleAccessWrites(seq2);
    const stored = (await store.load())!.requests;
    expect(stored.find((e) => e.row.id === target.id)!.row.justification).toBe(target.justification);
    expect(stored.find((e) => e.row.id === other.id)!.row.justification).toBe('later write');
  });
});

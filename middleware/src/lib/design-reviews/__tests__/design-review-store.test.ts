// Design reviews' store (ledger P-23): off the mock plane with no table every
// read and write answers 503 naming DESIGN_REVIEW_TABLE instead of serving the
// fixtures; a write names the revision it read, so a stale writer is refused,
// never overwrites; on the mock plane an empty durable table is seeded once,
// and what one process writes a fresh one reads back. The durable cases run
// when DESIGN_REVIEW_DYNAMODB_ENDPOINT is set (DynamoDB Local or the
// managed-nosql-store).
jest.mock('../../../config.js', () => ({ config: { mock: { aurora: true } } }));

import { randomBytes } from 'node:crypto';
import { DeleteTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { AppError } from '../../async-handler.js';
import { fixtureRegistry } from '../../../mock/core/index.js';
import { designReviewDocs } from '../../../mock/design-reviews.js';
import { answerQuestion, getDesignThread, listDesignReviews, signoffDesign } from '../../../providers/design-reviews.js';
import { initDesignReviewStore } from '../store-init.js';
import {
  DESIGN_REVIEW_MAX_BYTES, DESIGN_REVIEW_STORE_UNAVAILABLE, DesignReviewConflictError, DesignReviewTooLargeError, FixtureDesignReviewStore,
  assertDesignReviewFits, designReviewStore,
  setDesignReviewStore, type DesignReviewStore,
} from '../store.js';
import { DynamoDesignReviewStore, createDesignReviewDynamoClient, designReviewStoreConfig } from '../store-dynamo.js';

jest.setTimeout(30_000);
afterEach(() => { setDesignReviewStore(null); fixtureRegistry.resetAll('default'); });

const memory = designReviewStoreConfig({});

describe('with no design review table', () => {
  it('off the mock plane, every read and write answers 503 and names DESIGN_REVIEW_TABLE', async () => {
    expect(await initDesignReviewStore(memory, false)).toBe('unavailable');
    const err = await listDesignReviews().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ status: 503, message: DESIGN_REVIEW_STORE_UNAVAILABLE });
    await expect(getDesignThread('des-obs-sampling')).rejects.toMatchObject({ status: 503 });
    await expect(signoffDesign('des-obs-sampling', 'approve', 'Ana', 'member', null, 'p-1')).rejects.toMatchObject({ status: 503 });
    expect(DESIGN_REVIEW_STORE_UNAVAILABLE).toMatch(/DESIGN_REVIEW_TABLE/);
  });

  it('on the mock plane, or with DESIGN_REVIEW_STORE=memory, keeps the fixtures', async () => {
    expect(await initDesignReviewStore(memory, true)).toBe('fixtures');
    expect(designReviewStore().kind).toBe('fixtures');
    expect(await initDesignReviewStore(designReviewStoreConfig({ DESIGN_REVIEW_STORE: 'memory' }), false)).toBe('fixtures');
    expect((await listDesignReviews()).length).toBeGreaterThan(0);
  });

  it('selects dynamo from the endpoint or the table name', () => {
    expect(designReviewStoreConfig({ DESIGN_REVIEW_TABLE: 't' })).toMatchObject({ store: 'dynamo', table: 't' });
    expect(designReviewStoreConfig({ DESIGN_REVIEW_DYNAMODB_ENDPOINT: 'http://127.0.0.1:8000' })).toMatchObject({ store: 'dynamo', table: 'orgiq-design-reviews' });
    expect(designReviewStoreConfig({ DESIGN_REVIEW_TABLE: 't', DESIGN_REVIEW_STORE: 'memory' })).toMatchObject({ store: 'memory', explicit: true });
  });
});

/** The revision rule, the same on every store. */
async function staleWriterIsRefused(store: DesignReviewStore): Promise<void> {
  const a = await store.get('des-obs-sampling');
  const b = await store.get('des-obs-sampling');
  await store.put({ ...a!.doc, summary: 'first writer' }, a!.rev);
  await expect(store.put({ ...b!.doc, summary: 'second writer' }, b!.rev)).rejects.toBeInstanceOf(DesignReviewConflictError);
  expect((await store.get('des-obs-sampling'))!.doc.summary).toBe('first writer');
  await expect(store.put({ ...a!.doc, id: 'des-new' }, 0)).resolves.toBeUndefined();
  await expect(store.put({ ...a!.doc, id: 'des-new' }, 0)).rejects.toMatchObject({ status: 409 });
}

describe('the fixture store', () => {
  it('refuses a stale writer instead of overwriting the first', async () => {
    await staleWriterIsRefused(new FixtureDesignReviewStore());
  });
});

describe('a thread too long for one item (D-8)', () => {
  const grown = () => {
    const doc = structuredClone(designReviewDocs.rows()[0]!);
    return { ...doc, summary: 'x'.repeat(DESIGN_REVIEW_MAX_BYTES) };
  };

  it('is refused with a 413 before any write, on the fixture store and the DynamoDB store alike', async () => {
    const store = new FixtureDesignReviewStore();
    const before = await store.get(designReviewDocs.rows()[0]!.id);
    await expect(store.put(grown(), before!.rev)).rejects.toMatchObject({ status: 413 });
    expect((await store.get(before!.doc.id))!.doc).toEqual(before!.doc);
    // The DynamoDB store refuses before it sends anything: a client that would throw on send is never reached.
    const client = new DynamoDBClient({ region: 'us-east-1', endpoint: 'http://127.0.0.1:1', credentials: { accessKeyId: 'x', secretAccessKey: 'x' } });
    const send = jest.spyOn(client, 'send');
    await expect(new DynamoDesignReviewStore(client, 'unused').put(grown(), 1)).rejects.toBeInstanceOf(DesignReviewTooLargeError);
    expect(send).not.toHaveBeenCalled();
    client.destroy();
  });

  it('a review under the limit is stored as before', () => {
    expect(() => assertDesignReviewFits(designReviewDocs.rows()[0]!)).not.toThrow();
  });
});

const endpoint = process.env['DESIGN_REVIEW_DYNAMODB_ENDPOINT']?.trim();
(endpoint ? describe : describe.skip)('on a durable table', () => {
  const table = `drtest-${randomBytes(5).toString('hex')}`;
  const cfg = { ...designReviewStoreConfig({ DESIGN_REVIEW_DYNAMODB_ENDPOINT: endpoint, DESIGN_REVIEW_TABLE: table }) };
  const client = createDesignReviewDynamoClient(cfg);
  afterAll(async () => { await client.send(new DeleteTableCommand({ TableName: table })).catch(() => undefined); client.destroy(); });

  it('seeds an empty table once from the mock, and a restart reads back an answered question and a sign-off', async () => {
    expect(await initDesignReviewStore(cfg, true)).toBe('durable');
    expect(designReviewStore().kind).toBe('dynamo');
    const seeded = await listDesignReviews();
    expect(seeded.map((r) => r.id).sort()).toEqual(designReviewDocs.rows().map((d) => d.id).sort());

    const waiting = seeded.find((r) => r.status === 'awaiting_input')!;
    const thread = await getDesignThread(waiting.id);
    const q = thread!.posts.find((p) => p.kind === 'question' && p.resolvedBy == null)!;
    const answered = await answerQuestion(waiting.id, q.id, 'Keep the existing tenant id in the token.', 'Ana Reyes', null, 'p-ana');
    expect(answered!.status).toBe('proposed');
    const signed = await signoffDesign(waiting.id, 'approve', 'Ana Reyes', 'steward', null, 'p-ana');
    expect(signed && 'thread' in signed && signed.thread!.signoffs.some((s) => s.signerId === 'p-ana')).toBe(true);

    // A restart: a fresh boot on the same table does not re-seed, and reads the writes back.
    fixtureRegistry.resetAll('default');
    setDesignReviewStore(null);
    expect(await initDesignReviewStore(cfg, true)).toBe('durable');
    const back = await getDesignThread(waiting.id);
    expect(back!.status).toBe('proposed');
    expect(back!.posts.find((p) => p.id === q.id)!.resolvedBy).toBeTruthy();
    expect(back!.posts.some((p) => p.kind === 'answer' && p.body.startsWith('Keep the existing tenant id'))).toBe(true);
    expect(back!.signoffs.some((s) => s.signerId === 'p-ana' && s.decision === 'approve')).toBe(true);
    // The fixture was reset, so a thread that still reads "proposed" came from the table, not the mock.
    expect(designReviewDocs.rows().find((d) => d.id === waiting.id)!.status).toBe('awaiting_input');
  });

  it('refuses a stale writer instead of overwriting the first', async () => {
    await staleWriterIsRefused(new DynamoDesignReviewStore(client, table));
  });

  it('off the mock plane, starts empty rather than seeded', async () => {
    const empty = { ...cfg, table: `${table}-off` };
    expect(await initDesignReviewStore(empty, false)).toBe('durable');
    expect(await listDesignReviews()).toEqual([]);
    await client.send(new DeleteTableCommand({ TableName: empty.table })).catch(() => undefined);
  });
});

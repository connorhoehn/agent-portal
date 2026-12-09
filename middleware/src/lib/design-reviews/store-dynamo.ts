// DynamoDesignReviewStore: design reviews on one DynamoDB-wire table (ledger
// P-23). Point DESIGN_REVIEW_DYNAMODB_ENDPOINT at DynamoDB Local or the
// managed-nosql-store for the local durable setup; AWS DynamoDB is the cloud one.
//
//   PK          SK      item
//   DR#<id>     META    data (the review with its posts and sign-offs), rev
//
// A put is conditional on the revision the writer read (a top-level number, so
// no nested condition path), which is the whole concurrency rule.
import {
  ConditionalCheckFailedException, CreateTableCommand, DescribeTableCommand, DynamoDBClient, ResourceNotFoundException,
} from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import type { DesignReviewDoc } from '../../mock/design-reviews.js';
import { assertDesignReviewFits, DesignReviewConflictError, type DesignReviewStore, type StoredDesignReview } from './store.js';

export interface DesignReviewStoreConfig {
  store: 'dynamo' | 'memory';
  /** DESIGN_REVIEW_STORE was set: an explicit `memory` keeps the fixtures even off the mock plane. */
  explicit: boolean;
  endpoint: string | null;
  table: string;
  region: string;
}

/** DESIGN_REVIEW_STORE=dynamo|memory wins; otherwise dynamo when DESIGN_REVIEW_DYNAMODB_ENDPOINT or DESIGN_REVIEW_TABLE is set (the RUNBOOK_* rule). */
export function designReviewStoreConfig(env: NodeJS.ProcessEnv = process.env): DesignReviewStoreConfig {
  const endpoint = env['DESIGN_REVIEW_DYNAMODB_ENDPOINT']?.trim() || null;
  const table = env['DESIGN_REVIEW_TABLE']?.trim() || '';
  const explicit = (env['DESIGN_REVIEW_STORE'] ?? '').trim().toLowerCase();
  const store: DesignReviewStoreConfig['store'] = explicit === 'dynamo' ? 'dynamo' : explicit === 'memory' ? 'memory' : endpoint || table ? 'dynamo' : 'memory';
  return { store, explicit: explicit === 'dynamo' || explicit === 'memory', endpoint, table: table || 'orgiq-design-reviews', region: env['AWS_REGION']?.trim() || 'us-east-1' };
}

export function createDesignReviewDynamoClient(cfg: Pick<DesignReviewStoreConfig, 'endpoint' | 'region'>): DynamoDBClient {
  // A loopback emulator accepts any key; never send the operator's real credentials to it.
  const local = !!cfg.endpoint && process.env['NODE_ENV'] !== 'production';
  return new DynamoDBClient({
    region: cfg.region,
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000, throwOnRequestTimeout: true },
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    ...(local ? { credentials: { accessKeyId: 'local', secretAccessKey: 'local' } } : {}),
  });
}

const docOf = (client: DynamoDBClient) => DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
const key = (id: string) => ({ PK: `DR#${id}`, SK: 'META' });
const itemOf = (doc: DesignReviewDoc, rev: number) => ({ ...key(doc.id), data: doc, rev });
const stored = (i: Record<string, unknown>): StoredDesignReview => ({ doc: i['data'] as DesignReviewDoc, rev: Number(i['rev'] ?? 0) });

export class DynamoDesignReviewStore implements DesignReviewStore {
  readonly kind = 'dynamo' as const;
  private readonly doc: DynamoDBDocumentClient;
  constructor(client: DynamoDBClient, private readonly table: string) { this.doc = docOf(client); }

  async list(): Promise<StoredDesignReview[]> {
    const out: StoredDesignReview[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.doc.send(new ScanCommand({ TableName: this.table, ConsistentRead: true, ExclusiveStartKey: start }));
      for (const i of page.Items ?? []) if (String(i['PK']).startsWith('DR#')) out.push(stored(i));
      start = page.LastEvaluatedKey;
    } while (start);
    return out;
  }

  async get(id: string): Promise<StoredDesignReview | null> {
    const out = await this.doc.send(new GetCommand({ TableName: this.table, Key: key(id), ConsistentRead: true }));
    return out.Item ? stored(out.Item) : null;
  }

  async put(doc: DesignReviewDoc, prevRev: number): Promise<void> {
    assertDesignReviewFits(doc);
    try {
      await this.doc.send(new PutCommand({
        TableName: this.table,
        Item: itemOf(doc, prevRev + 1),
        ...(prevRev === 0
          ? { ConditionExpression: 'attribute_not_exists(PK)' }
          : { ConditionExpression: '#rev = :prev', ExpressionAttributeNames: { '#rev': 'rev' }, ExpressionAttributeValues: { ':prev': prevRev } }),
      }));
    } catch (e) {
      if (e instanceof ConditionalCheckFailedException || (e as { name?: string }).name === 'ConditionalCheckFailedException') throw new DesignReviewConflictError();
      throw e;
    }
  }
}

/** Create the table if absent (local setups and tests; the cloud table is CDK's). */
export async function ensureDesignReviewTable(client: DynamoDBClient, table: string): Promise<void> {
  try { await client.send(new DescribeTableCommand({ TableName: table })); return; } catch (e) { if (!(e instanceof ResourceNotFoundException)) throw e; }
  await client.send(new CreateTableCommand({
    TableName: table,
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'PK', AttributeType: 'S' }, { AttributeName: 'SK', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'PK', KeyType: 'HASH' }, { AttributeName: 'SK', KeyType: 'RANGE' }],
  }));
  for (let i = 0; i < 40; i++) {
    const out = await client.send(new DescribeTableCommand({ TableName: table }));
    if (out.Table?.TableStatus === 'ACTIVE') return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`design review table ${table} did not become ACTIVE within 10s`);
}

/**
 * Make the table hold exactly these reviews at these revisions: the one-time
 * seed of an empty local table, and the contract harness's levelling. Batches
 * of 25, retrying what the service hands back (bounded).
 */
export async function writeDesignReviewItems(client: DynamoDBClient, table: string, rows: readonly StoredDesignReview[], deleteIds: readonly string[] = []): Promise<void> {
  const doc = docOf(client);
  const requests: unknown[] = [
    ...deleteIds.map((id) => ({ DeleteRequest: { Key: key(id) } })),
    ...rows.map((r) => ({ PutRequest: { Item: itemOf(r.doc, r.rev) } })),
  ];
  for (let i = 0; i < requests.length; i += 25) {
    let pending: unknown[] = requests.slice(i, i + 25);
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt >= 8) throw new Error(`design review table ${table}: ${pending.length} writes still unprocessed after 8 attempts`);
      const res = await doc.send(new BatchWriteCommand({ RequestItems: { [table]: pending as never } }));
      pending = (res.UnprocessedItems?.[table] as unknown[] | undefined) ?? [];
      if (pending.length > 0) await new Promise((r) => setTimeout(r, 50 * 2 ** attempt));
    }
  }
}

/** Seed an empty table from these reviews (each at revision 1). Returns how many were written. */
export async function seedDesignReviewTableIfEmpty(client: DynamoDBClient, table: string, docs: readonly DesignReviewDoc[]): Promise<number> {
  const probe = await docOf(client).send(new ScanCommand({ TableName: table, ConsistentRead: true, Limit: 1 }));
  if ((probe.Items ?? []).length > 0) return 0;
  await writeDesignReviewItems(client, table, docs.map((doc) => ({ doc, rev: 1 })));
  return docs.length;
}

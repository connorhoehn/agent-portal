// DynamoAccessRowStore: the Access tenant's rows on one DynamoDB-wire table
// (ledger P-23). Point ACCESS_DYNAMODB_ENDPOINT at DynamoDB Local or the
// managed-nosql-store for the local durable setup; AWS DynamoDB is the cloud one.
//
//   PK              SK          item
//   T#<table>       <row key>   { row, rev }      one item per row (store.ts accessRowKey)
//   META            seeded      { at }            written once, after the first boot's seed copy
//
// A commit is TransactWriteItems with a revision condition on every item, so
// a row another writer changed fails the batch (AccessStoreConflictError).
// DynamoDB caps a transaction at 100 items: a commit is one transaction, so a
// larger one is refused before any write (store.ts ACCESS_COMMIT_MAX_ROWS).
import {
  CreateTableCommand, DeleteTableCommand, DescribeTableCommand, DynamoDBClient, ResourceNotFoundException,
} from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  ACCESS_COMMIT_MAX_ROWS, ACCESS_TABLE_NAMES, AccessCommitTooLargeError, AccessStoreConflictError, emptySnapshot,
  type AccessRowStore, type AccessSnapshot, type AccessWrite,
} from './store.js';

export interface AccessStoreConfig {
  store: 'dynamo' | 'mock';
  endpoint: string | null;
  table: string;
  region: string;
}

/** ACCESS_STORE=dynamo|mock wins; otherwise dynamo when ACCESS_DYNAMODB_ENDPOINT or ACCESS_TABLE is set (the runbook rule). */
export function accessStoreConfig(env: NodeJS.ProcessEnv = process.env): AccessStoreConfig {
  const endpoint = env['ACCESS_DYNAMODB_ENDPOINT']?.trim() || null;
  const table = env['ACCESS_TABLE']?.trim() || '';
  const explicit = (env['ACCESS_STORE'] ?? '').trim().toLowerCase();
  const store: AccessStoreConfig['store'] = explicit === 'dynamo' ? 'dynamo' : explicit === 'mock' ? 'mock' : endpoint || table ? 'dynamo' : 'mock';
  return { store, endpoint, table: table || 'orgiq-access', region: env['AWS_REGION']?.trim() || 'us-east-1' };
}

export function createAccessDynamoClient(cfg: AccessStoreConfig): DynamoDBClient {
  // A loopback emulator accepts any key; never send the operator's real credentials to it.
  const local = !!cfg.endpoint && process.env['NODE_ENV'] !== 'production';
  return new DynamoDBClient({
    region: cfg.region,
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000, throwOnRequestTimeout: true },
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    ...(local ? { credentials: { accessKeyId: 'local', secretAccessKey: 'local' } } : {}),
  });
}

/** Create the table if absent (local setups and tests; the cloud table would be CDK's). */
export async function ensureAccessTable(client: DynamoDBClient, table: string): Promise<void> {
  try { await client.send(new DescribeTableCommand({ TableName: table })); return; } catch (e) { if (!(e instanceof ResourceNotFoundException)) throw e; }
  await client.send(new CreateTableCommand({
    TableName: table,
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'PK', AttributeType: 'S' }, { AttributeName: 'SK', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'PK', KeyType: 'HASH' }, { AttributeName: 'SK', KeyType: 'RANGE' }],
  }));
}
export async function dropAccessTable(client: DynamoDBClient, table: string): Promise<void> {
  try { await client.send(new DeleteTableCommand({ TableName: table })); } catch (e) { if (!(e instanceof ResourceNotFoundException)) throw e; }
}

const SEEDED_KEY = { PK: 'META', SK: 'seeded' };

export class DynamoAccessRowStore implements AccessRowStore {
  readonly kind = 'dynamo' as const;
  private readonly doc: DynamoDBDocumentClient;

  constructor(private readonly client: DynamoDBClient, private readonly table: string) {
    this.doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  }

  async load(): Promise<AccessSnapshot | null> {
    const seeded = await this.doc.send(new GetCommand({ TableName: this.table, Key: SEEDED_KEY, ConsistentRead: true }));
    // Not seeded until the marker is in: rows without it are a first boot that died part-way (D-7), which the
    // next boot completes (tables.ts useAccessRowStore) rather than taking as the whole truth.
    return seeded.Item ? this.loadRows() : null;
  }

  async loadRows(): Promise<AccessSnapshot> {
    const out = emptySnapshot();
    for (const name of ACCESS_TABLE_NAMES) {
      let start: Record<string, unknown> | undefined;
      do {
        const page = await this.doc.send(new QueryCommand({
          TableName: this.table, KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: { ':pk': `T#${name}` },
          ConsistentRead: true, ...(start ? { ExclusiveStartKey: start } : {}),
        }));
        for (const item of page.Items ?? []) {
          (out[name] as Array<{ row: unknown; rev: number }>).push({ row: item['row'], rev: Number(item['rev']) });
        }
        start = page.LastEvaluatedKey;
      } while (start);
    }
    return out;
  }

  async markSeeded(): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { ...SEEDED_KEY, at: new Date().toISOString() } }));
  }

  async commit(writes: readonly AccessWrite[]): Promise<void> {
    if (!writes.length) return;
    // One transaction or nothing: never chunked, so a conflict or outage cannot leave part of a commit stored.
    if (writes.length > ACCESS_COMMIT_MAX_ROWS) throw new AccessCommitTooLargeError(writes.length);
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: writes.map((w) => this.item(w)) }));
    } catch (e) {
      const reasons = (e as { CancellationReasons?: Array<{ Code?: string }> }).CancellationReasons;
      const at = reasons?.findIndex((r) => r.Code === 'ConditionalCheckFailed') ?? -1;
      if (at >= 0) throw new AccessStoreConflictError(writes[at]!.table, writes[at]!.key);
      if ((e as { name?: string }).name === 'TransactionCanceledException' && /ConditionalCheckFailed/.test((e as Error).message)) {
        throw new AccessStoreConflictError(writes[0]!.table, writes[0]!.key);
      }
      throw e;
    }
  }

  private item(w: AccessWrite) {
    const Key = { PK: `T#${w.table}`, SK: w.key };
    const cond = w.rev === 0
      ? { ConditionExpression: 'attribute_not_exists(PK)' }
      : { ConditionExpression: 'rev = :rev', ExpressionAttributeValues: { ':rev': w.rev } };
    if (w.op === 'delete') return { Delete: { TableName: this.table, Key, ...cond } };
    return { Put: { TableName: this.table, Item: { ...Key, row: w.row, rev: w.rev + 1 }, ...cond } };
  }

  async close(): Promise<void> { this.client.destroy(); }
}

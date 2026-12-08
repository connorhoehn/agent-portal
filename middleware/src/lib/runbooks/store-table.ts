// The runbook table as a whole (ledger P-23): runbooks, versions, proposals,
// applications, frozen briefs and run reports share one DynamoDB-wire table
// (store-dynamo.ts, run-reports/store-dynamo.ts). This file reads and writes
// that table wholesale — the seed an empty local table gets from the mock's
// rows, and the contract harness's sync (test-support/runbook-store-contract.ts).
// The stores themselves never use it; their conditional writes stay the rule.
import { DescribeTableCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import type { Runbook, RunbookApplication, RunbookProposal, RunbookVersion, SessionBrief } from './types.js';
import type { RunReport } from '../run-reports/types.js';
import { applicationItem, briefItem, ensureRunbookTable, proposalItem, runbookItem, versionItem } from './store-dynamo.js';
import { reportItem } from '../run-reports/store-dynamo.js';

export interface RunbookTableRows {
  runbooks: Runbook[];
  versions: RunbookVersion[];
  proposals: RunbookProposal[];
  applications: RunbookApplication[];
  briefs: SessionBrief[];
  reports: RunReport[];
}

export type TableItem = Record<string, unknown>;
export const itemKey = (i: TableItem): string => `${String(i['PK'])}\u0000${String(i['SK'])}`;

/** The items the stores would have written for these rows (same builders, same index keys). */
export function tableItems(rows: RunbookTableRows): TableItem[] {
  return [
    ...rows.runbooks.map(runbookItem), ...rows.versions.map(versionItem), ...rows.proposals.map(proposalItem),
    ...rows.applications.map(applicationItem), ...rows.briefs.map(briefItem), ...rows.reports.map(reportItem),
  ];
}

/** Sort the rows back out of a table scan by key prefix. */
export function rowsFromItems(items: readonly TableItem[]): RunbookTableRows {
  const out: RunbookTableRows = { runbooks: [], versions: [], proposals: [], applications: [], briefs: [], reports: [] };
  for (const i of items) {
    const pk = String(i['PK']), sk = String(i['SK']), data = i['data'];
    if (pk.startsWith('RB#')) {
      if (sk === 'META') out.runbooks.push(data as Runbook);
      else if (sk.startsWith('V#')) out.versions.push(data as RunbookVersion);
      else if (sk.startsWith('APP#')) out.applications.push(data as RunbookApplication);
    } else if (pk.startsWith('PROP#')) out.proposals.push(data as RunbookProposal);
    else if (pk.startsWith('BRIEF#')) out.briefs.push(data as SessionBrief);
    else if (pk.startsWith('RPT#')) out.reports.push(data as RunReport);
  }
  return out;
}

const docOf = (client: DynamoDBClient) => DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });

/** Every item in the table (strongly consistent scan). `limit` stops early, for an emptiness check. */
export async function scanTable(client: DynamoDBClient, table: string, limit?: number): Promise<TableItem[]> {
  const doc = docOf(client);
  const items: TableItem[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const out = await doc.send(new ScanCommand({ TableName: table, ConsistentRead: true, ExclusiveStartKey: start, ...(limit ? { Limit: limit } : {}) }));
    items.push(...((out.Items ?? []) as TableItem[]));
    start = out.LastEvaluatedKey;
  } while (start && !(limit && items.length >= limit));
  return items;
}

/** Put and delete items in batches of 25, retrying what the service hands back (bounded). */
export async function writeTableItems(client: DynamoDBClient, table: string, put: readonly TableItem[], del: ReadonlyArray<{ PK: unknown; SK: unknown }> = []): Promise<void> {
  const doc = docOf(client);
  const requests: unknown[] = [
    ...del.map((k) => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })),
    ...put.map((Item) => ({ PutRequest: { Item } })),
  ];
  for (let i = 0; i < requests.length; i += 25) {
    let pending: unknown[] = requests.slice(i, i + 25);
    for (let attempt = 0; pending.length > 0; attempt++) {
      if (attempt >= 8) throw new Error(`runbook table ${table}: ${pending.length} writes still unprocessed after 8 attempts`);
      const res = await doc.send(new BatchWriteCommand({ RequestItems: { [table]: pending as never } }));
      pending = (res.UnprocessedItems?.[table] as unknown[] | undefined) ?? [];
      if (pending.length > 0) await new Promise((r) => setTimeout(r, 50 * 2 ** attempt));
    }
  }
}

/** Wait (bounded) until a just-created table is ACTIVE; emulators answer at once. */
async function waitActive(client: DynamoDBClient, table: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const out = await client.send(new DescribeTableCommand({ TableName: table }));
    if (out.Table?.TableStatus === 'ACTIVE') return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`runbook table ${table} did not become ACTIVE within 10s`);
}

const ensured = new Map<string, Promise<void>>();
/** Create the table once per process (local emulators only; CDK owns the cloud table). Concurrent callers share one attempt. */
export function ensureRunbookTableOnce(client: DynamoDBClient, table: string): Promise<void> {
  let p = ensured.get(table);
  if (!p) {
    p = ensureRunbookTable(client, table).then(() => waitActive(client, table));
    p.catch(() => ensured.delete(table));
    ensured.set(table, p);
  }
  return p;
}

/** Write `rows` into the table if, and only if, it holds nothing yet. Returns how many items were written. */
export async function seedRunbookTableIfEmpty(client: DynamoDBClient, table: string, rows: RunbookTableRows): Promise<number> {
  if ((await scanTable(client, table, 1)).length > 0) return 0;
  const items = tableItems(rows);
  await writeTableItems(client, table, items);
  return items.length;
}

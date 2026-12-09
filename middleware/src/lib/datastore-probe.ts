// Datastore liveness probe for /health and /api/health: Aurora and the
// durable DynamoDB tables the environment selects.
//
// Credentials being valid says nothing about the database being there. With a
// live AWS session and a torn-down cluster, /api/health reported "ok" while
// every Aurora-backed route returned a 500 — so the portal's own status line
// said the system was healthy while most of it was unreachable.
//
// That gap matters more than it looks: 41 of the 66 portal files that fetch
// never read the error from their request, so a failed load renders as zeros
// and empty lists. "0 open findings" and "0 workers" are indistinguishable
// from a working, idle system. One honest signal at the top is what stops
// every one of those surfaces quietly lying at once.
//
// Cached like the credential probe: a health poll every few seconds must not
// turn into a Data API call every few seconds.

import { GetItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { exec } from '../providers/aurora.js';
import { config } from '../config.js';
import { createHealthProbe } from './health-probe.js';
import { accessStoreConfig, createAccessDynamoClient } from './access/store-dynamo.js';
import { accessStoreUnavailable, retryAccessStore } from './access/tables.js';
import { createRunbookDynamoClient, runbookStoreConfig } from './runbooks/store-dynamo.js';
import { createDesignReviewDynamoClient, designReviewStoreConfig } from './design-reviews/store-dynamo.js';

const TTL_MS = 15_000;
/** One probe round (every store, in parallel) gives up after this, well inside
 * the load balancer's 5s check timeout. /health itself never waits on it: it
 * reads the cached verdict, so a slow database cannot make health hang. */
export const DATASTORE_PROBE_TIMEOUT_MS = 3_000;

export interface DatastoreStatus {
  ok: boolean;
  /** Short reason when not ok, safe to show in a UI. */
  error?: string;
}

/** Trim a driver error down to something a status line can carry. */
function summarize(err: unknown): string {
  const raw = (err as { name?: string; message?: string }).message
    ?? (err as { name?: string }).name
    ?? 'unknown error';
  const first = String(raw).split('\n')[0] ?? '';
  if (/DatabaseResumingException|resuming/i.test(first)) return 'Aurora is resuming from idle';
  // Seen verbatim during a teardown: the cluster row survives briefly after
  // its instance is deleted, and the Data API reports the missing instance.
  if (/Cannot find DBInstance/i.test(first)) return 'Aurora has no running instance';
  if (/not found|DatabaseNotFound|DBClusterNotFound/i.test(first)) return 'Aurora cluster not found';
  // Emitted while a cluster is being torn down, and also when Aurora is
  // deployed without enableDataApi — the raw text names an ARN and helps nobody.
  if (/HttpEndpoint is not enabled/i.test(first)) return 'Aurora Data API is not enabled';
  if (/AccessDenied|not authorized/i.test(first)) return 'not authorized for the Data API';
  if (/ExpiredToken|credential/i.test(first)) return 'AWS credentials expired';
  return first.slice(0, 140);
}

/** A DynamoDB failure, short: the table is missing, refused, or unreachable. */
function summarizeDynamo(err: unknown): string {
  const name = (err as { name?: string }).name ?? '';
  const first = String((err as { message?: string }).message ?? name).split('\n')[0] ?? '';
  if (name === 'ResourceNotFoundException') return 'table not found';
  if (/AccessDenied|not authorized/i.test(name + first)) return 'not authorized';
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|socket|connect/i.test(name + first)) return 'unreachable';
  if (/TimeoutError|timed out|RequestTimeout/i.test(name + first)) return 'did not answer in time';
  return first.slice(0, 100) || 'unknown error';
}

/** One store the process is configured to keep its data in. */
export interface DatastoreTarget {
  name: string;
  check: () => Promise<void>;
  summarize: (err: unknown) => string;
}

/**
 * The durable stores the environment selects, each probed by /health: Aurora
 * unless its mock is on, and the Access, runbook and design-review DynamoDB
 * tables when their *_TABLE / *_DYNAMODB_ENDPOINT / *_STORE settings choose
 * them. On the mock with none of those set the list is empty: healthy.
 */
export function configuredDatastores(env: NodeJS.ProcessEnv = process.env, mockAurora: boolean = config.mock.aurora): DatastoreTarget[] {
  const targets: DatastoreTarget[] = [];
  if (!mockAurora) targets.push({ name: 'Aurora', check: async () => { await exec('SELECT 1'); }, summarize });
  // A data-plane read (GetItem of a key no store writes), not DescribeTable: the table existing says nothing about
  // whether this task may read it. All three tables key on PK/SK.
  const table = (name: string, client: () => DynamoDBClient, tableName: string, before?: () => Promise<void>): DatastoreTarget => {
    let c: DynamoDBClient | undefined;
    return { name: `${name} table ${tableName}`, summarize: summarizeDynamo,
      check: async () => {
        c ??= client();
        await c.send(new GetItemCommand({ TableName: tableName, Key: { PK: { S: 'HEALTH' }, SK: { S: 'probe' } } }));
        await before?.();
      } };
  };
  const access = accessStoreConfig(env);
  // Access is healthy only when the tables Access serves from are loaded: a store unreadable at boot is retried here
  // (the probe's bound keeps /health from waiting on it), and health stays red until that retry succeeds.
  if (access.store === 'dynamo') targets.push(table('access', () => createAccessDynamoClient(access), access.table, async () => {
    if (!accessStoreUnavailable()) return;
    await retryAccessStore(access);
    const still = accessStoreUnavailable();
    if (still) throw new Error(`Access store not loaded: ${still}`);
  }));
  const runbooks = runbookStoreConfig(env);
  if (runbooks.store === 'dynamo') targets.push(table('runbook', () => createRunbookDynamoClient(runbooks), runbooks.table));
  const reviews = designReviewStoreConfig(env);
  if (reviews.store === 'dynamo') targets.push(table('design review', () => createDesignReviewDynamoClient(reviews), reviews.table));
  return targets;
}

/** Probe every target at once; the error names each one that failed. */
export async function probeDatastores(targets: DatastoreTarget[]): Promise<DatastoreStatus> {
  const results = await Promise.all(targets.map(t => t.check().then(() => null, (e: unknown) => `${t.name}: ${t.summarize(e)}`)));
  const failed = results.filter((r): r is string => r !== null);
  return failed.length ? { ok: false, error: failed.join('; ') } : { ok: true };
}

const targets = configuredDatastores();
const probe = createHealthProbe(TTL_MS, () => probeDatastores(targets), summarize, DATASTORE_PROBE_TIMEOUT_MS);

export async function checkDatastore(): Promise<DatastoreStatus> {
  return targets.length === 0 ? { ok: true } : probe.check();
}

export function readDatastoreStatus() {
  return targets.length === 0 ? { ok: true } : probe.snapshot();
}

/** The verdict as of this request: a stale cache is refreshed first, bounded by DATASTORE_PROBE_TIMEOUT_MS (D-11). */
export async function currentDatastoreStatus() {
  return targets.length === 0 ? { ok: true } : probe.current();
}

/** Test hook — drop the cached verdict. */
export function _resetDatastoreProbe(): void {
  probe.reset();
}

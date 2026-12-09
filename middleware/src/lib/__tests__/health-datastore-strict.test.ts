// P-22: a deploy "completed" with a middleware that could not log in to its
// database, because /health answered 200 "degraded". /health (the load
// balancer's and the deploy's check) now fails when the configured datastore
// cannot be reached, in every profile, and names what failed; a mocked
// datastore stays healthy; a slow probe is bounded so health never hangs.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: {}, mock: { aurora: true } } }));
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn() }));
// D-11: the Access target reads the store Access actually serves from.
const accessState: { unavailable: string | null; retry: jest.Mock } = { unavailable: null, retry: jest.fn(async () => undefined) };
jest.mock('../access/tables.js', () => ({
  accessStoreUnavailable: () => accessState.unavailable,
  retryAccessStore: (...a: unknown[]) => accessState.retry(...a),
}));
import { DynamoDBClient, GetItemCommand } from '@aws-sdk/client-dynamodb';
import type { Request, Response } from 'express';
import { createHealthHandler } from '../health-handler.js';
import { createHealthProbe } from '../health-probe.js';
import { configuredDatastores, probeDatastores } from '../datastore-probe.js';
import type { HealthProbeSnapshot } from '../health-probe.js';

const now = () => Date.now();
function call(datastore: HealthProbeSnapshot, strict: boolean, remoteCaller = false) {
  const handler = createHealthHandler({
    readRealtime: () => ({ ready: true }), readAws: () => ({ ok: true, checkedAt: now() }),
    readDatastore: () => datastore, mocks: { aurora: false }, region: 'us-east-1', profile: 'local-ephemeral', strict,
  });
  const out: { code?: number; body?: Record<string, unknown> } = {};
  const res = {
    set: () => res, status: (c: number) => { out.code = c; return res; },
    json: (b: Record<string, unknown>) => { out.body = b; return res; },
  } as unknown as Response;
  handler({ socket: { remoteAddress: remoteCaller ? '10.1.2.3' : '127.0.0.1' }, headers: {} } as unknown as Request, res);
  return out;
}

describe('/health fails when the datastore probe fails', () => {
  const down = { ok: false, error: 'Aurora: Aurora cluster not found', checkedAt: now() };

  it('the load-balancer check answers 503 and names the failed probe', () => {
    const out = call(down, true);
    expect(out.code).toBe(503);
    expect(out.body).toMatchObject({ status: 'degraded', failed: ['datastore'], datastore: { error: 'Aurora: Aurora cluster not found' } });
  });

  it('a remote caller (the load balancer) gets the failed probe name but not its error', () => {
    expect(call(down, true, true)).toEqual({ code: 503, body: { status: 'degraded', service: 'orgiq-middleware', failed: ['datastore'] } });
  });

  it('a probe that has not answered yet is not healthy either', () => {
    expect(call({ ok: false, error: 'CheckPending', refreshing: true }, true).code).toBe(503);
  });

  it('a reachable datastore is 200 ok', () => {
    expect(call({ ok: true, checkedAt: now() }, true)).toMatchObject({ code: 200, body: { status: 'ok' } });
  });

  it("the portal's status read keeps the local profile's 200 degraded so its status line has a body", () => {
    expect(call(down, false)).toMatchObject({ code: 200, body: { status: 'degraded' } });
  });
});

describe('the configured datastore', () => {
  it('on the mock with no durable table configured there is nothing to probe: healthy', async () => {
    expect(configuredDatastores({}, true)).toEqual([]);
    expect(await probeDatastores([])).toEqual({ ok: true });
  });

  it('Aurora off the mock, and each DynamoDB table the environment selects', () => {
    const names = configuredDatastores({ ACCESS_STORE: 'dynamo', RUNBOOK_TABLE: 'rb', DESIGN_REVIEW_DYNAMODB_ENDPOINT: 'http://127.0.0.1:1' }, false)
      .map(t => t.name);
    expect(names).toEqual(['Aurora', 'access table orgiq-access', 'runbook table rb', 'design review table orgiq-design-reviews']);
    expect(configuredDatastores({ RUNBOOK_STORE: 'memory' }, true)).toEqual([]);
  });

  it('an unreachable DynamoDB table fails the probe and is named', async () => {
    const targets = configuredDatastores({ RUNBOOK_DYNAMODB_ENDPOINT: 'http://127.0.0.1:1' }, true);
    const status = await probeDatastores(targets);
    expect(status.ok).toBe(false);
    expect(status.error).toMatch(/^runbook table orgiq-runbooks: /);
  });

  it('every failing store is listed, and a passing one is not', async () => {
    const status = await probeDatastores([
      { name: 'Aurora', check: async () => { throw new Error('boom'); }, summarize: () => 'unreachable' },
      { name: 'runbook table rb', check: async () => undefined, summarize: () => 'x' },
      { name: 'access table a', check: async () => { throw new Error('gone'); }, summarize: () => 'table not found' },
    ]);
    expect(status).toEqual({ ok: false, error: 'Aurora: unreachable; access table a: table not found' });
  });
});

describe('a slow probe is bounded', () => {
  it('a probe that never answers fails with a timeout instead of staying pending', async () => {
    const probe = createHealthProbe(10_000, () => new Promise(() => undefined), () => 'never used', 50);
    expect(probe.snapshot()).toMatchObject({ ok: false, error: 'CheckPending' });
    expect(await probe.check()).toEqual({ ok: false, error: 'timed out after 50ms' });
    expect(probe.snapshot()).toMatchObject({ ok: false, error: 'timed out after 50ms', refreshing: false });
  });
});

describe('the Access target reflects the store Access uses (D-11)', () => {
  let send: jest.SpyInstance;
  beforeEach(() => {
    accessState.unavailable = null;
    accessState.retry = jest.fn(async () => undefined);
    send = jest.spyOn(DynamoDBClient.prototype, 'send').mockImplementation(async () => ({}) as never);
  });
  afterEach(() => send.mockRestore());
  const accessTarget = () => configuredDatastores({ ACCESS_STORE: 'dynamo', ACCESS_TABLE: 'acc' }, true)[0]!;

  it('reads the table on the data plane (GetItem), not DescribeTable', async () => {
    await accessTarget().check();
    expect(send).toHaveBeenCalledTimes(1);
    const cmd = send.mock.calls[0]![0] as GetItemCommand;
    expect(cmd).toBeInstanceOf(GetItemCommand);
    expect(cmd.input).toEqual({ TableName: 'acc', Key: { PK: { S: 'HEALTH' }, SK: { S: 'probe' } } });
    expect(accessState.retry).not.toHaveBeenCalled();
  });

  it('a table that answers while Access failed at boot retries the load, and stays red until it succeeds', async () => {
    accessState.unavailable = 'boot read failed';
    await expect(probeDatastores([accessTarget()])).resolves.toEqual({ ok: false, error: 'access table acc: Access store not loaded: boot read failed' });
    expect(accessState.retry).toHaveBeenCalledTimes(1);
    accessState.retry = jest.fn(async () => { accessState.unavailable = null; });
    await expect(probeDatastores([accessTarget()])).resolves.toEqual({ ok: true });
  });
});

describe('each answer is current, not one poll behind (D-11)', () => {
  it('current() refreshes a stale verdict before answering; a fresh one is answered from the cache', async () => {
    let up = true;
    const run = jest.fn(async () => (up ? { ok: true } : { ok: false, error: 'down' }));
    const probe = createHealthProbe(0, run, () => 'x', 50);
    expect(await probe.current()).toMatchObject({ ok: true });
    up = false;
    // snapshot() would still say ok (the previous poll); current() says what is true now.
    expect(await probe.current()).toMatchObject({ ok: false, error: 'down' });
    const cached = createHealthProbe(60_000, run, () => 'x', 50);
    await cached.current(); await cached.current();
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('current() is bounded by the probe timeout, so /health cannot hang', async () => {
    const probe = createHealthProbe(10_000, () => new Promise(() => undefined), () => 'never used', 30);
    expect(await probe.current()).toMatchObject({ ok: false, error: 'timed out after 30ms' });
  });

  it('the handler awaits an async reader before answering', async () => {
    const handler = createHealthHandler({
      readRealtime: () => ({ ready: true }), readAws: () => ({ ok: true, checkedAt: Date.now() }),
      readDatastore: async () => ({ ok: false, error: 'access table acc: unreachable', checkedAt: Date.now() }),
      mocks: { aurora: false }, region: 'us-east-1', profile: 'local-ephemeral', strict: true,
    });
    const out: { code?: number } = {};
    const res = { set: () => res, status: (c: number) => { out.code = c; return res; }, json: () => res } as unknown as Response;
    await handler({ socket: { remoteAddress: '127.0.0.1' }, headers: {} } as unknown as Request, res);
    expect(out.code).toBe(503);
  });
});

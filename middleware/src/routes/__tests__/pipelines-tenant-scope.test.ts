// Ledger PL-1: Pipelines shows and decides only the tenants a viewer holds a
// grant in. A Pipelines role alone puts no other tenant in view; the
// cross-tenant admin sees every tenant; a record out of view answers as an
// unknown id does; counts are taken over what the viewer may see.

const liveGrants = new Map<string, Record<string, string[]>>();
jest.mock('../../lib/live-principal.js', () => ({
  ...jest.requireActual('../../lib/live-principal.js'),
  // The identity store's grants win over the cookie's, as currentLiveSession does.
  currentLiveSession: async (session: { sub: string; grants: Record<string, string[]> }) =>
    (liveGrants.has(session.sub) ? { ...session, grants: liveGrants.get(session.sub) } : session),
}));
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { policyStoreId: undefined, cognito: null }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] },
    { id: 'author', tenant: 'pipelines', label: 'Author', summary: '', capabilities: ['ViewPipelines', 'AuthorDefinition', 'RunPipeline'] },
    { id: 'operator', tenant: 'pipelines', label: 'Operator', summary: '', capabilities: ['ViewPipelines', 'RunPipeline', 'ApproveStep', 'CancelRun'] },
  ],
}));
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));
jest.mock('../../lib/pipeline-queues.js', () => ({ readPipelineQueues: jest.fn(async () => ({ backend: 'memory', observedAt: '2026-10-10T12:00:00Z', queues: [] })) }));

import express from 'express';
import request from '../../test-support/http.js';
import { pipelinesRouter } from '../pipelines.js';
import { requireTenant } from '../../lib/authz.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Session } from '../../lib/session.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { claimJob, completeJob, enqueueJob } from '../../providers/agent-jobs.js';

/** A Work job put up for review: a Work gate waiting in Pipelines' approvals. */
async function workGate(): Promise<string> {
  const job = (await enqueueJob({ kind: 'fix', title: 'Bound the gateway queue', createdBy: 'u-kofi' }))!;
  const claim = await claimJob(job.id, 'test-box', 'test-session');
  await completeJob(job.id, { claimToken: claim!.claimToken, status: 'awaiting_review' });
  return `job:${job.id}`;
}

function appAs(session: Partial<Session>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { sub: 'u-test', iat: 0, grants: {}, ...session } as Session; next(); });
  app.use('/api/pipelines', requireTenant('pipelines'), pipelinesRouter);
  app.use(errorHandler);
  return app;
}

/** Holds only a Pipelines role. */
const pipelinesOnly = () => appAs({ sub: 'u-rhea', tenant: 'pipelines', role: 'operator', grants: { pipelines: ['operator'] } } as Partial<Session>);
/** A Pipelines operator who also holds a Work role. */
const withWork = () => appAs({ sub: 'u-kofi', tenant: 'pipelines', role: 'operator', grants: { pipelines: ['operator'], orgiq: ['member'] } } as Partial<Session>);
/** The cross-tenant admin, crossing into Pipelines. */
const admin = () => appAs({ sub: 'u-admin', tenant: 'orgiq', role: 'admin', grants: { orgiq: ['admin'] } } as Partial<Session>);

interface RunRow { id: string; context: { tenant: string } }
const all = async (path: string) => (await request(admin()).get(path)).body;

afterEach(() => { fixtureRegistry.resetAll('default'); liveGrants.clear(); });

describe('PL-1 reads: Pipelines lists only the tenants the viewer holds a grant in', () => {
  it('a Pipelines-only person lists no Work or Assessment run, and the line names no tenant', async () => {
    const res = await request(pipelinesOnly()).get('/api/pipelines/runs?limit=200');
    expect(res.status).toBe(200);
    expect(res.body.runs).toEqual([]);
    expect(res.body.total).toBe(0);
    expect(res.body.unlinked).toEqual({ invocation_traces: 0 });
    expect(res.body.inView).toEqual({ all: false, tenants: [], names: [] });
  });

  it('a Pipelines-only person gets not-found on a Work run by id, as for an unknown id', async () => {
    const work = (await all('/api/pipelines/runs?contextTenant=orgiq&limit=1')).runs[0] as RunRow;
    expect(work).toBeDefined();
    for (const path of [`/runs/${encodeURIComponent(work.id)}`, `/runs/${encodeURIComponent(work.id)}/steps`]) {
      const out = await request(pipelinesOnly()).get('/api/pipelines' + path);
      const unknown = await request(pipelinesOnly()).get('/api/pipelines/runs/job:nope-nope');
      expect(out.status).toBe(404);
      expect(out.body.error).toBe(`No run ${work.id}`);
      expect(unknown.status).toBe(404);
    }
  });

  it('with a Work grant the viewer sees Work runs and no Assessment run; totals match the visible rows', async () => {
    const res = await request(withWork()).get('/api/pipelines/runs?limit=200');
    const everyWork = await all('/api/pipelines/runs?contextTenant=orgiq&limit=200');
    const tenants = new Set((res.body.runs as RunRow[]).map((r) => r.context.tenant));
    expect([...tenants]).toEqual(['orgiq']);
    expect(res.body.total).toBe(everyWork.total);
    expect(res.body.inView).toEqual({ all: false, tenants: ['orgiq'], names: ['Work'] });
    const assessment = (await all('/api/pipelines/runs?contextTenant=assessment&limit=1')).runs[0] as RunRow;
    expect((await request(withWork()).get(`/api/pipelines/runs/${encodeURIComponent(assessment.id)}`)).status).toBe(404);
  });

  it('the cross-tenant admin sees every tenant', async () => {
    const res = await request(admin()).get('/api/pipelines/runs?limit=200');
    const tenants = new Set((res.body.runs as RunRow[]).map((r) => r.context.tenant));
    expect([...tenants].sort()).toEqual(['assessment', 'orgiq']);
    expect(res.body.inView.all).toBe(true);
    const work = await all('/api/pipelines/runs?contextTenant=orgiq&limit=1');
    const assess = await all('/api/pipelines/runs?contextTenant=assessment&limit=1');
    expect(res.body.total).toBe(work.total + assess.total);
  });

  it('definitions, runbooks, approvals, artifacts and decks are narrowed the same way', async () => {
    const only = pipelinesOnly();
    for (const [path, key] of [['/definitions', 'definitions'], ['/runbooks', 'runbooks'], ['/approvals', 'approvals'], ['/artifacts', 'artifacts']] as const) {
      const res = await request(only).get('/api/pipelines' + path);
      expect(res.status).toBe(200);
      expect({ path, rows: res.body[key] }).toEqual({ path, rows: [] });
      expect(res.body.total).toBe(0);
    }
    expect((await request(only).get('/api/pipelines/decks')).body).toEqual([]);
    const defs = (await request(withWork()).get('/api/pipelines/definitions')).body.definitions as Array<{ contextTenant: string }>;
    expect(defs.length).toBeGreaterThan(0);
    expect(new Set(defs.map((d) => d.contextTenant))).toEqual(new Set(['orgiq']));
    const command = (await all('/api/pipelines/definitions?kind=assessment-command')).definitions[0] as { id: string };
    expect((await request(withWork()).get(`/api/pipelines/definitions/${encodeURIComponent(command.id)}`)).status).toBe(404);
  });

  it('the grants are read live: a Work grant revoked since sign-in narrows the next read', async () => {
    liveGrants.set('u-kofi', { pipelines: ['operator'] });
    const res = await request(withWork()).get('/api/pipelines/runs?limit=200');
    expect(res.body.runs).toEqual([]);
  });
});

describe('PL-1 decisions: a gate is decided only with a grant in its tenant', () => {
  it('a Pipelines-only operator cannot approve, reject or cancel a Work gate; it answers as unknown', async () => {
    const gate = { id: await workGate() };
    expect(((await all('/api/pipelines/approvals')).approvals as Array<{ id: string; contextTenant: string }>).find((a) => a.id === gate.id)?.contextTenant).toBe('orgiq');
    for (const decision of ['approve', 'reject']) {
      const res = await request(pipelinesOnly()).post(`/api/pipelines/approvals/${encodeURIComponent(gate!.id)}/decide`).send({ decision });
      expect(res.status).toBe(404);
    }
    const run = (await all('/api/pipelines/runs?contextTenant=orgiq&status=pending&limit=1')).runs[0] as RunRow | undefined;
    if (run) expect((await request(pipelinesOnly()).post(`/api/pipelines/runs/${encodeURIComponent(run.id)}/cancel`)).status).toBe(404);
    // Still waiting: nothing was decided.
    expect(((await all('/api/pipelines/approvals')).approvals as Array<{ id: string }>).some((a) => a.id === gate!.id)).toBe(true);
  });

  it('with a Work grant the same operator decides it', async () => {
    const gate = { id: await workGate() };
    const res = await request(withWork()).post(`/api/pipelines/approvals/${encodeURIComponent(gate!.id)}/decide`).send({ decision: 'approve' });
    expect(res.status).toBe(200);
  });
});

describe('PL-1 search: a Pipelines hit is shown only for a tenant the reader holds a grant in', () => {
  it('every built doc but a queue names its tenant, and the reader scope filters on it', async () => {
    const { buildPipelinesDocs, pipelinesDocVisible } = await import('../../lib/search-index/pipelines.js');
    const { docs } = await buildPipelinesDocs('pipelines');
    const ctx = (tenants: string[], all = false) => ({ principal: { sub: 'u', role: 'operator', tenant: 'pipelines' }, userId: 'u', personId: null, allowedAcls: [], pipelinesScope: { all, tenants: tenants as Array<'orgiq' | 'assessment'> } });
    const runs = docs.filter((d) => d.type === 'run');
    expect(runs.length).toBeGreaterThan(0);
    expect(docs.filter((d) => d.type !== 'queue').every((d) => (d.facets['inTenant'] ?? []).length <= 1)).toBe(true);
    expect(docs.filter((d) => d.type !== 'queue' && pipelinesDocVisible(d, ctx([])))).toEqual([]);
    const work = docs.filter((d) => pipelinesDocVisible(d, ctx(['orgiq'])) && d.type === 'run');
    expect(work.length).toBeGreaterThan(0);
    expect(work.every((d) => d.facets['inTenant']?.[0] === 'orgiq')).toBe(true);
    expect(docs.filter((d) => pipelinesDocVisible(d, ctx([], true)))).toHaveLength(docs.length);
    // A reader whose scope could not be read sees no tenant's records.
    const { pipelinesScope: _drop, ...noScope } = ctx(['orgiq']);
    expect(runs.some((d) => pipelinesDocVisible(d, noScope))).toBe(false);
  });
});

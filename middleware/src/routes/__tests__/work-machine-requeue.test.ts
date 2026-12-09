// A job addressed to a person's paired machine goes back on that machine only
// when the machine's owner retries it (ledger P-19, audit AU-21). Anyone else's
// retry goes to a machine of their own that takes work, or is refused.
process.env['INSECURE_DEV_MODE'] = 'true';
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', aurora: {}, cognito: { portalOrigin: '' }, auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, mock: { aurora: true } },
}));
jest.mock('aws-jwt-verify', () => ({ CognitoJwtVerifier: { create: () => ({ verify: async () => ({}) }) } }));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'admin', tenant: null, label: '', summary: '', capabilities: ['*'] },
    { id: 'sme', tenant: 'orgiq', label: '', summary: '', capabilities: ['ManageDevbox', 'ConnectLocalCompute'] },
    { id: 'org-leader', tenant: 'orgiq', label: '', summary: '', capabilities: ['DispatchAgentRun', 'ConnectLocalCompute'] },
  ],
}));
jest.mock('../../providers/agent-jobs.js', () => ({
  ...jest.requireActual('../../providers/agent-jobs.js'),
  requeueJob: jest.fn(),
  getJob: jest.fn(),
}));
jest.mock('../../providers/local-compute.js', () => ({
  ...jest.requireActual('../../providers/local-compute.js'),
  getNode: jest.fn(),
  listNodesByOwner: jest.fn(),
}));
import express from 'express';
import request from '../../test-support/http.js';
import { workRouter } from '../work.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requeueJob, getJob } from '../../providers/agent-jobs.js';
import { getNode, listNodesByOwner, type ComputeNode } from '../../providers/local-compute.js';
import type { Session } from '../../lib/session.js';

let app: express.Express;
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requeueJob).mockResolvedValue({ id: 'job-new' } as Awaited<ReturnType<typeof requeueJob>>);
  app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers['x-role'] ?? 'sme');
    const sub = String(req.headers['x-sub']);
    req.session = { sub, tenant: 'orgiq', role, epoch: 0, iat: 1, grants: { orgiq: [role] } } as Session;
    next();
  });
  app.use('/api/work', workRouter); app.use(errorHandler);
  jest.mocked(getJob).mockResolvedValue({
    id: 'job-a', kind: 'local:task', status: 'cancelled', createdBy: 'user-a',
    payload: { prompt: 'tidy my notes', nodeId: 'node-a' },
  } as unknown as Awaited<ReturnType<typeof getJob>>);
  jest.mocked(getNode).mockImplementation(async (id: string) => (id === 'node-a' ? machine('node-a', 'user-a') : null));
  jest.mocked(listNodesByOwner).mockResolvedValue([]);
});

function machine(id: string, ownerId: string, extra: Partial<ComputeNode> = {}): ComputeNode {
  return {
    id, ownerId, label: id, platform: null, acceptJobs: true, localModels: [], jobKinds: ['local:task'],
    maxConcurrency: 1, createdAt: '2026-11-01T00:00:00Z', lastSeenAt: null, lastClaimAt: null, revokedAt: null, ...extra,
  };
}

const requeue = (sub: string, role = 'sme') => request(app).post('/api/work/jobs/job-a/requeue').set('x-sub', sub).set('x-role', role);

it('the machine\'s owner puts their cancelled job back on their machine', async () => {
  expect((await requeue('user-a')).status).toBe(201);
  expect(requeueJob).toHaveBeenCalledWith('job-a', 'user-a');
});

// S-13 (ledger AU-1): a retry copies the job's payload, its prompt included, to the person retrying, so a job on a
// paired machine is retried only by those who read its text: its requester, the machine's owner, the everyone's-runs roles.
it('a peer who may not read the job is refused with a plain sentence, machine or not, and nothing is copied', async () => {
  for (const nodes of [[], [machine('node-b', 'user-b', { lastClaimAt: '2026-11-29T00:00:00Z' })]]) {
    jest.mocked(listNodesByOwner).mockResolvedValue(nodes);
    const res = await requeue('user-b');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('JOB_TEXT_NOT_YOURS');
    expect(res.body.error).toMatch(/A retry carries the job's prompt/);
    expect(JSON.stringify(res.body)).not.toMatch(/tidy my notes/);
  }
  expect(requeueJob).not.toHaveBeenCalled();
});

it("the job list does not offer that peer Retry, and offers it to the job's readers", async () => {
  const { jobVerbs } = await import('../../lib/job-authority.js');
  const job = await getJob('job-a');
  const ownerOf = async (id: string) => (id === 'node-a' ? 'user-a' : null);
  const as = (sub: string, role = 'sme') => ({ sub, tenant: 'orgiq', role, epoch: 0, iat: 1, grants: { orgiq: [role] } } as Session);
  expect((await jobVerbs(as('user-b'), job!, ownerOf)).mayRequeue).toBe(false);
  expect((await jobVerbs(as('user-a'), job!, ownerOf)).mayRequeue).toBe(true);
  expect((await jobVerbs(as('leader', 'org-leader'), job!, ownerOf)).mayRequeue).toBe(true);
});

it('a reader who is not the owner and has no machine of their own is refused with a plain sentence', async () => {
  const res = await requeue('leader', 'org-leader');
  expect(res.status).toBe(409);
  expect(res.body.error).toMatch(/only its owner can put it back there/);
  expect(requeueJob).not.toHaveBeenCalled();
});

it('an org leader cannot put it back on the owner\'s machine either', async () => {
  expect((await requeue('leader', 'org-leader')).status).toBe(409);
  expect(requeueJob).not.toHaveBeenCalled();
});

it('a reader who is not the owner, with a machine of their own that takes work, gets the retry on that machine', async () => {
  jest.mocked(listNodesByOwner).mockResolvedValue([
    machine('node-l-off', 'leader', { acceptJobs: false, lastClaimAt: '2026-11-30T00:00:00Z' }),
    machine('node-l-old', 'leader', { lastClaimAt: '2026-11-01T00:00:00Z' }),
    machine('node-l', 'leader', { lastClaimAt: '2026-11-29T00:00:00Z' }),
  ]);
  expect((await requeue('leader', 'org-leader')).status).toBe(201);
  expect(requeueJob).toHaveBeenCalledWith('job-a', 'leader', { nodeId: 'node-l' });
});

it('the owner of a machine that was removed does not get it back on the removed machine', async () => {
  jest.mocked(getNode).mockResolvedValue(machine('node-a', 'user-a', { revokedAt: '2026-11-30T00:00:00Z' }));
  expect((await requeue('user-a')).status).toBe(409);
  expect(requeueJob).not.toHaveBeenCalled();
});

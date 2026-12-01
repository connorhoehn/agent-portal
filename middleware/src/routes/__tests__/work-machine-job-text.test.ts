// A machine job's prompt and output are read by the machine's owner, the person
// who asked for it, and the roles that read every user's runs in the tenant
// (ledger P-19, audit AU-22). Other Work members see that it ran: title,
// state, who and when. The same people may cancel it.
process.env['INSECURE_DEV_MODE'] = 'true';
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', aurora: {}, cognito: { portalOrigin: '' }, auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, mock: { aurora: true } },
}));
jest.mock('aws-jwt-verify', () => ({ CognitoJwtVerifier: { create: () => ({ verify: async () => ({}) }) } }));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'admin', tenant: null, label: '', summary: '', capabilities: ['*'] },
    { id: 'sme', tenant: 'orgiq', label: '', summary: '', capabilities: ['ManageDevbox', 'ConnectLocalCompute'] },
    { id: 'member', tenant: 'orgiq', label: '', summary: '', capabilities: ['ViewWorkItems'] },
    { id: 'org-leader', tenant: 'orgiq', label: '', summary: '', capabilities: ['DispatchAgentRun', 'ManageDevbox'] },
  ],
}));
jest.mock('../../providers/agent-jobs.js', () => ({
  ...jest.requireActual('../../providers/agent-jobs.js'),
  listJobs: jest.fn(),
  getJob: jest.fn(),
  cancelJob: jest.fn(),
}));
jest.mock('../../providers/local-compute.js', () => ({
  ...jest.requireActual('../../providers/local-compute.js'),
  getNode: jest.fn(),
}));
import express from 'express';
import request from '../../test-support/http.js';
import { workRouter } from '../work.js';
import { errorHandler } from '../../lib/async-handler.js';
import { listJobs, getJob, cancelJob, type AgentJob } from '../../providers/agent-jobs.js';
import { getNode, type ComputeNode } from '../../providers/local-compute.js';
import type { Session } from '../../lib/session.js';

const machineJob = {
  id: 'job-a', kind: 'local:task', title: 'Tidy notes', status: 'done', createdBy: 'user-a',
  createdAt: '2026-11-30T10:00:00Z', finishedAt: '2026-11-30T10:05:00Z',
  payload: { prompt: 'PRIVATE PROMPT', nodeId: 'node-a', repo: 'https://github.com/a/notes', initiativeId: 'p-1' },
  result: { output: 'PRIVATE OUTPUT' }, error: null,
} as unknown as AgentJob;
const cloudJob = {
  id: 'job-c', kind: 'devbox:task', title: 'Cloud', status: 'done', createdBy: 'user-c',
  payload: { prompt: 'cloud prompt' }, result: { output: 'cloud output' }, error: null,
} as unknown as AgentJob;

let app: express.Express;
beforeEach(() => {
  jest.clearAllMocks();
  app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    const role = String(req.headers['x-role'] ?? 'sme');
    const sub = String(req.headers['x-sub']);
    req.session = { sub, tenant: 'orgiq', role, epoch: 0, iat: 1, grants: { orgiq: [role] } } as Session;
    next();
  });
  app.use('/api/work', workRouter); app.use(errorHandler);
  jest.mocked(listJobs).mockResolvedValue([machineJob, cloudJob]);
  jest.mocked(getJob).mockResolvedValue(machineJob);
  jest.mocked(cancelJob).mockResolvedValue(true);
  jest.mocked(getNode).mockImplementation(async (id: string) => (id === 'node-a'
    ? { id, ownerId: 'user-a', revokedAt: null } as ComputeNode : null));
});

const asWho = (r: request.Test, sub: string, role: string) => r.set('x-sub', sub).set('x-role', role);
const list = (sub: string, role: string) => asWho(request(app).get('/api/work/jobs'), sub, role);
const detail = (sub: string, role: string) => asWho(request(app).get('/api/work/jobs/job-a'), sub, role);

it('a peer on Work sees that the machine job ran, not its prompt or output, in the list and by id', async () => {
  for (const role of ['sme', 'member']) {
    const rows = (await list('user-b', role)).body.jobs as Array<Record<string, unknown>>;
    const row = rows.find((j) => j['id'] === 'job-a')!;
    expect(row).toMatchObject({ title: 'Tidy notes', status: 'done', createdBy: 'user-a', textHidden: true });
    expect(JSON.stringify(row)).not.toMatch(/PRIVATE|notes'/);
    expect(row['result']).toBeNull();
    // A cloud job keeps the queue's rule.
    expect(rows.find((j) => j['id'] === 'job-c')).toMatchObject({ payload: { prompt: 'cloud prompt' } });
    const one = (await detail('user-b', role)).body;
    expect(JSON.stringify(one)).not.toMatch(/PRIVATE/);
    expect(one).toMatchObject({ id: 'job-a', title: 'Tidy notes', textHidden: true });
  }
});

it('the machine owner, the requester and an org leader read the prompt and output', async () => {
  jest.mocked(getJob).mockResolvedValue({ ...machineJob, createdBy: 'user-r (requeue of job-0)' } as AgentJob);
  for (const [sub, role] of [['user-a', 'sme'], ['user-r', 'member'], ['leader', 'org-leader'], ['root', 'admin']] as const) {
    const one = (await detail(sub, role)).body;
    expect(one.payload.prompt).toBe('PRIVATE PROMPT');
    expect(one.textHidden).toBeUndefined();
  }
});

it('a peer cannot cancel another person\'s machine job; its owner can', async () => {
  jest.mocked(getJob).mockResolvedValue({ ...machineJob, status: 'queued', payload: { prompt: 'PRIVATE PROMPT', nodeId: 'node-a' } } as AgentJob);
  const peer = await asWho(request(app).delete('/api/work/jobs/job-a'), 'user-b', 'sme');
  expect(peer.status).toBe(403);
  expect(cancelJob).not.toHaveBeenCalled();
  expect((await asWho(request(app).delete('/api/work/jobs/job-a'), 'user-a', 'sme')).status).toBe(200);
});

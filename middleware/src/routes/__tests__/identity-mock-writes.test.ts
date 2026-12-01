// Identity administration on the mock (ledger W-12, audit AU-3): a grant
// change and a user creation used to answer 503 "Aurora not configured" while
// the reads served the in-memory cast. Now both write that cast under
// MOCK_AURORA, the authority rules ahead of the store still refuse, and the
// person's next authoritative read (what a session refresh uses) sees the
// change. A reset restores the seed.

jest.mock('../../config.js', () => ({
  config: {
    region: 'us-east-1',
    auth: { policyStoreId: 'ps-test' },
    aurora: { clusterArn: '', secretArn: '', database: 'orgiq' },
    mock: { aurora: true },
  },
}));

jest.mock('../../lib/authz.js', () => ({
  requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAnyAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  clearAuthzCache: jest.fn(),
}));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: jest.fn(() => [
    { id: 'admin', tenant: null },
    { id: 'hr-admin', tenant: 'orgiq' },
    { id: 'member', tenant: 'orgiq' },
    { id: 'admin', tenant: 'assessment' }, // tenant-scoped alias some registries expose
    { id: 'program-lead', tenant: 'assessment' },
    { id: 'lead-assessor', tenant: 'assessment' },
    { id: 'assessor', tenant: 'assessment' },
  ]),
}));

jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  ListPoliciesCommand: class {},
  GetPolicyCommand: class {},
  CreatePolicyCommand: class {},
  UpdatePolicyCommand: class {},
  DeletePolicyCommand: class {},
  GetSchemaCommand: class {},
  PutSchemaCommand: class {},
  IsAuthorizedCommand: class {},
}));

jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn() }));

import express, { type Request, type Response, type NextFunction } from 'express';
import request from '../../test-support/http.js';
import { identityRouter } from '../identity.js';
import { errorHandler } from '../../lib/async-handler.js';
import { getUser } from '../../providers/identity.js';
import { identityGrantWritesFixture, identityCreatedUsersFixture } from '../../mock/identity-grants.js';

const programLead = { sub: 'u-farah', role: 'program-lead', tenant: 'assessment' };

function buildApp(session: Record<string, unknown>) {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as unknown as { session: unknown }).session = session;
    next();
  });
  app.use('/api/identity', identityRouter);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  identityGrantWritesFixture.reset();
  identityCreatedUsersFixture.reset();
});

describe('PUT /api/identity/users/:id/grants on the mock', () => {
  it('writes the grant, and the next authoritative read sees it', async () => {
    const res = await request(buildApp(programLead))
      .put('/api/identity/users/u-asha/grants')
      .send({ grants: { assessment: ['assessor', 'lead-assessor'] } });
    expect(res.status).toBe(200);
    const after = await getUser('u-asha', { authoritative: true });
    expect(after!.grants['assessment']).toEqual(expect.arrayContaining(['assessor', 'lead-assessor']));
    // The scoped write merged: the Social grant outside the caller's tenant survives.
    expect(after!.grants['social']).toEqual(['participant']);
    identityGrantWritesFixture.reset();
    expect((await getUser('u-asha', { authoritative: true }))!.grants['assessment']).toEqual(['assessor']);
  });

  it('still refuses a self-grant and a cross-tenant grant before touching the store', async () => {
    const self = await request(buildApp(programLead))
      .put('/api/identity/users/u-farah/grants').send({ grants: { assessment: ['program-lead'] } });
    expect(self.status).toBe(403);
    const cross = await request(buildApp(programLead))
      .put('/api/identity/users/u-asha/grants').send({ grants: { orgiq: ['hr-admin'] } });
    expect(cross.status).toBe(403);
    expect(identityGrantWritesFixture.rows()).toHaveLength(0);
  });
});

describe('POST /api/identity/users on the mock', () => {
  it('creates the user with its grants, lists it, and refuses the same id twice', async () => {
    const res = await request(buildApp(programLead))
      .post('/api/identity/users')
      .send({ id: 'u-newcomer', displayName: 'New Comer', grants: { assessment: ['assessor'] } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 'u-newcomer', grants: { assessment: ['assessor'] } });
    const listed = await request(buildApp(programLead)).get('/api/identity/users');
    expect(listed.body.map((u: { id: string }) => u.id)).toContain('u-newcomer');
    const again = await request(buildApp(programLead))
      .post('/api/identity/users').send({ id: 'u-newcomer', displayName: 'Again' });
    expect(again.status).toBe(409);
    const seed = await request(buildApp(programLead))
      .post('/api/identity/users').send({ id: 'u-asha', displayName: 'Again' });
    expect(seed.status).toBe(409);
  });

  it('still refuses a cross-tenant initial grant, and creates nothing', async () => {
    const res = await request(buildApp(programLead))
      .post('/api/identity/users')
      .send({ id: 'u-sneaky', displayName: 'Sneaky', grants: { orgiq: ['admin'] } });
    expect(res.status).toBe(403);
    expect(identityCreatedUsersFixture.rows()).toHaveLength(0);
  });
});

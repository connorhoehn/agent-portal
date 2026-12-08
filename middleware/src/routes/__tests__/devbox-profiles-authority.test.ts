// The devbox profile routes over HTTP, through the mock providers: who may read
// a profile, who may write a new version, and what a stale edit gets back. The
// action gates are open here (authz is mocked); the route's own org-wide role
// check is what is under test.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } },
}));
jest.mock('../../lib/authz.js', () => ({
  readForRolesElseAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveSession: (req: { session?: unknown }) => req.session ?? null,
}));

import express from 'express';
import request from '../../test-support/http.js';
import { devboxProfilesRouter } from '../devbox-profiles.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { DEFAULT_PROFILE_INPUT } from '../../lib/devbox-profile.js';

function app(sub: string, role: string) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as unknown as { session: unknown }).session = { sub, role, tenant: 'orgiq' }; next(); });
  a.use('/api/devbox/profiles', devboxProfilesRouter);
  a.use(errorHandler);
  return a;
}
const leader = () => app('u-vera', 'org-leader');
const owner = () => app('u-mia', 'program-owner');
const edit = { profile: { ...DEFAULT_PROFILE_INPUT }, reason: 'Longer sessions for the migration week' };

beforeEach(() => fixtureRegistry.resetAll('default'));
afterAll(() => fixtureRegistry.resetAll('default'));

describe('devbox profiles', () => {
  it('lists the profiles, with the default one always present, and reads one with its versions', async () => {
    const list = await request(owner()).get('/api/devbox/profiles');
    expect(list.status).toBe(200);
    expect(list.body.profiles.map((p: { id: string }) => p.id)).toContain('default');
    const one = await request(owner()).get('/api/devbox/profiles/default');
    expect(one.status).toBe(200);
    expect(one.body.profile.id).toBe('default');
    expect(one.body.versions.length).toBeGreaterThan(0);
    expect((await request(owner()).get('/api/devbox/profiles/nothing-here')).status).toBe(404);
    expect((await request(owner()).get('/api/devbox/profiles/Bad_Id')).status).toBe(400);
  });

  it('refuses a program owner a new version, and writes nothing', async () => {
    const before = (await request(leader()).get('/api/devbox/profiles/default')).body.versions.length;
    const res = await request(owner()).put('/api/devbox/profiles/default').send({ ...edit, baseVersion: before });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'ORG_WIDE_ROLE_REQUIRED', role: 'program-owner' });
    expect((await request(leader()).get('/api/devbox/profiles/default')).body.versions).toHaveLength(before);
  });

  it('lets an org leader write the next version, needs a reason, and refuses an edit from a stale version', async () => {
    const current = (await request(leader()).get('/api/devbox/profiles/default')).body.profile.version as number;
    expect((await request(leader()).put('/api/devbox/profiles/default').send({ profile: edit.profile, baseVersion: current })).status).toBe(400);
    const saved = await request(leader()).put('/api/devbox/profiles/default').send({ ...edit, baseVersion: current });
    expect(saved.status).toBe(201);
    expect(saved.body.profile).toMatchObject({ id: 'default', version: current + 1, created_by: 'u-vera', reason: edit.reason });
    const stale = await request(leader()).put('/api/devbox/profiles/default').send({ ...edit, baseVersion: current });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'VERSION_CONFLICT', currentVersion: current + 1 });
  });
});

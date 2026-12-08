// Two initiative routes (routes/projects.ts) over HTTP with the real providers in mock mode and the actions decided from
// the REAL seeds/roles/*/*.cedar files:
//   GET   /api/graph/projects/:id/add-contributor  (ledger W-4) whom the caller may file an Access request for, and who can
//                                                 when they cannot; the answer depends on the caller's own Access role
//   PATCH /api/graph/projects/:id/devbox-profile   (DE-40) ManageBudgets AND a steward of this initiative (or an org-wide
//                                                 role); only a published profile; the next box reads it
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', aurora: {}, auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../lib/role-registry.js', () => {
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
  const path = jest.requireActual<typeof import('node:path')>('node:path');
  const root = path.join(__dirname, '..', '..', '..', 'seeds', 'roles');
  const roles = fs.readdirSync(root, { withFileTypes: true }).filter((d: import('node:fs').Dirent) => d.isDirectory()).flatMap((d: import('node:fs').Dirent) =>
    fs.readdirSync(path.join(root, d.name)).filter((f: string) => f.endsWith('.cedar')).map((f: string) => {
      const cedar = fs.readFileSync(path.join(root, d.name, f), 'utf8').replace(/\/\/[^\n]*/g, '');
      const caps = new Set<string>();
      for (const block of cedar.split(/\bpermit\b/).slice(1)) {
        for (const m of (block.split(';')[0] ?? '').matchAll(/OrgIQ::Action::"([^"]+)"/g)) caps.add(m[1]!);
      }
      return { id: f.replace(/\.cedar$/, ''), tenant: d.name, label: '', summary: '', capabilities: [...caps] };
    }));
  return { roleRegistry: () => [...roles, { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] }] };
});
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));
import express from 'express';
import request from '../../test-support/http.js';
import { projectsRouter } from '../projects.js';
import { errorHandler } from '../../lib/async-handler.js';
import { getUser } from '../../providers/identity.js';
import type { Session } from '../../lib/session.js';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const who = req.get('x-user'); const role = req.get('x-role');
  if (!who) { next(); return; }
  getUser(who, { authoritative: true }).then((u) => {
    if (u) req.session = { sub: u.id, name: u.displayName, tenant: 'orgiq', role: role ?? u.grants['orgiq']?.[0], grants: u.grants, epoch: u.epoch ?? 0, iat: Math.floor(Date.now() / 1000) } as Session;
    next();
  }, next);
});
app.use('/api/graph/projects', projectsRouter);
app.use(errorHandler);

import { fixtureRegistry } from '../../mock/core/index.js';
import { initiativeProfileId } from '../../providers/devbox-profiles.js';

beforeEach(() => { fixtureRegistry.resetAll('default'); });

describe('GET /api/graph/projects/:id/add-contributor', () => {
  it('an Access approver may file for themselves and their reports, with the request form prefilled', async () => {
    const res = await request(app).get('/api/graph/projects/p-auth-migration/add-contributor').set('x-user', 'u-vera');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ scope: 'reports', accessRole: 'approver', role: 'contributor', href: '/access/requests/new?item=initiative%3Ap-auth-migration' });
  });

  it('someone with no Access role cannot file, gets no form, and is told who can', async () => {
    for (const who of ['u-theo', 'u-hr']) {
      const res = await request(app).get('/api/graph/projects/p-auth-migration/add-contributor').set('x-user', who);
      expect([who, res.status]).toEqual([who, 200]);
      expect(res.body).toMatchObject({ scope: 'none', accessRole: null, href: null, people: [] });
      expect(res.body.note).toContain('Vera Green');
    }
  });

  it('an initiative nothing matches is not found', async () => {
    expect((await request(app).get('/api/graph/projects/p-nothing-here/add-contributor').set('x-user', 'u-vera')).status).toBe(404);
  });
});

describe('PATCH /api/graph/projects/:id/devbox-profile', () => {
  it('a member without ManageBudgets is refused and the pointer does not move', async () => {
    const res = await request(app).patch('/api/graph/projects/p-auth-migration/devbox-profile').set('x-user', 'u-theo').send({ profileId: 'restricted' });
    expect(res.status).toBe(403);
    expect(res.body.action).toBe('ManageBudgets');
    expect(await initiativeProfileId('p-auth-migration')).toBeNull();
  });

  it('a program owner who does not run this initiative is refused, and the pointer does not move', async () => {
    const res = await request(app).patch('/api/graph/projects/p-auth-migration/devbox-profile').set('x-user', 'u-mia').send({ profileId: 'restricted' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_ON_INITIATIVE');
    expect(await initiativeProfileId('p-auth-migration')).toBeNull();
  });

  it('the owner (an org leader) points the initiative at a published profile and clears it; an unknown profile is refused', async () => {
    const set = await request(app).patch('/api/graph/projects/p-auth-migration/devbox-profile').set('x-user', 'u-vera').send({ profileId: 'restricted' });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ ok: true, profileId: 'restricted' });
    expect(await initiativeProfileId('p-auth-migration')).toBe('restricted');

    const unknown = await request(app).patch('/api/graph/projects/p-auth-migration/devbox-profile').set('x-user', 'u-vera').send({ profileId: 'no-such-profile' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('UNKNOWN_PROFILE');
    expect(await initiativeProfileId('p-auth-migration')).toBe('restricted');
    expect((await request(app).patch('/api/graph/projects/p-auth-migration/devbox-profile').set('x-user', 'u-vera').send({})).status).toBe(400);

    const cleared = await request(app).patch('/api/graph/projects/p-auth-migration/devbox-profile').set('x-user', 'u-vera').send({ profileId: null });
    expect(cleared.body).toEqual({ ok: true, profileId: 'default' });
    expect(await initiativeProfileId('p-auth-migration')).toBeNull();
  });
});

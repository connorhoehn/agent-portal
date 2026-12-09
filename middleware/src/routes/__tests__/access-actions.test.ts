// Ledger CO-2: the Access tenant's decisions through typed actions (routes/access-actions.ts):
// proposed as a card that changes nothing, applied as the person through the access routes.
// The mocks and the people are access.test.ts's.
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
}));
jest.mock('../../lib/role-registry.js', () => {
  // The role → action matrix the open-mode authz derives from the Cedar seeds,
  // read from the access tenant's actual files (role-registry.ts itself cannot
  // load under jest: it resolves its directory with import.meta.url).
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
  const path = jest.requireActual<typeof import('node:path')>('node:path');
  const dir = path.join(__dirname, '..', '..', '..', 'seeds', 'roles', 'access');
  const roles = fs.readdirSync(dir).filter((f: string) => f.endsWith('.cedar')).map((f: string) => {
    const cedar = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/[^\n]*/g, '');
    const caps = new Set<string>();
    for (const block of cedar.split(/\bpermit\b/).slice(1)) {
      for (const m of (block.split(';')[0] ?? '').matchAll(/OrgIQ::Action::"([^"]+)"/g)) caps.add(m[1]!);
    }
    return { id: f.replace(/\.cedar$/, ''), tenant: 'access', label: '', summary: '', capabilities: [...caps] };
  });
  return { roleRegistry: () => [...roles, { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] }] };
});
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));
jest.mock('../../providers/identity.js', () => ({ ...jest.requireActual('../../providers/identity.js'), listUsers: jest.fn() }));

import express from 'express';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requireTenant } from '../../lib/authz.js';
import { listUsers, type UserInfo } from '../../providers/identity.js';
import { accessRouter } from '../access.js';
import { accessActionsRouter } from '../access-actions.js';
import { accessCatalogFixture } from '../../mock/access-catalog.js';
import { accessPoliciesFixture } from '../../mock/access-policies.js';
import { accessPeopleFixture } from '../../mock/access-people.js';
import { accessEventsFixture, accessRequestsFixture, accessStepsFixture } from '../../mock/access-requests.js';
import { identityGrantWritesFixture } from '../../mock/identity-grants.js';
import { initiatives } from '../../mock/initiatives.js';
import type { AccessRequest } from '../../lib/access/types.js';
import type { Session } from '../../lib/session.js';

const u = (id: string, personId: string | null, grants: Record<string, string[]>): UserInfo =>
  ({ id, displayName: id, email: null, personId, epoch: 0, grants });
const BASE: UserInfo[] = [
  u('u-rhea', 'p-rhea', { access: ['requester'] }),
  u('u-omar', 'p-omar', { access: ['approver'] }),
  u('u-priya', 'p-priya', { access: ['access-admin'] }),
  u('u-nora', 'p-004', { orgiq: ['sme'], social: ['participant'] }),
  u('u-hr', null, { orgiq: ['hr-admin'] }),
  u('u-vera', 'p-002', { orgiq: ['org-leader', 'member'] }),
  u('u-dara', null, { pipelines: ['pipeline-admin'] }),
  u('u-operator', null, { orgiq: ['admin'], access: ['admin'] }),
];
let users: UserInfo[];

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const id = String(req.headers['x-user'] ?? '');
  const me = users.find((x) => x.id === id);
  if (me) {
    const tenant = String(req.headers['x-tenant'] ?? 'access');
    const role = String(req.headers['x-role'] ?? me.grants[tenant]?.[0] ?? 'none');
    req.session = { sub: id, tenant, role, grants: me.grants, iat: 0, epoch: 0 } as Session;
  }
  next();
});
app.use('/api/access/actions', requireTenant('access'), accessActionsRouter);
app.use('/api/access', requireTenant('access'), accessRouter);
app.use(errorHandler);

const propose = (as: string, body: unknown) => request(app).post('/api/access/actions/proposal').set('x-user', as).send(body as object);
const apply = (as: string, operations: unknown[]) => request(app).post('/api/access/actions/apply').set('x-user', as).send({ operations });
const read = async (id: string, as = 'u-priya') => (await request(app).get(`/api/access/requests/${id}`).set('x-user', as)).body as AccessRequest;

beforeEach(() => {
  for (const f of [accessCatalogFixture, accessPoliciesFixture, accessPeopleFixture, accessRequestsFixture, accessStepsFixture, accessEventsFixture, identityGrantWritesFixture, initiatives]) f.reset();
  users = structuredClone(BASE);
  jest.mocked(listUsers).mockImplementation(async () => structuredClone(users));
});

describe('CO-2: access decisions proposed by the agent, applied by the person', () => {
  it('says who can change anything: an approver and an access admin yes, a requester no', async () => {
    expect((await request(app).get('/api/access/actions').set('x-user', 'u-omar')).body).toMatchObject({ canChange: true });
    const rhea = (await request(app).get('/api/access/actions').set('x-user', 'u-rhea')).body;
    expect(rhea.canChange).toBe(false);
    expect(rhea.actions.map((a: { name: string }) => a.name)).toEqual(['access.approve', 'access.reject', 'access.request_info', 'access.revoke']);
  });

  it('proposes an approval of the request waiting on the approver, changes nothing, and Apply decides its current step as them', async () => {
    const card = await propose('u-omar', { instruction: 'Approve req-0001' });
    expect(card.body.kind).toBe('proposal');
    expect(card.body.operations[0]).toMatchObject({ action: 'access.approve', args: { requestId: 'req-0001' }, record: { id: 'req-0001' } });
    expect(card.body.operations[0].refusal).toBeUndefined();
    expect(card.body.operations[0].line).toMatch(/^Approve .+ request at the manager step$/);
    expect((await read('req-0001')).steps[0]!.status).toBe('current');
    const applied = await apply('u-omar', [{ action: 'access.approve', args: { requestId: 'req-0001' } }]);
    expect(applied.body.results[0]).toMatchObject({ ok: true, said: 'Done.' });
    expect((await read('req-0001')).steps[0]!.status).toBe('approved');
  });

  it('a rejection asks for its reason, takes it from "because", and Apply without one changes nothing', async () => {
    const asked = await propose('u-omar', { operations: [{ action: 'access.reject', args: { requestId: 'req-0001' } }] });
    expect(asked.body.operations[0].needsReason).toMatchObject({ field: 'reason' });
    const unsent = await apply('u-omar', [{ action: 'access.reject', args: { requestId: 'req-0001' } }]);
    expect(unsent.body.results[0].ok).toBe(false);
    expect((await read('req-0001')).steps[0]!.status).toBe('current');
    const said = await propose('u-omar', { instruction: 'Reject req-0001 because the SME role is not needed for this work' });
    expect(said.body.operations[0]).toMatchObject({ args: { reason: 'the SME role is not needed for this work' } });
    expect(said.body.operations[0].needsReason).toBeUndefined();
    const done = await apply('u-omar', [said.body.operations[0]]);
    expect(done.body.results[0].ok).toBe(true);
    expect((await read('req-0001')).status).toBe('rejected');
  });

  it('refuses in plain words a request not waiting on this person, and drops one they cannot see', async () => {
    const card = await propose('u-omar', { operations: [{ action: 'access.approve', args: { requestId: 'req-0002' } }, { action: 'access.approve', args: { requestId: 'req-nope' } }, { action: 'access.delete', args: {} }] });
    const ops = card.body.operations as Array<{ refusal?: string }>;
    const dropped = card.body.dropped as Array<{ reason: string }>;
    expect(ops.length + dropped.length).toBe(3);
    expect(dropped.some(d => /not an access action/.test(d.reason))).toBe(true);
    expect(dropped.some(d => /req-nope/.test(d.reason))).toBe(true);
    const before = await read('req-0002');
    const applied = await apply('u-omar', [{ action: 'access.approve', args: { requestId: 'req-0002' } }]);
    expect(applied.body.results.every((r: { ok: boolean }) => !r.ok)).toBe(true);
    const after = await read('req-0002');
    expect([after.status, after.steps.map((x) => x.status)]).toEqual([before.status, before.steps.map((x) => x.status)]); // nothing changed
  });

  it('revokes an active grant for the access admin with its reason, and refuses the approver', async () => {
    const refused = await propose('u-omar', { operations: [{ action: 'access.revoke', args: { requestId: 'req-0004', reason: 'Leaving the team.' } }] });
    expect(refused.body.operations[0]?.refusal ?? refused.body.dropped[0]?.reason).toBeTruthy();
    // The approver's own Apply is refused too, and the grant is still active after it.
    const statusBefore = (await read('req-0004')).status;
    const theirs = await apply('u-omar', [{ action: 'access.revoke', args: { requestId: 'req-0004', reason: 'Leaving the team.' } }]);
    expect(theirs.body.results).toEqual([]); // the approver cannot see another person's grant, so nothing is applied
    expect(theirs.body.dropped).toEqual([expect.objectContaining({ action: 'access.revoke', reason: expect.stringMatching(/req-0004/) })]);
    expect((await read('req-0004')).status).toBe(statusBefore);
    expect(statusBefore).not.toBe('revoked');
    const card = await propose('u-priya', { instruction: 'Revoke req-0004 because Nora left the team' });
    expect(card.body.operations[0]).toMatchObject({ action: 'access.revoke', args: { reason: 'Nora left the team' } });
    expect(card.body.operations[0].refusal).toBeUndefined();
    const applied = await apply('u-priya', [card.body.operations[0]]);
    expect(applied.body.results[0].ok).toBe(true);
    expect((await read('req-0004')).status).toBe('revoked');
  });

  it('answers words that name no request with advice, and writes nothing', async () => {
    const res = await propose('u-omar', { instruction: 'Approve the spaceship request' });
    expect(res.body).toMatchObject({ kind: 'advise' });
    expect((await propose('u-omar', { instruction: 'How many are waiting?' })).body).toMatchObject({ kind: 'advise' });
  });
});

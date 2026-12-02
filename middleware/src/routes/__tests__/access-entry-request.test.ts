// Ledger AC-2 (audit PA-8): asking to enter a workspace. Everyone signed in may
// file a request for the entry role of a workspace (the first role its manifest
// lists, `entryRoleOf`) for themselves, from the refusal page of a workspace they
// cannot enter. Anything else, or for anyone else, stays with the roles that
// hold RequestAccess today. The request is an ordinary one: same chain, same
// separation-of-duties rules, same sensitive-item step, one open per person and
// workspace.
jest.mock('../../config.js', () => ({
  config: {
    region: 'us-east-1', aurora: {}, cognito: { portalOrigin: '' },
    auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, mock: { aurora: true },
  },
}));
jest.mock('aws-jwt-verify', () => ({ CognitoJwtVerifier: { create: () => ({ verify: async () => ({}) }) } }));
jest.mock('../../lib/role-registry.js', () => {
  // The open-mode matrix from the access tenant's REAL Cedar files (role-registry.ts
  // cannot load under jest: import.meta.url). Same derivation as access.test.ts.
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
  const path = jest.requireActual<typeof import('node:path')>('node:path');
  // Social's too (G27): the plane names the Social role that grants posting by asking these.
  const roles = ['access', 'social'].flatMap((tenant: string) => {
    const dir = path.join(__dirname, '..', '..', '..', 'seeds', 'roles', tenant);
    return fs.readdirSync(dir).filter((f: string) => f.endsWith('.cedar')).map((f: string) => ({ f, dir, tenant }));
  }).map(({ f, dir, tenant }: { f: string; dir: string; tenant: string }) => {
    const cedar = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\/[^\n]*/g, '');
    const caps = new Set<string>();
    for (const block of cedar.split(/\bpermit\b/).slice(1)) {
      for (const m of (block.split(';')[0] ?? '').matchAll(/OrgIQ::Action::"([^"]+)"/g)) caps.add(m[1]!);
    }
    return { id: f.replace(/\.cedar$/, ''), tenant, label: '', summary: '', capabilities: [...caps] };
  });
  return { roleRegistry: () => [...roles, { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] }] };
});
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));

import express from 'express';
import cookieParser from 'cookie-parser';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requireTenant } from '../../lib/authz.js';
import { sessionMiddleware, setGrantsResolver } from '../../lib/session.js';
import { resetRateLimits } from '../../lib/rate-limit.js';
import { getUser } from '../../providers/identity.js';
import { setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';
import { sessionRouter } from '../session.js';
import { accessRouter } from '../access.js';
import { accessQuickRouter } from '../access-requests-quick.js';
import { accessCatalogFixture } from '../../mock/access-catalog.js';
import { accessPoliciesFixture } from '../../mock/access-policies.js';
import { accessPeopleFixture } from '../../mock/access-people.js';
import { accessEventsFixture, accessRequestsFixture, accessStepsFixture } from '../../mock/access-requests.js';
import { identityGrantWritesFixture } from '../../mock/identity-grants.js';
import type { AccessRequest } from '../../lib/access/types.js';

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(sessionMiddleware());
app.use('/api/session', sessionRouter);
app.use('/api/access', requireTenant('access'), accessRouter);
app.use('/api/access-requests', accessQuickRouter);
app.use(errorHandler);

let bell: Array<{ userId: string; kind: unknown }>;

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const all = (Array.isArray(raw) ? raw : raw ? [raw] : []) as string[];
  const value = all.map((c) => c.split(';')[0]!).filter((c) => c.startsWith('orgiq.session=') && c.length > 'orgiq.session='.length).at(-1);
  if (!value) throw new Error('no session cookie was issued');
  return value;
}
async function signIn(userId: string, tenant?: string): Promise<string> {
  const login = await request(app).post('/api/session/login').send({ userId });
  expect(login.status).toBe(200);
  let cookie = cookieOf(login);
  if (tenant && (login.body as { tenant: string }).tenant !== tenant) {
    const sw = await request(app).post('/api/session/tenant').set('Cookie', cookie).send({ tenant });
    expect(sw.status).toBe(200);
    cookie = cookieOf(sw);
  }
  return cookie;
}
const ask = (cookie: string, body: Record<string, unknown>) => request(app).post('/api/access-requests/entry').set('Cookie', cookie).send(body);
const state = (cookie: string, tenant: string) => request(app).get(`/api/access-requests/entry?tenant=${tenant}`).set('Cookie', cookie);

beforeEach(() => {
  for (const f of [accessCatalogFixture, accessPoliciesFixture, accessPeopleFixture, accessRequestsFixture, accessStepsFixture, accessEventsFixture, identityGrantWritesFixture]) f.reset();
  resetRateLimits();
  setGrantsResolver(async (id) => {
    const user = await getUser(id, { authoritative: true });
    return user ? { displayName: user.displayName, grants: user.grants, epoch: user.epoch } : null;
  });
  bell = [];
  setNotificationSink({ notifyUser: async (userId, item: NotificationInputLike) => { bell.push({ userId, kind: item.payload?.['kind'] }); } });
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { setNotificationSink(null); jest.restoreAllMocks(); });

describe('who may ask, and for what (refusals first)', () => {
  it('a person with no Access role may not ask for someone else', async () => {
    const ines = await signIn('u-ines'); // Pipelines author only
    const res = await ask(ines, { tenant: 'orgiq', beneficiaryId: 'u-kofi' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/only for yourself/);
    expect(accessRequestsFixture.rows().some((r) => r.beneficiaryId === 'u-kofi' && r.itemId === 'role:orgiq:member')).toBe(false);
  });
  it('a person with no Access role may not ask for anything but a workspace entry role', async () => {
    const ines = await signIn('u-ines');
    for (const itemId of ['role:orgiq:org-leader', 'role:pipelines:operator', 'capability:orgiq:budgets-read', 'initiative:p-auth-migration']) {
      const res = await ask(ines, { itemId });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/only the role that lets you into a workspace/);
    }
    // The Access route itself is still RequestAccess's.
    const full = await request(app).post('/api/access/requests').set('Cookie', ines).send({ itemId: 'role:orgiq:member', justification: 'I need to read the Work initiatives for the release.', duration: '30d' });
    expect(full.status).toBe(403);
  });
  it('refuses an unknown workspace, a workspace Access does not govern, and unknown fields', async () => {
    const ines = await signIn('u-ines');
    expect((await ask(ines, { tenant: 'nowhere' })).status).toBe(400);
    expect((await ask(ines, { tenant: 'access' })).status).toBe(400);
    expect((await ask(ines, { tenant: 'orgiq', duration: 'forever-and-ever' })).status).toBe(400);
    expect((await ask(ines, { tenant: 'orgiq', role: 'org-leader' })).status).toBe(400);
  });
  it('someone who can already enter is told so', async () => {
    const theo = await signIn('u-theo');
    const res = await ask(theo, { tenant: 'orgiq' });
    expect(res.status).toBe(409);
  });
});

describe('asking to enter', () => {
  it('a Pipelines author asks to enter Work: filed for herself through the normal approval, once', async () => {
    const ines = await signIn('u-ines');
    const before = (await state(ines, 'orgiq')).body;
    expect(before).toMatchObject({ tenant: 'orgiq', item: { id: 'role:orgiq:member' }, request: null, canEnter: false, usesForm: false });

    const filed = await ask(ines, { tenant: 'orgiq' });
    expect(filed.status).toBe(201);
    const r = filed.body as AccessRequest;
    expect(r).toMatchObject({ kind: 'grant', requester: { id: 'u-ines' }, beneficiary: { id: 'u-ines' }, item: { id: 'role:orgiq:member' } });
    // Work's steward who decides in Access (Rachel; Helen holds no Access role).
    const current = r.steps.find((s) => s.status === 'current')!;
    expect(current.eligible.map((p) => p.id)).toEqual(['u-rachel']);
    expect(bell.map((b) => b.userId)).toContain('u-rachel');

    // The page reads the pending request instead of offering a second one; a second ask is a 409 naming it.
    expect((await state(ines, 'orgiq')).body).toMatchObject({ request: { id: r.id } });
    const again = await ask(ines, { tenant: 'orgiq' });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ requestId: r.id });

    // Rachel approves in Access; Ines holds Work's entry role.
    const rachel = await signIn('u-rachel', 'access');
    const ok = await request(app).post(`/api/access/requests/${r.id}/steps/${current.step}/decide`).set('Cookie', rachel).send({ decision: 'approve' });
    expect(ok.status).toBe(200);
    expect((await getUser('u-ines'))!.grants['orgiq']).toEqual(['member']);
  });
  it('the item id names the entry role just as well', async () => {
    const sana = await signIn('u-sana'); // Social participant only
    const res = await ask(sana, { itemId: 'role:pipelines:author' });
    expect(res.status).toBe(201);
  });
  it('a holder of an Access role is pointed at the form', async () => {
    const rhea = await signIn('u-rhea');
    expect((await state(rhea, 'orgiq')).body).toMatchObject({ usesForm: true });
  });
  it('a blocking policy still files it as blocked, and one that allows no exception refuses it', async () => {
    accessPoliciesFixture.rows().push({ id: 'sod-x', title: 'Author and read the work', left: { tenant: 'pipelines', role: 'author' }, right: { tenant: 'orgiq', role: 'member' }, severity: 'block', reason: 'Test policy.', updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'u-priya' });
    const ines = await signIn('u-ines');
    const blocked = await ask(ines, { tenant: 'orgiq' });
    expect(blocked.status).toBe(201);
    expect((blocked.body as AccessRequest).status).toBe('blocked');

    accessPoliciesFixture.reset();
    accessRequestsFixture.reset();
    accessPoliciesFixture.rows().push({ id: 'sod-x', title: 'Author and read the work', left: { tenant: 'pipelines', role: 'author' }, right: { tenant: 'orgiq', role: 'member' }, severity: 'block', reason: 'Test policy.', updatedAt: '2026-12-01T00:00:00Z', updatedBy: 'u-priya', overridable: false });
    const refused = await ask(ines, { tenant: 'orgiq' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/allows no exception/);
  });
  it('a sensitive entry role still needs the access admins', async () => {
    accessCatalogFixture.rows().find((i) => i.id === 'role:orgiq:member')!.sensitive = true;
    const ines = await signIn('u-ines');
    const res = await ask(ines, { tenant: 'orgiq' });
    expect(res.status).toBe(201);
    expect((res.body as AccessRequest).steps.map((s) => s.kind)).toContain('access-admin');
  });
});

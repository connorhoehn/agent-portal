// Ledger AC-2 (audit PA-9): the catalog can change. An access admin adds an item for a role its workspace's
// manifest lists and retires one with a reason; a retired item takes no new requests and can be restored. Adding a
// sensitive or standing item waits for a second access admin. A policy may be marked "no override".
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

const post = (cookie: string, path: string, body: Record<string, unknown>) => request(app).post(`/api/access${path}`).set('Cookie', cookie).send(body);
const add = (cookie: string, body: Record<string, unknown>) => post(cookie, '/configuration/items', body);
const retire = (cookie: string, id: string, reason: string) => post(cookie, `/configuration/items/${encodeURIComponent(id)}/retire`, { reason });
const restore = (cookie: string, id: string) => post(cookie, `/configuration/items/${encodeURIComponent(id)}/restore`, {});
const JUST = 'Covering the definitions backlog while the authors are at the offsite.';
const REASON = 'Pipeline admins are now granted through Access, not by hand.';

describe('adding an item (refusals first)', () => {
  it('refuses a role the workspace does not have (here, a role only Social has), in plain words', async () => {
    const priya = await signIn('u-priya', 'access');
    const res = await add(priya, { tenant: 'pipelines', role: 'moderator', defaultDuration: '30d', sensitive: false });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Pipelines has no role called "moderator"; its roles are author, operator, pipeline-admin/);
  });

  it('refuses an id that names another workspace, and a workspace Access does not govern', async () => {
    const priya = await signIn('u-priya', 'access');
    const res = await add(priya, { tenant: 'pipelines', role: 'pipeline-admin', id: 'role:orgiq:pipeline-admin', defaultDuration: '30d', sensitive: false });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/another workspace/);
    expect((await add(priya, { tenant: 'access', role: 'approver', defaultDuration: '30d', sensitive: false })).status).toBe(400);
  });

  it('refuses a duplicate of a live item', async () => {
    const priya = await signIn('u-priya', 'access');
    const res = await add(priya, { tenant: 'social', role: 'moderator', defaultDuration: '30d', sensitive: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Moderator in Social is already in the catalog/);
  });

  it('refuses someone who is not an access admin', async () => {
    const omar = await signIn('u-omar', 'access');
    expect((await add(omar, { tenant: 'pipelines', role: 'pipeline-admin', defaultDuration: '30d', sensitive: false })).status).toBe(403);
  });

  it('adds an ordinary item at once, records it, and a person can request it', async () => {
    const priya = await signIn('u-priya', 'access');
    const res = await add(priya, { tenant: 'social', role: 'community-admin', defaultDuration: '7d', sensitive: false });
    expect(res.status).toBe(201);
    expect(res.body.added).toBe('role:social:community-admin');
    const row = accessCatalogFixture.rows().find((i) => i.id === 'role:social:community-admin')!;
    expect(row).toMatchObject({ kind: 'tenant-role', tenant: 'social', role: 'community-admin', title: 'Community admin in Social', defaultDuration: '7d', sensitive: false });
    expect(accessEventsFixture.rows().some((e) => e.kind === 'catalog-added' && e.catalogItemId === 'role:social:community-admin' && e.actorId === 'u-priya')).toBe(true);
    // The picker no longer offers it.
    const cfg = await request(app).get('/api/access/configuration').set('Cookie', priya);
    expect(cfg.body.addable.social).not.toContain('community-admin');
    expect(cfg.body.addable.pipelines).toEqual(['pipeline-admin']);
    const filed = await post(priya, '/requests', { itemId: 'role:social:community-admin', justification: JUST, duration: '7d' });
    expect(filed.status).toBe(201);
  });

  it('a sensitive add waits for a second access admin; the proposer cannot approve their own', async () => {
    const priya = await signIn('u-priya', 'access');
    const malik = await signIn('u-malik', 'access');
    const id = 'role:pipelines:pipeline-admin';
    expect((await add(priya, { tenant: 'pipelines', role: 'pipeline-admin', defaultDuration: '7d', sensitive: true })).status).toBe(400); // needs a reason
    const res = await add(priya, { tenant: 'pipelines', role: 'pipeline-admin', defaultDuration: '7d', sensitive: true, reason: REASON });
    expect(res.status).toBe(202);
    expect(res.body.proposed).toBe(id);
    // Not requestable while it waits.
    const early = await post(priya, '/requests', { itemId: id, justification: JUST, duration: '7d' });
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/waits for a second access admin/);
    const own = await post(priya, `/configuration/items/${encodeURIComponent(id)}/decide`, { decision: 'approve' });
    expect(own.status).toBe(403);
    const ok = await post(malik, `/configuration/items/${encodeURIComponent(id)}/decide`, { decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(accessCatalogFixture.rows().find((i) => i.id === id)!.pendingChange ?? null).toBeNull();
    expect((await post(priya, '/requests', { itemId: id, justification: JUST, duration: '7d' })).status).toBe(201);
  });

  it('a standing add waits too, and a rejected add leaves the catalog', async () => {
    const priya = await signIn('u-priya', 'access');
    const malik = await signIn('u-malik', 'access');
    const id = 'role:orgiq:program-owner';
    expect((await add(priya, { tenant: 'orgiq', role: 'program-owner', defaultDuration: 'standing', sensitive: false, reason: REASON })).status).toBe(202);
    const no = await post(malik, `/configuration/items/${encodeURIComponent(id)}/decide`, { decision: 'reject', reason: 'Program owners are appointed, not requested.' });
    expect(no.status).toBe(200);
    expect(accessCatalogFixture.rows().some((i) => i.id === id)).toBe(false);
  });
});

describe('retiring and restoring an item', () => {
  it('a retired item takes no new requests, says so, keeps its grants, and can be restored', async () => {
    const priya = await signIn('u-priya', 'access');
    const id = 'role:social:moderator';
    expect((await retire(priya, id, '')).status).toBe(400);
    const res = await retire(priya, id, 'Moderators are appointed by the community admins now.');
    expect(res.status).toBe(200);
    const item = (res.body.items as Array<{ id: string; retired: { by: { id: string }; reason: string } | null }>).find((i) => i.id === id)!;
    expect(item.retired).toMatchObject({ by: { id: 'u-priya' }, reason: 'Moderators are appointed by the community admins now.' });
    const refused = await post(priya, '/requests', { itemId: id, justification: JUST, duration: '7d' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/Moderator in Social is retired/);
    // Lena's moderator grant stays.
    expect((await getUser('u-lena'))!.grants['social']).toEqual(['moderator']);
    // Not on the request catalog.
    const cat = await request(app).get('/api/access/catalog').set('Cookie', priya);
    expect((cat.body.items as Array<{ id: string }>).some((i) => i.id === id)).toBe(false);
    expect((await retire(priya, id, 'again')).status).toBe(409);
    expect((await restore(priya, id)).status).toBe(200);
    expect(accessEventsFixture.rows().filter((e) => e.catalogItemId === id).map((e) => e.kind)).toEqual(['catalog-retired', 'catalog-restored']);
    expect((await post(priya, '/requests', { itemId: id, justification: JUST, duration: '7d' })).status).toBe(201);
  });

  it('a retired entry role refuses the ask-for-access request in words', async () => {
    const priya = await signIn('u-priya', 'access');
    expect((await retire(priya, 'role:social:participant', 'Social is closing to new members this quarter.')).status).toBe(200);
    const helen = await signIn('u-dara');
    const res = await ask(helen, { tenant: 'social' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Participant in Social is retired/);
  });
});

describe('a policy marked no override', () => {
  it('only an access admin sets it, and the trail records it', async () => {
    const omar = await signIn('u-omar', 'access');
    expect((await request(app).put('/api/access/policies/sod-002').set('Cookie', omar).send({ overridable: false })).status).toBe(403);
    const priya = await signIn('u-priya', 'access');
    expect((await request(app).put('/api/access/policies/sod-002').set('Cookie', priya).send({ overridable: 'no' })).status).toBe(400);
    const res = await request(app).put('/api/access/policies/sod-002').set('Cookie', priya).send({ overridable: false });
    expect(res.status).toBe(200);
    expect(res.body.overridable).toBe(false);
    const ev = accessEventsFixture.rows().filter((e) => e.policyId === 'sod-002').at(-1)!;
    expect(ev).toMatchObject({ kind: 'policy-updated', actorId: 'u-priya' });
    expect(ev.reason).toMatch(/no override/);
  });

  it('the seeded no-override policy refuses at submit and says so', async () => {
    expect(accessPoliciesFixture.rows().find((p) => p.id === 'sod-004')).toMatchObject({ severity: 'block', overridable: false });
    const priya = await signIn('u-priya', 'access');
    const res = await post(priya, '/requests', { itemId: 'role:pipelines:operator', beneficiaryId: 'u-lena', justification: JUST, duration: '7d', withEntry: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/"Retain recordings and approve runs" allows no exception/);
  });
});

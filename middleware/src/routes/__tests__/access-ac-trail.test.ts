// Ledger AC-1, AC-3 and AC-4 (audit PA-7, PA-13, PA-20, PA-21, PA-24, PA-25, PA-30) through the real cookie path,
// with the same harness as access-a2.test.ts.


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

import express from 'express';
import cookieParser from 'cookie-parser';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requireTenant } from '../../lib/authz.js';
import { sessionMiddleware, setGrantsResolver } from '../../lib/session.js';
import { resetRateLimits } from '../../lib/rate-limit.js';
import { getUser, listUsers, setGrants } from '../../providers/identity.js';
import { setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';
import { sessionRouter } from '../session.js';
import { accessRouter } from '../access.js';
import { accessCatalogFixture } from '../../mock/access-catalog.js';
import { accessPoliciesFixture } from '../../mock/access-policies.js';
import { accessPeopleFixture } from '../../mock/access-people.js';
import { accessEventsFixture, accessRequestsFixture, accessStepsFixture } from '../../mock/access-requests.js';
import { accessReviewItemsFixture, accessReviewsFixture } from '../../mock/access-reviews.js';
import { identityGrantWritesFixture } from '../../mock/identity-grants.js';
import { initiatives } from '../../mock/initiatives.js';
import type { AccessEvent, AccessRequest, AccessReview, AccessReviewItem } from '../../lib/access/types.js';

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(sessionMiddleware());
app.use('/api/session', sessionRouter);
app.use('/api/access', requireTenant('access'), accessRouter);
app.use(errorHandler);

let bell: Array<{ userId: string; kind: unknown; href: string | undefined }>;

/** The orgiq.session cookie a response set (the last non-clearing one). */
function cookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const all = (Array.isArray(raw) ? raw : raw ? [raw] : []) as string[];
  const value = all.map((c) => c.split(';')[0]!).filter((c) => c.startsWith('orgiq.session=') && c.length > 'orgiq.session='.length).at(-1);
  if (!value) throw new Error('no session cookie was issued');
  return value;
}

/** Sign in through the picker and stand in `access`, as the portal does. */
async function signIn(userId: string): Promise<string> {
  const login = await request(app).post('/api/session/login').send({ userId });
  expect(login.status).toBe(200);
  let cookie = cookieOf(login);
  if ((login.body as { tenant: string }).tenant !== 'access') {
    const sw = await request(app).post('/api/session/tenant').set('Cookie', cookie).send({ tenant: 'access' });
    expect(sw.status).toBe(200);
    cookie = cookieOf(sw);
  }
  return cookie;
}

const JUST = 'I am picking up the SSO cutover stories and need to dispatch agent work.';
const REASON = 'The release manager owns both halves of this quarter; finance reviewed it.';

beforeEach(() => {
  for (const f of [accessCatalogFixture, accessPoliciesFixture, accessPeopleFixture, accessRequestsFixture, accessStepsFixture, accessEventsFixture,
    accessReviewsFixture, accessReviewItemsFixture, identityGrantWritesFixture, initiatives]) f.reset();
  // Start with no open SME request for Rhea (the seed's req-0001 is one), so she files it here.
  const drop = <T extends { requestId?: string | null; id?: string }>(rows: T[]) => {
    for (let i = rows.length - 1; i >= 0; i--) if ((rows[i]!.requestId ?? rows[i]!.id) === 'req-0001') rows.splice(i, 1);
  };
  drop(accessRequestsFixture.rows()); drop(accessStepsFixture.rows()); drop(accessEventsFixture.rows());
  resetRateLimits();
  setGrantsResolver(async (id) => {
    const user = await getUser(id, { authoritative: true });
    return user ? { displayName: user.displayName, grants: user.grants, epoch: user.epoch } : null;
  });
  bell = [];
  setNotificationSink({ notifyUser: async (userId, item: NotificationInputLike) => { bell.push({ userId, kind: item.payload?.['kind'], href: item.action?.href }); } });
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { setNotificationSink(null); jest.restoreAllMocks(); });

const events = async (id: string, cookie: string) =>
  ((await request(app).get(`/api/access/audit?requestId=${id}`).set('Cookie', cookie)).body as { items: AccessEvent[] }).items.map((e) => [e.kind, e.actor?.id ?? null]).reverse();


const audit = async (cookie: string, q = '') => ((await request(app).get(`/api/access/audit${q}`).set('Cookie', cookie)).body as { items: AccessEvent[] }).items;
type ConfigItem = { id: string; defaultDuration: string; sensitive: boolean; pendingChange: null | { sensitive?: boolean; defaultDuration?: string; reason: string; proposedBy: { id: string } | null; can: { decide: boolean } } };
const configItem = (body: unknown, id: string) => (body as { items: ConfigItem[] }).items.find((i) => i.id === id)!;
const LOOSEN = 'Lead assessors rotate weekly now; the access-admin step adds a day for nothing.';

describe('AC-1: every act that changes what someone may do leaves a row', () => {
  it('a configuration save records catalog-updated with the settings before and after; an unchanged echo records nothing', async () => {
    const priya = await signIn('u-priya');
    const before = (await audit(priya)).length;
    const echo = await request(app).put('/api/access/configuration').set('Cookie', priya).send({ items: [{ id: 'role:orgiq:sme', defaultDuration: '30d', sensitive: false }] });
    expect(echo.status).toBe(200);
    expect((await audit(priya)).length).toBe(before);
    const res = await request(app).put('/api/access/configuration').set('Cookie', priya).send({ items: [{ id: 'role:orgiq:sme', defaultDuration: '7d' }] });
    expect(res.status).toBe(200);
    expect((res.body as { saved: string[] }).saved).toEqual(['role:orgiq:sme']);
    const ev = (await audit(priya, '?kind=catalog-updated'))[0];
    expect(ev).toMatchObject({ requestId: null, catalogItemId: 'role:orgiq:sme', actor: { id: 'u-priya' }, before: '30d, not sensitive', after: '7d, not sensitive', subject: expect.stringMatching(/^Catalog · /) });
    // A requester never reads configuration events.
    const rhea = await signIn('u-rhea');
    expect((await audit(rhea)).some((e) => e.kind === 'catalog-updated')).toBe(false);
  });

  it('making a sensitive item standing waits for a second access admin: a reason is needed, the proposer cannot approve, Malik can', async () => {
    const priya = await signIn('u-priya');
    const id = 'role:assessment:lead-assessor';
    const row = () => accessCatalogFixture.rows().find((i) => i.id === id)!;
    expect(row().sensitive).toBe(true);
    const put = (body: object) => request(app).put('/api/access/configuration').set('Cookie', priya).send(body);
    // No reason: refused, nothing written.
    expect((await put({ items: [{ id, sensitive: false, defaultDuration: 'standing' }] })).status).toBe(400);
    expect(row()).toMatchObject({ sensitive: true });
    const held = await put({ items: [{ id, sensitive: false, defaultDuration: 'standing' }], reason: LOOSEN });
    expect(held.status).toBe(200);
    expect((held.body as { proposed: string[] }).proposed).toEqual([id]);
    // Not saved: still sensitive, the change waits on the item.
    expect(row().sensitive).toBe(true);
    expect(configItem(held.body, id)).toMatchObject({ sensitive: true, pendingChange: { sensitive: false, defaultDuration: 'standing', reason: LOOSEN, proposedBy: { id: 'u-priya' }, can: { decide: false } } });
    expect((await put({ items: [{ id, sensitive: false }], reason: LOOSEN })).status).toBe(409);
    expect((await request(app).post(`/api/access/configuration/items/${encodeURIComponent(id)}/decide`).set('Cookie', priya).send({ decision: 'approve' })).status).toBe(403);
    const omar = await signIn('u-omar');
    expect((await request(app).post(`/api/access/configuration/items/${encodeURIComponent(id)}/decide`).set('Cookie', omar).send({ decision: 'approve' })).status).toBe(403);
    const malik = await signIn('u-malik');
    expect(configItem((await request(app).get('/api/access/configuration').set('Cookie', malik)).body, id).pendingChange?.can.decide).toBe(true);
    expect((await request(app).post(`/api/access/configuration/items/${encodeURIComponent(id)}/decide`).set('Cookie', malik).send({ decision: 'reject' })).status).toBe(400);
    const ok = await request(app).post(`/api/access/configuration/items/${encodeURIComponent(id)}/decide`).set('Cookie', malik).send({ decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(configItem(ok.body, id)).toMatchObject({ sensitive: false, defaultDuration: 'standing', pendingChange: null });
    const kinds = (await audit(priya, '?kind=catalog-change-proposed,catalog-change-approved')).map((e) => [e.kind, e.actor?.id]);
    expect(kinds).toEqual([['catalog-change-approved', 'u-malik'], ['catalog-change-proposed', 'u-priya']]);
  });

  it('a campaign opening, a keep and the close each leave a row', async () => {
    const priya = await signIn('u-priya');
    const opened = await request(app).post('/api/access/reviews').set('Cookie', priya).send({ tenant: 'pipelines', title: 'Pipelines quarterly' });
    expect(opened.status).toBe(201);
    const { review, items } = opened.body as { review: AccessReview; items: AccessReviewItem[] };
    expect((await audit(priya, '?kind=review-opened'))[0]).toMatchObject({ reviewId: review.id, actor: { id: 'u-priya' }, subject: 'Review · Pipelines quarterly' });
    const mine = items.filter((i) => i.user.id !== 'u-priya');
    for (const i of mine) {
      expect((await request(app).post(`/api/access/reviews/${review.id}/items/${i.id}/decide`).set('Cookie', priya).send({ decision: 'keep', comment: 'Still on the rota.' })).status).toBe(200);
    }
    expect((await audit(priya, '?kind=review-kept')).length).toBe(mine.length);
    if (mine.length === items.length) expect((await audit(priya, '?kind=review-closed'))[0]).toMatchObject({ reviewId: review.id, actor: { id: 'u-priya' } });
  });

  it('the trail filters by actor, kind and date, and exports the same filtered set as CSV', async () => {
    const priya = await signIn('u-priya');
    await request(app).put('/api/access/configuration').set('Cookie', priya).send({ items: [{ id: 'role:orgiq:sme', defaultDuration: '7d' }] });
    const byPriya = await audit(priya, '?actor=u-priya');
    expect(byPriya.length).toBeGreaterThan(0);
    expect(byPriya.every((e) => e.actor?.id === 'u-priya')).toBe(true);
    expect((await audit(priya, '?actor=system')).every((e) => e.actor === null)).toBe(true);
    const today = new Date().toISOString().slice(0, 10);
    const todays = await audit(priya, `?from=${today}`);
    expect(todays.some((e) => e.kind === 'catalog-updated')).toBe(true);
    expect(todays.every((e) => e.at >= `${today}T00:00:00.000Z`)).toBe(true);
    expect((await audit(priya, '?to=2000-01-01')).length).toBe(0);
    expect((await request(app).get('/api/access/audit?from=yesterday').set('Cookie', priya)).status).toBe(400);
    const csv = await request(app).get('/api/access/audit?kind=catalog-updated&format=csv').set('Cookie', priya);
    expect(csv.status).toBe(200);
    expect(String(csv.headers['content-type'])).toMatch(/text\/csv/);
    const lines = String(csv.text).trim().split('\r\n');
    expect(lines[0]).toBe('When,Actor,Event,Subject,Before,After,Reason');
    expect(lines.length).toBe(2);
    expect(lines[1]).toMatch(/Priya Venkataraman,catalog-updated,Catalog · /);
    // A requester's export holds only what she may read.
    const rhea = await signIn('u-rhea');
    const hers = String((await request(app).get('/api/access/audit?format=csv').set('Cookie', rhea)).text);
    expect(hers).not.toMatch(/catalog-updated/);
  });
});

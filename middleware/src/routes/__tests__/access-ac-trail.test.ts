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
import { mockControlRouter } from '../mock-control.js';
import { resetAccessClock, setAccessClockOffset } from '../../providers/access.js';
import { dueRows } from '../../lib/access-expiry.js';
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
app.use(mockControlRouter);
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
afterEach(() => { setNotificationSink(null); resetAccessClock(); jest.restoreAllMocks(); });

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

  it('AC-6: the trail filters by the person whose access an event is about, and so does its export', async () => {
    const priya = await signIn('u-priya');
    const omar = await audit(priya, '?person=u-omar');
    expect(omar.length).toBeGreaterThan(0);
    expect(omar.every((e) => (e as AccessEvent & { person?: { id: string } | null }).person?.id === 'u-omar')).toBe(true);
    expect(omar.length).toBeLessThan((await audit(priya)).length);
    const csv = String((await request(app).get('/api/access/audit?person=u-omar&format=csv').set('Cookie', priya)).text);
    const lines = csv.trim().split('\r\n');
    expect(lines.length).toBe(omar.length + 1);
    expect(lines.slice(1).every((l) => /Omar/.test(l))).toBe(true);
  });
});

const HOUR = 3_600_000;

/** An active 24-hour Operator in Pipelines grant for Rhea, provisioned `ageH` hours ago. */
async function liveGrant(ageH: number, durationH = 24): Promise<string> {
  const now = Date.now();
  const id = 'req-0090';
  accessRequestsFixture.rows().push({
    id, kind: 'grant', reviewId: null, requesterId: 'u-rhea', beneficiaryId: 'u-rhea', itemId: 'role:pipelines:operator', justification: JUST,
    duration: durationH === 8 ? '8h' : '24h', status: 'active', requestedUsd: null, forecast: null, sodVerdict: 'clear', sodOverriddenBy: null, sodOverrideReason: null,
    submittedAt: new Date(now - (ageH + 1) * HOUR).toISOString(), decidedAt: new Date(now - ageH * HOUR).toISOString(),
    provisionedAt: new Date(now - ageH * HOUR).toISOString(), expiresAt: new Date(now + (durationH - ageH) * HOUR).toISOString(), revokedAt: null, expiryWarnedAt: null,
  });
  const rhea = (await getUser('u-rhea'))!;
  await setGrants('u-rhea', { ...rhea.grants, pipelines: [...(rhea.grants['pipelines'] ?? []), 'operator'] });
  return id;
}

/** Approve every step of `id` in turn, each by the first person the server lists as eligible. */
async function approveAll(id: string): Promise<AccessRequest> {
  const priya = await signIn('u-priya');
  for (let guard = 0; guard < 5; guard++) {
    const r = (await request(app).get(`/api/access/requests/${id}`).set('Cookie', priya)).body as AccessRequest;
    const step = r.steps.find((s) => s.status === 'current');
    if (!step) return r;
    const who = (step.eligible as Array<{ id: string }>)[0]!.id;
    const res = await request(app).post(`/api/access/requests/${id}/steps/${step.step}/decide`).set('Cookie', await signIn(who)).send({ decision: 'approve' });
    expect(res.status).toBe(200);
  }
  throw new Error('the chain did not finish');
}

describe('AC-3: renewing a time-bound grant, the Access clock, the scaled warning', () => {
  it('renewal is refused before the warning window and opens inside it; the approved renewal continues the grant and the old record reads renewed', async () => {
    const id = await liveGrant(2);
    const rhea = await signIn('u-rhea');
    const body = { justification: 'The pipelines migration runs another day; I still approve its steps.' };
    const early = await request(app).post(`/api/access/requests/${id}/renew`).set('Cookie', rhea).send(body);
    expect(early.status).toBe(409);
    expect(String((early.body as { error: string }).error)).toMatch(/Renewal opens/);
    let r = (await request(app).get(`/api/access/requests/${id}`).set('Cookie', rhea)).body as AccessRequest;
    expect(r.can.renew).toBe(false);
    expect(r.expiresInMs).toBeGreaterThan(21 * HOUR);
    // 24-hour grant: the window is a quarter of it, six hours. Move the Access clock 19 hours on.
    const clockRes = await request(app).post('/api/__mock/access/clock').send({ offsetMs: 19 * HOUR });
    expect(clockRes.status).toBe(200);
    r = (await request(app).get(`/api/access/requests/${id}`).set('Cookie', rhea)).body as AccessRequest;
    expect(r.can.renew).toBe(true);
    expect(r.expiresInMs).toBeLessThan(4 * HOUR);
    // Her manager reads the record but is no party to the grant: he may not renew it.
    const omar = await signIn('u-omar');
    expect((await request(app).post(`/api/access/requests/${id}/renew`).set('Cookie', omar).send(body)).status).toBe(403);
    expect((await request(app).post(`/api/access/requests/${id}/renew`).set('Cookie', rhea).send({ ...body, duration: 'standing' })).status).toBe(400);
    const filed = await request(app).post(`/api/access/requests/${id}/renew`).set('Cookie', rhea).send({ ...body, duration: '24h' });
    expect(filed.status).toBe(201);
    const renewal = filed.body as AccessRequest;
    expect(renewal.renewsRequestId).toBe(id);
    expect((await request(app).post(`/api/access/requests/${id}/renew`).set('Cookie', rhea).send(body)).status).toBe(409);
    const oldEnd = accessRequestsFixture.rows().find((x) => x.id === id)!.expiresAt!;
    const done = await approveAll(renewal.id);
    expect(done.status).toBe('active');
    expect(Date.parse(done.expiresAt!)).toBe(Date.parse(oldEnd) + 24 * HOUR);
    const old = (await request(app).get(`/api/access/requests/${id}`).set('Cookie', rhea)).body as AccessRequest;
    expect(old.status).toBe('renewed');
    expect(old.expiresInMs).toBeNull();
    // Still holds the role: nothing was removed.
    expect((await getUser('u-rhea'))!.grants['pipelines']).toContain('operator');
  });

  it('the Access clock and the sweep: past the end the sweep expires the grant; a reset puts the clock back', async () => {
    const id = await liveGrant(2);
    const res = await request(app).post('/api/__mock/access/clock').send({ offsetMs: 23 * HOUR, sweep: true });
    expect(res.status).toBe(200);
    expect((res.body as { sweep: { expired: string[] } }).sweep.expired).toContain(id);
    expect((await request(app).post('/api/__mock/access/clock').send({ offsetMs: 'soon' })).status).toBe(400);
    const back = await request(app).post('/api/__mock/access/clock').send({ offsetMs: 0 });
    expect((back.body as { offsetMs: number }).offsetMs).toBe(0);
  });

  it('a short grant is not warned the moment it starts: the window is a quarter of its length', () => {
    const now = Date.now();
    const at = (h: number) => new Date(now + h * HOUR).toISOString();
    const row = (durH: number, ageH: number) => ({ ...accessRequestsFixture.rows()[0]!, id: `r${durH}`, status: 'active' as const, expiryWarnedAt: null, provisionedAt: at(-ageH), expiresAt: at(durH - ageH) });
    // Just provisioned: an 8-hour and a 24-hour grant are not warned; a 30-day one is not either.
    expect(dueRows([row(8, 0.1), row(24, 0.1), row(720, 0.1)], at(0), 24 * HOUR).warn).toEqual([]);
    // Two hours from an 8-hour grant's end, and six from a 24-hour grant's, they are.
    expect(dueRows([row(8, 6.1), row(24, 18.1)], at(0), 24 * HOUR).warn.map((r) => r.id)).toEqual(['r8', 'r24']);
  });

  it('a revoked record carries no time left and no renewal', async () => {
    const id = await liveGrant(2);
    const priya = await signIn('u-priya');
    expect((await request(app).post(`/api/access/requests/${id}/revoke`).set('Cookie', priya).send({ reason: 'Moved to another team this week.' })).status).toBe(200);
    const r = (await request(app).get(`/api/access/requests/${id}`).set('Cookie', priya)).body as AccessRequest;
    expect(r).toMatchObject({ status: 'revoked', expiresInMs: null, renewal: null, can: { renew: false } });
  });
});

describe('AC-4: an answered question goes back to its approver; campaigns have a deadline and close early; a last role is said first', () => {
  it('a request for information is answered by the requester; the step returns to the approver who asked, with the question and answer on it', async () => {
    const rhea = await signIn('u-rhea');
    const filed = await request(app).post('/api/access/requests').set('Cookie', rhea).send({ itemId: 'role:orgiq:sme', justification: JUST, duration: '7d' });
    expect(filed.status).toBe(201);
    const id = (filed.body as AccessRequest).id;
    // Nothing to answer yet.
    expect((await request(app).post(`/api/access/requests/${id}/steps/1/answer`).set('Cookie', rhea).send({ answer: 'Ahead of time.' })).status).toBe(409);
    const omar = await signIn('u-omar');
    expect((await request(app).post(`/api/access/requests/${id}/steps/1/decide`).set('Cookie', omar).send({ decision: 'info', comment: 'Which sprint is the SSO cutover in?' })).status).toBe(200);
    // Only a party answers, and an answer has words.
    expect((await request(app).post(`/api/access/requests/${id}/steps/1/answer`).set('Cookie', omar).send({ answer: 'Sprint 14.' })).status).toBe(403);
    expect((await request(app).post(`/api/access/requests/${id}/steps/1/answer`).set('Cookie', rhea).send({ answer: '  ' })).status).toBe(400);
    bell = [];
    const answered = await request(app).post(`/api/access/requests/${id}/steps/1/answer`).set('Cookie', rhea).send({ answer: 'Sprint 14, starting Monday; Nora hands it over.' });
    expect(answered.status).toBe(200);
    const step = (answered.body as AccessRequest).steps[0]!;
    expect(step).toMatchObject({ status: 'current', question: 'Which sprint is the SSO cutover in?', askedBy: { id: 'u-omar' }, answer: 'Sprint 14, starting Monday; Nora hands it over.', answeredBy: { id: 'u-rhea' } });
    expect(bell).toEqual([expect.objectContaining({ userId: 'u-omar', kind: 'access-info-answered' })]);
    expect((await events(id, omar)).map((e) => e[0])).toEqual(['submitted', 'info-requested', 'info-answered']);
    // Back with Omar: he decides it.
    expect((await request(app).post(`/api/access/requests/${id}/steps/1/decide`).set('Cookie', omar).send({ decision: 'approve' })).status).toBe(200);
    expect((await request(app).post(`/api/access/requests/${id}/steps/1/answer`).set('Cookie', rhea).send({ answer: 'Again.' })).status).toBe(409);
  });

  it('a campaign has a deadline (two weeks unless asked) and its owner closes it early with a reason; the close is in the trail', async () => {
    const priya = await signIn('u-priya');
    const open = (body: object) => request(app).post('/api/access/reviews').set('Cookie', priya).send({ tenant: 'pipelines', title: 'Pipelines quarterly', ...body });
    expect((await open({ closesAt: '2000-01-01' })).status).toBe(400);
    expect((await open({ closesAt: 'soon' })).status).toBe(400);
    const made = await open({});
    expect(made.status).toBe(201);
    const { review } = made.body as { review: AccessReview };
    expect(Date.parse(review.closesAt!) - Date.parse(review.openedAt)).toBe(14 * 86_400_000);
    const omar = await signIn('u-omar');
    expect((await request(app).post(`/api/access/reviews/${review.id}/close`).set('Cookie', omar).send({ reason: 'The audit was moved to next quarter.' })).status).toBe(403);
    expect((await request(app).post(`/api/access/reviews/${review.id}/close`).set('Cookie', priya).send({ reason: 'later' })).status).toBe(400);
    const closed = await request(app).post(`/api/access/reviews/${review.id}/close`).set('Cookie', priya).send({ reason: 'The audit was moved to next quarter.' });
    expect(closed.status).toBe(200);
    expect((closed.body as { review: AccessReview }).review).toMatchObject({ status: 'closed', closedAt: expect.any(String) });
    expect((await request(app).post(`/api/access/reviews/${review.id}/close`).set('Cookie', priya).send({ reason: 'The audit was moved to next quarter.' })).status).toBe(409);
    expect((await audit(priya, '?kind=review-closed'))[0]).toMatchObject({ reviewId: review.id, actor: { id: 'u-priya' }, reason: expect.stringMatching(/closed early — The audit was moved to next quarter\. \(\d+ grants? left undecided, unchanged\)/) });
  });

  it('revoking a last role is refused until it is confirmed, and the item says so first', async () => {
    const priya = await signIn('u-priya');
    const made = await request(app).post('/api/access/reviews').set('Cookie', priya).send({ tenant: 'pipelines', title: 'Pipelines quarterly' });
    const items = (made.body as { items: Array<AccessReviewItem & { lastRole?: boolean }> }).items;
    const kofi = items.find((i) => i.user.id === 'u-kofi')!;
    expect(kofi.lastRole).toBe(true);
    const decide = (body: object) => request(app).post(`/api/access/reviews/${(made.body as { review: AccessReview }).review.id}/items/${kofi.id}/decide`).set('Cookie', priya).send(body);
    const refused = await decide({ decision: 'revoke', comment: 'Left the pipelines rota.' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ lastRole: true, error: expect.stringMatching(/Kofi Mensah's only role/) });
    expect((await getUser('u-kofi'))!.grants['pipelines']).toEqual(['operator']);
    expect((await decide({ decision: 'revoke', comment: 'Left the pipelines rota.', lastRole: 'confirmed' })).status).toBe(200);
    expect((await getUser('u-kofi'))!.grants['pipelines'] ?? []).toEqual([]);
  });
});

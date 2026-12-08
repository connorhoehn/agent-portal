// The assignment writes (routes/interviews/assignments.ts; docs/interviews-tenant-plan.md row I1.4, decisions 2, 16
// and 20), mounted as index.ts mounts the tenant, with AssignInterviews and ConductInterview decided from the REAL
// seeds/roles/*/*.cedar files (read off disk below).
//
//   recruiter       assigns a round and changes who sits on it; cannot answer anyone's seat (403)
//   interviewer     answers the seat they hold, and only that; a round they have no seat on is not found (404)
//   hiring-manager  reads assigned and declined rounds of their openings, with who declined and why; writes nothing (403)
//   anyone else     the tenant's usual refusal at the mount
//
// And the bell: the newly seated hear of a round, the recruiters of a decline, and no bell says anything about
// the candidate.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
}));
jest.mock('../../lib/role-registry.js', () => {
  // The role → action matrix the open-mode authz derives from the Cedar seeds, read from every
  // tenant's actual files (role-registry.ts itself cannot load under jest: import.meta.url).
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
jest.mock('../../providers/identity.js', () => ({ ...jest.requireActual('../../providers/identity.js'), listUsers: jest.fn(), getUser: jest.fn() }));

import express from 'express';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requireTenant } from '../../lib/authz.js';
import { getUser, listUsers, type UserInfo } from '../../providers/identity.js';
import { admitTenantNotification, setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';
import { interviewsFlagGate, interviewsRouter } from '../interviews.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { interviewPanelNoticesFixture } from '../../mock/interviews-panel-notices.js';
import { interviewApplicationsFixture, interviewsFixture } from '../../mock/interviews.js';
import { CONSENT_NOTICE } from '../../lib/interviews/consent/notice.js';
import type { Session } from '../../lib/session.js';
import { resetInterviewsClock, setInterviewsClockOffset } from '../../lib/interviews/clock.js';

const u = (id: string, displayName: string, grants: Record<string, string[]>): UserInfo =>
  ({ id, displayName, email: null, personId: null, epoch: 0, grants });
const USERS: UserInfo[] = [
  u('u-greta', 'Greta Lindqvist', { interviews: ['recruiter'] }),
  u('u-hugo', 'Hugo Marchetti', { interviews: ['interviewer'] }),
  u('u-wen', 'Wen Zhao', { interviews: ['interviewer'] }),
  u('u-third', 'Ola Brandt', { interviews: ['interviewer'] }),
  u('u-amara', 'Amara Okafor', { interviews: ['hiring-manager'] }),
  u('u-priya', 'Priya Venkataraman', { access: ['access-admin'] }),
  u('u-operator', 'Platform Operator', { orgiq: ['admin'], interviews: ['admin'] }),
  u('u-root', 'Root Admin', { orgiq: ['admin'] }),
];

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const id = String(req.headers['x-user'] ?? '');
  const me = USERS.find((x) => x.id === id);
  if (me) {
    const tenant = String(req.headers['x-tenant'] ?? 'interviews');
    const role = String(req.headers['x-role'] ?? me.grants[tenant]?.[0] ?? 'none');
    req.session = { sub: id, tenant, role, grants: me.grants, iat: 0, epoch: 0 } as Session;
  }
  next();
});
app.use('/api/interviews', requireTenant('interviews'), interviewsFlagGate, interviewsRouter);
app.use(errorHandler);

const API = '/api/interviews';
const who = (id: string, tenant = 'interviews', role?: string) => {
  const set = (r: ReturnType<ReturnType<typeof request>['get']>) => { r.set('x-user', id).set('x-tenant', tenant); return role ? r.set('x-role', role) : r; };
  return {
    get: (p: string) => set(request(app).get(`${API}${p}`)),
    post: (p: string, body: unknown) => set(request(app).post(`${API}${p}`)).send(body as object),
    put: (p: string, body: unknown) => set(request(app).put(`${API}${p}`)).send(body as object),
  };
};
const GRETA = who('u-greta');
const HUGO = who('u-hugo');
const WEN = who('u-wen');
const AMARA = who('u-amara');


const sent: Array<{ userId: string; item: NotificationInputLike }> = [];
const flush = () => new Promise((r) => setTimeout(r, 30));

beforeEach(() => {
  (listUsers as jest.Mock).mockResolvedValue(USERS);
  (getUser as jest.Mock).mockImplementation(async (id: string) => USERS.find((x) => x.id === id) ?? null);
  delete process.env['INTERVIEWS_ENABLED'];
  fixtureRegistry.resetAll('default');
  sent.length = 0;
  setNotificationSink({ notifyUser: async (userId, item) => { sent.push({ userId, item }); } });
});
afterAll(() => setNotificationSink(null));

const LUCIA = { applicationId: 'app-g393z287', roundId: 'rd-coding', leadId: 'u-hugo', panelIds: ['u-wen'] };
const assign = async (body: object = LUCIA) => GRETA.post('/interviews', body);
const rowOf = async (as: ReturnType<typeof who>, id: string) => (await as.get(`/interviews/${id}`)).body.interview;
/** Every word a bell shows or carries, for the "nothing about the candidate" checks. */
const bellText = () => JSON.stringify(sent.map((s) => s.item));
/** `userId` acknowledged the current panel notice (a fixture row, as the seed keeps Wen's). */
const readNotice = (userId: string) => interviewPanelNoticesFixture.rows().push({ userId, noticeVersion: CONSENT_NOTICE.version, acknowledgedAt: new Date().toISOString(), interviewId: 'iv-h4m7c3vu' });

describe('assigning a round', () => {
  it('the recruiter assigns: a new round, assigned with no time, under a new id that says nothing about the candidate', async () => {
    const res = await assign();
    expect(res.status).toBe(201);
    const iv = res.body.interview;
    expect(iv).toMatchObject({ state: 'assigned', scheduledAt: null, round: { id: 'rd-coding', name: 'Coding' }, lead: { id: 'u-hugo' }, panel: [{ id: 'u-wen' }], revision: 1 });
    expect(iv.id).toMatch(/^iv-[a-z0-9]{12}$/);
    expect(iv.seats).toEqual([
      { person: { id: 'u-hugo', name: 'Hugo Marchetti' }, seat: 'lead', accepted: false },
      { person: { id: 'u-wen', name: 'Wen Zhao' }, seat: 'panel', accepted: false },
    ]);
    // The lead and the panel member see it, each in their own seat, waiting for them.
    expect(await rowOf(HUGO, iv.id)).toMatchObject({ seat: 'lead', bucket: 'to-accept', myAnswer: 'to-answer' });
    expect(await rowOf(WEN, iv.id)).toMatchObject({ seat: 'panel', bucket: 'to-accept', myAnswer: 'to-answer' });
  });

  it('the first round moves a screening application to Interviewing, once, in its history', async () => {
    const stageOf = async () => interviewApplicationsFixture.rows().find((a) => a.id === 'app-g393z287')!;
    expect((await stageOf()).stage).toBe('screening');
    await assign();
    const after = await stageOf();
    expect(after.stage).toBe('interviewing');
    expect(after.history.at(-1)).toMatchObject({ stage: 'interviewing', reason: 'A round was assigned.' });
    const n = after.history.length;
    await assign({ ...LUCIA, roundId: 'rd-working' });
    expect((await stageOf()).history).toHaveLength(n);
  });

  it('rings the lead and the panel, with the opening and the round and nothing about the candidate', async () => {
    await assign();
    await flush();
    expect(sent.map((s) => s.userId).sort()).toEqual(['u-hugo', 'u-wen']);
    expect(sent[0]!.item).toMatchObject({
      title: 'You have a new round: Coding for Senior Backend Engineer',
      payload: { tenant: 'interviews', category: 'Candidates', audience: 'interviewer' },
      action: { href: '/interviews/my-interviews' },
    });
    expect(bellText()).not.toMatch(/Luc[ií]a|Navarro|lucia|app-g393z287|cand-/);
  });

  it('refuses a bad assignment with one sentence per field', async () => {
    const res = await assign({ ...LUCIA, roundId: 'rd-leadership', panelIds: ['u-hugo', 'u-amara'] });
    expect(res.status).toBe(400);
    expect(res.body.fields.map((f: { path: string }) => f.path)).toEqual(['roundId', 'panelIds.0', 'panelIds.1']);
    expect(res.body.error).toBe('The round was not assigned: 3 things need fixing.');
    expect((await assign({ ...LUCIA, applicationId: 'app-pn7v4yev' })).body.fields[0].path).toBe('roundId');
  });

  it('the hiring manager and the interviewer cannot assign; another tenant\'s role never reaches the route', async () => {
    expect((await AMARA.post('/interviews', LUCIA)).status).toBe(403);
    expect((await HUGO.post('/interviews', LUCIA)).status).toBe(403);
    expect((await who('u-priya', 'access').post('/interviews', LUCIA)).status).toBe(403);
    expect((await AMARA.get('/interviewers')).status).toBe(403);
    expect((await GRETA.get('/interviewers')).body.items.map((p: { id: string }) => p.id)).toEqual(['u-hugo', 'u-third', 'u-wen']);
    await flush();
    expect(sent).toEqual([]);
  });
});

describe('the first round moves the candidate on (E1t)', () => {
  const app = () => interviewApplicationsFixture.rows().find((a) => a.id === LUCIA.applicationId)!;
  it('an applied candidate is interviewing once their first round is assigned, with the move in the history', async () => {
    app().stage = 'applied';
    const before = app().history.length;
    expect((await assign()).status).toBe(201);
    expect(app().stage).toBe('interviewing');
    expect(app().history.length).toBe(before + 1);
    expect(app().history.at(-1)).toMatchObject({ stage: 'interviewing', by: 'u-greta', reason: 'A round was assigned.' });
  });
  it('a candidate already past screening keeps their stage', async () => {
    app().stage = 'debrief';
    const before = app().history.length;
    expect((await assign()).status).toBe(201);
    expect(app().stage).toBe('debrief');
    expect(app().history.length).toBe(before);
  });
});

describe('answering a seat', () => {
  // The panel's notice (decision 5): in the seed Hugo read an earlier version, so these start after he read the current one.
  beforeEach(() => { readNotice('u-hugo'); });

  it('the lead accepts: assigned → accepted, and the round moves to their "to prepare"; no bell', async () => {
    const res = await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' });
    expect(res.status).toBe(200);
    expect(res.body.interview).toMatchObject({ state: 'accepted', myAnswer: 'accepted', bucket: 'to-prepare', revision: 2 });
    await flush();
    expect(sent).toEqual([]);
  });

  it('a panel member declines with a reason: they leave the panel, the state stays, the recruiter is rung', async () => {
    const id = (await assign()).body.interview.id;
    await flush(); sent.length = 0;
    const res = await WEN.post(`/interviews/${id}/answer`, { revision: 1, answer: 'decline', reason: 'I interviewed this person at my last company.' });
    expect(res.status).toBe(200);
    expect(res.body.interview).toBeNull(); // no longer theirs to read
    expect((await WEN.get(`/interviews/${id}`)).status).toBe(404);
    const now = await rowOf(GRETA, id);
    expect(now).toMatchObject({ state: 'assigned', panel: [], declines: [{ person: { id: 'u-wen', name: 'Wen Zhao' }, seat: 'panel', reason: 'I interviewed this person at my last company.' }] });
    await flush();
    expect(sent.map((s) => s.userId)).toEqual(['u-greta']);
    expect(sent[0]!.item).toMatchObject({
      title: 'Wen Zhao declined a panel seat on Coding for Senior Backend Engineer',
      payload: { audience: 'recruiter' }, action: { href: `/interviews/rounds/${id}` },
    });
    expect(bellText()).not.toMatch(/Luc[ií]a|Navarro|lucia|last company/);
  });

  it('the lead declines: the round is declined with the reason; the hiring manager reads it, another interviewer does not', async () => {
    const id = (await assign()).body.interview.id;
    const res = await HUGO.post(`/interviews/${id}/answer`, { revision: 1, answer: 'decline', reason: 'On leave that whole week.' });
    expect(res.body.interview).toMatchObject({ state: 'declined', bucket: 'closed', declines: [] });
    expect((await rowOf(AMARA, id)).declines).toEqual([expect.objectContaining({ seat: 'lead', reason: 'On leave that whole week.' })]);
    expect(await rowOf(WEN, id)).toMatchObject({ state: 'declined', declines: [] });
  });

  it('a decline needs a reason; nobody answers twice; nothing once the call has started', async () => {
    const short = await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'decline', reason: 'busy' });
    expect(short.status).toBe(400);
    expect(short.body.fields[0].path).toBe('reason');
    expect((await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' })).status).toBe(200);
    const twice = await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 2, answer: 'accept' });
    expect(twice.status).toBe(409);
    expect(twice.body.error).toBe('You have already accepted this round.');
    const ended = await WEN.post('/interviews/iv-g9r1y8lp/answer', { revision: 1, answer: 'accept' });
    expect(ended.status).toBe(409);
  });

  it('a stale revision answers 409 with the row as it now is', async () => {
    const id = (await assign()).body.interview.id;
    await HUGO.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' });
    const res = await WEN.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' });
    expect(res.status).toBe(409);
    expect(res.body.interview).toMatchObject({ id, state: 'accepted', revision: 2 });
    expect((await WEN.post(`/interviews/${id}/answer`, { answer: 'accept' })).status).toBe(400);
  });

  it('only the person in the seat answers it: the recruiter and the hiring manager are refused, a stranger finds nothing', async () => {
    expect((await GRETA.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' })).status).toBe(403);
    expect((await AMARA.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' })).status).toBe(403);
    expect((await WEN.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' })).status).toBe(404);
    expect((await who('u-third').post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' })).status).toBe(404);
    expect((await who('u-priya', 'access').post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' })).status).toBe(403);
    // The cross-tenant admin sees every round but holds no seat on this one.
    const admin = await who('u-operator', 'interviews', 'admin').post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' });
    expect(admin.status).toBe(403);
    expect((await rowOf(GRETA, 'iv-h4m7c3vu')).state).toBe('assigned');
  });
});

describe('reassigning', () => {
  it('after a lead declines, the recruiter names a new lead: back to assigned, the decline kept, the new lead rung', async () => {
    const id = (await assign()).body.interview.id;
    await HUGO.post(`/interviews/${id}/answer`, { revision: 1, answer: 'decline', reason: 'On leave that whole week.' });
    await flush(); sent.length = 0;
    expect((await GRETA.put(`/interviews/${id}/panel`, { revision: 2, leadId: 'u-hugo', panelIds: ['u-wen'] })).body.fields[0].path).toBe('leadId');
    const res = await GRETA.put(`/interviews/${id}/panel`, { revision: 2, leadId: 'u-third', panelIds: ['u-wen'] });
    expect(res.status).toBe(200);
    expect(res.body.interview).toMatchObject({ state: 'assigned', lead: { id: 'u-third' }, revision: 3, declines: [{ person: { id: 'u-hugo' }, reason: 'On leave that whole week.' }] });
    await flush();
    expect(sent.map((s) => s.userId)).toEqual(['u-third']);
    expect(sent[0]!.item.title).toBe('You are now on: Coding for Senior Backend Engineer');
    // Hugo no longer has a seat, so the round is gone from his desk.
    expect((await HUGO.get(`/interviews/${id}`)).status).toBe(404);
  });

  it('after a panel member declines, the recruiter fills the seat; the accepted lead keeps the round accepted', async () => {
    const id = (await assign()).body.interview.id;
    readNotice('u-hugo');
    await HUGO.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' });
    await WEN.post(`/interviews/${id}/answer`, { revision: 2, answer: 'decline', reason: 'Clashes with my on-call week.' });
    const res = await GRETA.put(`/interviews/${id}/panel`, { revision: 3, leadId: 'u-hugo', panelIds: ['u-third'] });
    expect(res.body.interview).toMatchObject({ state: 'accepted', seats: [{ seat: 'lead', accepted: true }, { person: { id: 'u-third' }, seat: 'panel', accepted: false }] });
  });

  it('a lead who accepted and is taken off is rung that they were taken off; the new lead is rung as seated (CA-27)', async () => {
    const id = (await assign()).body.interview.id;
    readNotice('u-hugo');
    await HUGO.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' });
    await flush(); sent.length = 0;
    expect((await GRETA.put(`/interviews/${id}/panel`, { revision: 2, leadId: 'u-third', panelIds: ['u-wen'] })).status).toBe(200);
    await flush();
    const hugo = sent.find((s) => s.userId === 'u-hugo');
    expect(hugo?.item.title).toBe('You were taken off: Coding for Senior Backend Engineer');
    expect(sent.find((s) => s.userId === 'u-third')?.item.title).toBe('You are now on: Coding for Senior Backend Engineer');
  });

  it('a stale revision is 409 with the row; the interviewer and the hiring manager cannot reassign; a live round cannot change', async () => {
    const stale = await GRETA.put('/interviews/iv-h4m7c3vu/panel', { revision: 7, leadId: 'u-wen', panelIds: [] });
    expect(stale.status).toBe(409);
    expect(stale.body.interview).toMatchObject({ id: 'iv-h4m7c3vu', revision: 1 });
    expect((await HUGO.put('/interviews/iv-h4m7c3vu/panel', { revision: 1, leadId: 'u-wen', panelIds: [] })).status).toBe(403);
    expect((await AMARA.put('/interviews/iv-h4m7c3vu/panel', { revision: 1, leadId: 'u-wen', panelIds: [] })).status).toBe(403);
    expect((await GRETA.put('/interviews/iv-g9r1y8lp/panel', { revision: 1, leadId: 'u-hugo', panelIds: [] })).body.fields[0].path).toBe('state');
    expect((await GRETA.put('/interviews/iv-nowhere/panel', { revision: 1, leadId: 'u-hugo', panelIds: [] })).status).toBe(404);
  });
});

describe('PUT /interviews/:id/time (row I1.5)', () => {
  const FUTURE = '2031-03-04T15:30:00.000Z';

  it('sets, changes and clears the time without moving the state; the panel hears of a set, a change or a clear, never about the candidate', async () => {
    const id = (await assign()).body.interview.id;
    await flush(); sent.length = 0;
    const set = await GRETA.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: FUTURE });
    expect(set.status).toBe(200);
    expect(set.body.interview).toMatchObject({ scheduledAt: FUTURE, state: 'assigned', revision: 2 });
    await flush();
    expect(sent.map((s) => s.userId).sort()).toEqual(['u-hugo', 'u-wen']);
    expect(sent[0]!.item.title).toContain('has a time');
    expect(bellText()).not.toMatch(/Lucia/);
    sent.length = 0;
    await GRETA.put(`/interviews/${id}/time`, { revision: 2, scheduledAt: '2031-03-05T15:30:00.000Z' });
    await flush();
    expect(sent[0]!.item.title).toContain('has a new time');
    sent.length = 0;
    expect((await GRETA.put(`/interviews/${id}/time`, { revision: 3, scheduledAt: null })).body.interview.scheduledAt).toBeNull();
    await flush();
    expect(sent.map((s) => s.userId).sort()).toEqual(['u-hugo', 'u-wen']);
    expect(sent[0]!.item.title).toContain('no longer has a time');
  });

  it('a new day asks every seat again; a new hour on the same day keeps the acceptances and tells the seats (ledger C-29, CA-9)', async () => {
    readNotice('u-hugo');
    const id = (await assign()).body.interview.id;
    await GRETA.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: FUTURE });
    expect((await HUGO.post(`/interviews/${id}/answer`, { revision: 2, answer: 'accept' })).status).toBe(200);
    expect((await WEN.post(`/interviews/${id}/answer`, { revision: 3, answer: 'accept' })).status).toBe(200);
    await flush(); sent.length = 0;
    const sameDay = await GRETA.put(`/interviews/${id}/time`, { revision: 4, scheduledAt: '2031-03-04T17:00:00.000Z' });
    expect(sameDay.body).toMatchObject({ reasked: false, interview: { state: 'accepted', revision: 5 } });
    expect((await rowOf(HUGO, id)).bucket).not.toBe('to-accept');
    await flush();
    expect(sent.map((x) => x.userId).sort()).toEqual(['u-hugo', 'u-wen']);
    sent.length = 0;
    const nextDay = await GRETA.put(`/interviews/${id}/time`, { revision: 5, scheduledAt: '2031-03-06T09:00:00.000Z' });
    expect(nextDay.body).toMatchObject({ reasked: true, interview: { state: 'assigned', scheduledAt: '2031-03-06T09:00:00.000Z' } });
    expect((await rowOf(HUGO, id)).bucket).toBe('to-accept');
    expect((await rowOf(WEN, id)).bucket).toBe('to-accept');
    await flush();
    expect(sent.map((x) => x.userId).sort()).toEqual(['u-hugo', 'u-wen']);
    expect(sent[0]!.item.body).toMatch(/Accept it again/);
    expect(bellText()).not.toMatch(/Lucia/);
  });

  it('refuses a past time, an off-minute time and a started round in words; a stale revision is 409; only the recruiter writes', async () => {
    const id = (await assign()).body.interview.id;
    const past = await GRETA.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: '2020-01-01T10:00:00.000Z' });
    expect(past.status).toBe(400);
    expect(past.body.fields[0]).toMatchObject({ path: 'scheduledAt' });
    expect(past.body.fields[0].message).toMatch(/future/);
    expect((await GRETA.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: '2031-03-04T15:30:20.000Z' })).body.fields[0].message).toMatch(/whole minute/);
    expect((await GRETA.put(`/interviews/${id}/time`, { revision: 9, scheduledAt: FUTURE })).status).toBe(409);
    expect((await GRETA.put('/interviews/iv-g9r1y8lp/time', { revision: 1, scheduledAt: FUTURE })).body.fields[0].path).toBe('state');
    expect((await HUGO.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: FUTURE })).status).toBe(403);
    expect((await AMARA.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: FUTURE })).status).toBe(403);
    expect((await GRETA.put('/interviews/iv-nowhere/time', { revision: 1, scheduledAt: FUTURE })).status).toBe(404);
  });
});

describe('double-booking is a warning (ledger row C-17)', () => {
  it('a time that overlaps another round of the lead still saves, and the answer and the read name the clash without the candidate', async () => {
    const id = (await assign()).body.interview.id;
    const other = await rowOf(GRETA, 'iv-m8t3h6ng'); // Hugo leads it, 60 minutes
    const set = await GRETA.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: new Date(Date.parse(other.scheduledAt) + 30 * 60_000).toISOString() });
    expect(set.status).toBe(200);
    expect(set.body.interview.scheduledAt).not.toBeNull();
    expect(set.body.conflicts).toEqual([{ person: { id: 'u-hugo', name: 'Hugo Marchetti' }, interviewId: 'iv-m8t3h6ng', scheduledAt: other.scheduledAt, minutes: 60 }]);
    expect(JSON.stringify(set.body.conflicts)).not.toContain(other.candidate.name);
    expect((await rowOf(GRETA, id)).conflicts).toEqual(set.body.conflicts);
    // Re-seating: Ola leads instead, nobody is booked elsewhere then; the write answers an empty list.
    const moved = await GRETA.put(`/interviews/${id}/panel`, { revision: 2, leadId: 'u-third', panelIds: ['u-wen'] });
    expect(moved.status).toBe(200);
    expect(moved.body.conflicts).toEqual([]);
    // Assigning answers the list too: a new round has no time, so it is always empty.
    expect((await assign({ ...LUCIA, roundId: 'rd-design' })).body.conflicts).toEqual([]);
  });
  it('a time that only touches the other round is no conflict', async () => {
    const id = (await assign()).body.interview.id;
    const other = await rowOf(GRETA, 'iv-m8t3h6ng');
    const set = await GRETA.put(`/interviews/${id}/time`, { revision: 1, scheduledAt: new Date(Date.parse(other.scheduledAt) + 60 * 60_000).toISOString() });
    expect(set.status).toBe(200);
    expect(set.body.conflicts).toEqual([]);
  });
});

describe('a missed round says so (ledger row C-17)', () => {
  afterEach(() => resetInterviewsClock());
  it('reads missed once its window has passed by the tenant\'s clock, keeps its state, and can still be marked as not held', async () => {
    const before = await rowOf(GRETA, 'iv-k1p5w8ra'); // ready, ten minutes, tomorrow
    expect(before).toMatchObject({ state: 'ready', missed: false });
    expect(((await GRETA.get('/candidates')).body.items as Array<{ nextInterview: { id: string } | null }>).map((r) => r.nextInterview?.id)).toContain('iv-k1p5w8ra');
    const end = Date.parse(before.scheduledAt) + before.round.minutes * 60_000;
    expect(setInterviewsClockOffset(end - Date.now() - 60_000, true)).toBe(true);
    expect((await rowOf(GRETA, 'iv-k1p5w8ra')).missed).toBe(false);
    setInterviewsClockOffset(end - Date.now() + 60_000, true);
    const after = await rowOf(GRETA, 'iv-k1p5w8ra');
    expect(after).toMatchObject({ state: 'ready', missed: true, revision: before.revision });
    const listed = (await GRETA.get('/interviews')).body.items.find((r: { id: string }) => r.id === 'iv-k1p5w8ra');
    expect(listed.missed).toBe(true);
    // Not the candidate's "next interview" any more (the Candidates list): the Missed label on Upcoming and the profile says it.
    const nextIds = async () => ((await GRETA.get('/candidates')).body.items as Array<{ nextInterview: { id: string } | null }>).map((r) => r.nextInterview?.id);
    expect(await nextIds()).not.toContain('iv-k1p5w8ra');
    const notHeld = await GRETA.post('/interviews/iv-k1p5w8ra/not-held', { revision: after.revision, reason: 'did_not_take_place' });
    expect(notHeld.status).toBe(200);
    expect((await rowOf(GRETA, 'iv-k1p5w8ra'))).toMatchObject({ state: 'cancelled', missed: false });
  });
});

describe('the bell is shown only while the role is held', () => {
  it('an interviews bell reaches its audience\'s holders, and nobody who lost the role', async () => {
    const bell = { payload: { tenant: 'interviews', audience: 'interviewer' } };
    expect(await admitTenantNotification('u-hugo', bell)).toBe(true);
    expect(await admitTenantNotification('u-greta', bell)).toBe(false);
    expect(await admitTenantNotification('u-priya', bell)).toBe(false);
    (getUser as jest.Mock).mockImplementation(async (id: string) => (id === 'u-hugo' ? u('u-hugo', 'Hugo Marchetti', { orgiq: ['member'] }) : null));
    expect(await admitTenantNotification('u-hugo', bell)).toBe(false);
    expect(await admitTenantNotification('u-greta', { payload: { tenant: 'interviews', audience: 'recruiter' } })).toBe(false);
  });
});

describe('the panel\'s notice at Accept (decision 5)', () => {
  const noticeRows = (userId: string) => interviewPanelNoticesFixture.rows().filter((r) => r.userId === userId);

  it('the lead who has not read the current notice is asked for it, and nothing changes', async () => {
    const res = await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' });
    expect(res.status).toBe(409);
    expect(res.body.needsNotice).toMatchObject({ version: CONSENT_NOTICE.version, title: CONSENT_NOTICE.title, text: CONSENT_NOTICE.paragraphs.join('\n\n') });
    expect(res.body.needsNotice.panelLine).toMatch(/applies to you too/);
    expect(await rowOf(GRETA, 'iv-h4m7c3vu')).toMatchObject({ state: 'assigned', revision: 1 });
    await flush();
    expect(sent).toEqual([]);
  });

  it('the lead acknowledges the current version, then accepts; once per version, the first time kept', async () => {
    const ack = await HUGO.post('/interviews/iv-h4m7c3vu/panel-notice', { version: CONSENT_NOTICE.version });
    expect(ack.status).toBe(201);
    expect(ack.body.acknowledgement.version).toBe(CONSENT_NOTICE.version);
    const again = await HUGO.post('/interviews/iv-h4m7c3vu/panel-notice', { version: CONSENT_NOTICE.version });
    expect(again.status).toBe(200);
    expect(again.body.acknowledgement.at).toBe(ack.body.acknowledgement.at);
    expect(noticeRows('u-hugo').map((r) => [r.noticeVersion, r.interviewId])).toEqual([['2026-11-02.1', 'iv-d7q4n9xe'], [CONSENT_NOTICE.version, 'iv-h4m7c3vu']]);
    const res = await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' });
    expect(res.status).toBe(200);
    expect(res.body.interview).toMatchObject({ state: 'accepted', myAnswer: 'accepted' });
  });

  it('a panel member: refused without it, accepted with it; Wen, who read the current one in the seed, goes straight through', async () => {
    const id = (await assign({ ...LUCIA, leadId: 'u-wen', panelIds: ['u-hugo'] })).body.interview.id;
    const refused = await HUGO.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' });
    expect(refused.status).toBe(409);
    expect(refused.body.needsNotice.version).toBe(CONSENT_NOTICE.version);
    expect((await WEN.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' })).status).toBe(200);
    expect((await HUGO.post(`/interviews/${id}/panel-notice`, { version: CONSENT_NOTICE.version })).status).toBe(201);
    const res = await HUGO.post(`/interviews/${id}/answer`, { revision: 2, answer: 'accept' });
    expect(res.status).toBe(200);
    expect((await rowOf(GRETA, id)).panel).toEqual([expect.objectContaining({ id: 'u-hugo' })]);
  });

  it('a stale version is refused with the current notice; a missing one is a 400; neither keeps a row', async () => {
    const stale = await HUGO.post('/interviews/iv-h4m7c3vu/panel-notice', { version: '2026-11-02.1' });
    expect(stale.status).toBe(409);
    expect(stale.body.needsNotice.version).toBe(CONSENT_NOTICE.version);
    expect((await HUGO.post('/interviews/iv-h4m7c3vu/panel-notice', {})).status).toBe(400);
    expect(noticeRows('u-hugo')).toHaveLength(1);
    expect((await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'accept' })).status).toBe(409);
  });

  it('declining never needs the notice', async () => {
    const res = await HUGO.post('/interviews/iv-h4m7c3vu/answer', { revision: 1, answer: 'decline', reason: 'On leave that whole week.' });
    expect(res.status).toBe(200);
    expect(res.body.interview).toMatchObject({ state: 'declined' });
  });

  it('someone else\'s acknowledgement does not count, and the body names nobody', async () => {
    // Wen posts naming Hugo: it is kept for Wen (who holds a seat on this round), never for Hugo.
    const id = (await assign()).body.interview.id;
    expect((await WEN.post(`/interviews/${id}/panel-notice`, { version: CONSENT_NOTICE.version, userId: 'u-hugo' })).status).toBe(200);
    expect(noticeRows('u-hugo').map((r) => r.noticeVersion)).toEqual(['2026-11-02.1']);
    expect((await HUGO.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' })).status).toBe(409);
  });

  it('the recruiter and the hiring manager cannot post one; a stranger finds nothing; a seatless admin is refused', async () => {
    const body = { version: CONSENT_NOTICE.version, userId: 'u-hugo' };
    expect((await GRETA.post('/interviews/iv-h4m7c3vu/panel-notice', body)).status).toBe(403);
    expect((await AMARA.post('/interviews/iv-h4m7c3vu/panel-notice', body)).status).toBe(403);
    expect((await WEN.post('/interviews/iv-h4m7c3vu/panel-notice', body)).status).toBe(404);
    expect((await who('u-third').post('/interviews/iv-h4m7c3vu/panel-notice', body)).status).toBe(404);
    expect((await who('u-operator', 'interviews', 'admin').post('/interviews/iv-h4m7c3vu/panel-notice', body)).status).toBe(403);
    expect(noticeRows('u-hugo')).toHaveLength(1);
    expect(noticeRows('u-greta').length + noticeRows('u-amara').length + noticeRows('u-operator').length).toBe(0);
  });

  it('rounds accepted under an earlier version stay accepted', async () => {
    // Hugo accepted iv-m8t3h6ng and sits on iv-n5z9f2cq's panel under the earlier notice.
    expect((await rowOf(HUGO, 'iv-m8t3h6ng')).myAnswer).toBe('accepted');
    expect((await rowOf(HUGO, 'iv-n5z9f2cq')).myAnswer).toBe('accepted');
  });
});

describe('the panel\'s notice asked again after it changes (row I6.4; F2)', () => {
  const read = (as: ReturnType<typeof who>) => as.get('/interviews/panel-notice');

  it('a seat accepted under an earlier version reads stale, with its pending rounds; acknowledging clears it and changes no seat', async () => {
    const res = await read(HUGO);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      notice: { version: CONSENT_NOTICE.version, title: CONSENT_NOTICE.title, text: CONSENT_NOTICE.paragraphs.join('\n\n'), panelLine: expect.stringMatching(/applies to you too/) },
      acknowledged: false, pendingRounds: 4, roundId: 'iv-s4e8u2zk',
    });
    expect((await HUGO.post(`/interviews/${res.body.roundId}/panel-notice`, { version: CONSENT_NOTICE.version })).status).toBe(201);
    expect((await read(HUGO)).body).toMatchObject({ acknowledged: true, pendingRounds: 4 });
    expect((await rowOf(HUGO, 'iv-m8t3h6ng')).myAnswer).toBe('accepted');
    expect((await rowOf(HUGO, 'iv-k1p5w8ra')).state).toBe('ready');
  });

  it('acknowledged: reads so, with the rounds still counted', async () => {
    expect((await read(WEN)).body).toMatchObject({ acknowledged: true, pendingRounds: 3, roundId: 'iv-s4e8u2zk' });
  });

  it('no pending rounds: zero and no round, whatever was acknowledged', async () => {
    for (const r of interviewsFixture.rows()) if (['ready', 'accepted', 'assigned', 'live'].includes(r.state) && (r.leadId === 'u-hugo' || r.panelIds.includes('u-hugo'))) r.state = 'ended';
    expect((await read(HUGO)).body).toMatchObject({ acknowledged: false, pendingRounds: 0, roundId: null });
  });

  it('is never read as an interview id, and only an interviewer may ask', async () => {
    // The `/interviews/:id` read would answer 404 "no interview here" for the id `panel-notice`.
    expect((await read(HUGO)).body.notice).toBeDefined();
    for (const as of [GRETA, AMARA]) expect((await read(as)).status).toBe(403);
  });
});

// Hardening (H1, O-014 and O-019).
describe('two writers and a caller with no interviews role', () => {
  it('two recruiters assigning the same round at the same moment leave one round for it (O-014)', async () => {
    const second = who('u-greta');
    const both = await Promise.all([assign(), second.post('/interviews', LUCIA)]);
    const statuses = both.map((r) => r.status).sort();
    const lucia = (await GRETA.get('/interviews')).body.items.filter((i: { candidate: { id: string }; round: { id: string } }) => i.candidate.id === 'cand-88j9dpte' && i.round.id === 'rd-coding');
    // Whatever the two answers, the candidate must not end with the same round twice.
    expect({ statuses, rounds: lucia.length }).toEqual({ statuses: [201, 400], rounds: 1 });
  });

  it('an admin whose grants hold nothing in this tenant may assign, break-glass, and is not told about their own write (O-019)', async () => {
    const root = who('u-root', 'orgiq', 'admin');
    const res = await root.post('/interviews', LUCIA);
    expect(res.status).toBe(201);
    await flush();
    expect(sent.map((s) => s.userId).sort()).toEqual(['u-hugo', 'u-wen']);
    // The same person with a role that holds no assign action is refused with the action named.
    const manager = await who('u-root', 'orgiq', 'org-leader').post('/interviews', { ...LUCIA, roundId: 'rd-design' });
    expect(manager.status).toBe(403);
  });
});

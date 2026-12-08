// Ledger row C-7: a seat follows every role a person holds in the interviews tenant (lib/interviews/seat.ts). The
// routes are mounted as index.ts mounts the tenant, with ConductInterview decided from the REAL Cedar seeds.
//
//   hiring manager + interviewer  seated on another manager's opening: answers and reads that round as its
//                                 interviewer, sees it on My interviews, and reads nothing else of that opening
//                                 (the candidate, the debrief, the stage decision stay out of reach); seated on
//                                 their own opening: answers it; not seated: refused as before
//   recruiter + interviewer       answers the seat they hold; refused on a round they do not sit on; still assigns
//   hiring manager only           never in the assign form's list, so never seated
//   recruiter only, interviewer   unchanged
//   the blind rule (C-15)         a recruiter or hiring manager seated on a round of an application reads none of the
//                                 other interviewers' scorecards on it until their own is in; seated nowhere, all of them
//   GET /interviews/panel-notice  answered for a seated recruiter or hiring manager, refused to one with no seat grant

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
import { isAllowed, requireAction, requireTenant, seatRoleFor } from '../../lib/authz.js';
import { ledRoundOfCall, markCallLead } from '../../lib/interviews/seat.js';
import { interviewLobbyName } from '../../lib/interviews/lobby.js';
import { getUser, listUsers, type UserInfo } from '../../providers/identity.js';
import { setNotificationSink } from '../../lib/social-notify.js';
import { interviewsFlagGate, interviewsRouter } from '../interviews.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { interviewPanelNoticesFixture } from '../../mock/interviews-panel-notices.js';
import { interviewScorecardsFixture, interviewsFixture } from '../../mock/interviews.js';
import { blindScorecards } from '../../lib/interviews/scope.js';
import { CONSENT_NOTICE } from '../../lib/interviews/consent/notice.js';
import type { Session } from '../../lib/session.js';

const u = (id: string, displayName: string, grants: Record<string, string[]>): UserInfo =>
  ({ id, displayName, email: null, personId: null, epoch: 0, grants });
const USERS: UserInfo[] = [
  u('u-greta', 'Greta Lindqvist', { interviews: ['recruiter'] }),
  u('u-hugo', 'Hugo Marchetti', { interviews: ['interviewer'] }),
  u('u-wen', 'Wen Zhao', { interviews: ['interviewer'] }),
  // Hiring manager of op-backend and op-em, who also interviews.
  u('u-amara', 'Amara Okafor', { interviews: ['hiring-manager', 'interviewer'] }),
  u('u-rex', 'Rex Adeyemi', { interviews: ['recruiter', 'interviewer'] }),
  u('u-dana', 'Dana Reyes', { interviews: ['hiring-manager'] }),
];

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const id = String(req.headers['x-user'] ?? '');
  const me = USERS.find((x) => x.id === id);
  if (me) req.session = { sub: id, tenant: 'interviews', role: String(req.headers['x-role'] ?? me.grants['interviews']![0]), grants: me.grants, iat: 0, epoch: 0 } as Session;
  next();
});
app.use('/api/interviews', requireTenant('interviews'), interviewsFlagGate, interviewsRouter);
app.use(errorHandler);

const API = '/api/interviews';
const who = (id: string, role?: string) => {
  const set = (r: ReturnType<ReturnType<typeof request>['get']>) => { r.set('x-user', id); return role ? r.set('x-role', role) : r; };
  return {
    get: (p: string) => set(request(app).get(`${API}${p}`)),
    post: (p: string, body: unknown) => set(request(app).post(`${API}${p}`)).send(body as object),
  };
};
const GRETA = who('u-greta');
const AMARA = who('u-amara', 'hiring-manager');
const REX = who('u-rex', 'recruiter');

const readNotice = (userId: string) => interviewPanelNoticesFixture.rows().push({ userId, noticeVersion: CONSENT_NOTICE.version, acknowledgedAt: new Date().toISOString(), interviewId: 'iv-h4m7c3vu' });
/** A new round, assigned by the recruiter; its id. */
const assign = async (applicationId: string, leadId: string, panelIds: string[] = []) => {
  const res = await GRETA.post('/interviews', { applicationId, roundId: 'rd-coding', leadId, panelIds });
  expect(res.status).toBe(201);
  return String(res.body.interview.id);
};
const accept = (as: ReturnType<typeof who>, id: string) => as.post(`/interviews/${id}/answer`, { revision: 1, answer: 'accept' });

beforeEach(() => {
  (listUsers as jest.Mock).mockResolvedValue(USERS);
  (getUser as jest.Mock).mockImplementation(async (id: string) => USERS.find((x) => x.id === id) ?? null);
  delete process.env['INTERVIEWS_ENABLED'];
  fixtureRegistry.resetAll('default');
  setNotificationSink({ notifyUser: async () => undefined });
  readNotice('u-amara');
  readNotice('u-rex');
});
afterAll(() => setNotificationSink(null));

describe('who may be seated', () => {
  it('the assign form lists everyone who holds interviewer, whatever else they hold; a hiring manager who does not is never seated', async () => {
    const ids = (await GRETA.get('/interviewers')).body.items.map((p: { id: string }) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['u-hugo', 'u-wen', 'u-amara', 'u-rex']));
    expect(ids).not.toContain('u-dana');
    const res = await GRETA.post('/interviews', { applicationId: 'app-ddk4nvfg', roundId: 'rd-coding', leadId: 'u-dana', panelIds: [] });
    expect(res.status).toBe(400);
  });
});

describe('a hiring manager who also interviews', () => {
  it('seated on another opening\'s round: lists it on My interviews, reads it as its interviewer and accepts it, without a role switch', async () => {
    const id = await assign('app-ddk4nvfg', 'u-amara'); // op-ios: no hiring manager of hers
    const mine = (await AMARA.get('/interviews')).body.items.find((r: { id: string }) => r.id === id);
    expect(mine).toMatchObject({ seat: 'lead', myAnswer: 'to-answer' });
    const read = await AMARA.get(`/interviews/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.interview).toMatchObject({ seat: 'lead', declines: [] });
    expect((await accept(AMARA, id)).status).toBe(200);
  });

  it('seated on another opening\'s round: reads nothing else of that opening, and decides nothing there', async () => {
    await assign('app-ddk4nvfg', 'u-amara');
    expect((await AMARA.get('/candidates/cand-6smu3v2v')).status).toBe(404);
    expect((await AMARA.get('/candidates/cand-6smu3v2v/debrief')).status).toBe(404);
    expect((await AMARA.post('/applications/app-ddk4nvfg/stage', { decision: 'reject', reason: 'No.', basedOn: 2 })).status).toBe(404);
    // The other rounds of the opening stay out of reach.
    expect((await AMARA.get('/interviews/iv-c3k8w2ma')).status).toBe(404);
  });

  it('seated on a round of her own opening: accepts it as she is', async () => {
    const id = await assign('app-g393z287', 'u-amara'); // op-backend: hers
    expect((await accept(AMARA, id)).status).toBe(200);
  });

  it('not seated: a round of her own opening still refuses her the interviewer\'s action', async () => {
    expect((await accept(AMARA, 'iv-h4m7c3vu')).status).toBe(403);
  });

  it('the same person working as an interviewer reads the seat as before', async () => {
    const id = await assign('app-ddk4nvfg', 'u-amara');
    expect((await accept(who('u-amara', 'interviewer'), id)).status).toBe(200);
  });
});

describe('a recruiter who also interviews', () => {
  it('accepts the seat they hold, is refused on one they do not, and still assigns', async () => {
    const id = await assign('app-ddk4nvfg', 'u-rex');
    expect((await accept(REX, id)).status).toBe(200);
    expect((await accept(REX, 'iv-h4m7c3vu')).status).toBe(403);
    expect((await REX.post('/interviews', { applicationId: 'app-5xecwhnp', roundId: 'rd-leadership', leadId: 'u-wen', panelIds: [] })).status).toBe(201);
  });
});

describe('one role only: unchanged', () => {
  it('a recruiter and a hiring manager without the interviewer grant are refused a seat\'s action; an interviewer answers their own', async () => {
    expect((await accept(GRETA, 'iv-h4m7c3vu')).status).toBe(403);
    expect((await accept(who('u-dana'), 'iv-h4m7c3vu')).status).toBe(403);
    readNotice('u-hugo');
    expect((await accept(who('u-hugo'), 'iv-h4m7c3vu')).status).toBe(200);
  });
});

describe('the seat action in authz', () => {
  const amara = { sub: 'u-amara', tenant: 'interviews', role: 'hiring-manager', grants: { interviews: ['hiring-manager', 'interviewer'] } };
  it('is asked again as interviewer only on a request about a seat the person holds', async () => {
    expect(seatRoleFor(amara, 'ConductInterview')).toBeNull();
    expect(seatRoleFor({ ...amara, seatedOn: 'iv-x' }, 'ConductInterview')).toBe('interviewer');
    expect(await isAllowed(amara, 'ConductInterview')).toBe(false);
    expect(await isAllowed({ ...amara, seatedOn: 'iv-x' }, 'ConductInterview')).toBe(true);
  });
  it('never for another action, another tenant, or a grant the person does not hold', async () => {
    const seated = { ...amara, seatedOn: 'iv-x' };
    expect(seatRoleFor(seated, 'DecideCandidate')).toBeNull();
    expect(await isAllowed(seated, 'AssignInterviews')).toBe(false);
    expect(seatRoleFor({ ...seated, tenant: 'orgiq' }, 'ConductInterview')).toBeNull();
    expect(seatRoleFor({ ...seated, grants: { interviews: ['hiring-manager'] } }, 'ConductInterview')).toBeNull();
  });
});

/** Seat `person` on a new, accepted round of app-vfzc2x6g (op-backend, Amara's; Hugo and Wen have scored rounds of it). */
const seatOnScoredApplication = (person: string, seat: 'lead' | 'panel' = 'panel') => {
  const base = interviewsFixture.rows().find((i) => i.id === 'iv-d7q4n9xe')!;
  interviewsFixture.rows().push({
    ...base, id: 'iv-seat-c7', state: 'accepted', leadId: seat === 'lead' ? person : 'u-wen', panelIds: seat === 'panel' ? [person] : [],
    acceptances: [{ userId: person, seat, at: '2026-12-01T09:00:00.000Z' }] as typeof base.acceptances,
  });
};
const cardsOn = async (as: ReturnType<typeof who>, id: string): Promise<string[]> => {
  const res = await as.get(`/interviews/${id}`);
  expect(res.status).toBe(200);
  return (res.body.interview.scorecards as Array<{ interviewerId?: string; author?: { id: string } }>).map((c) => c.interviewerId ?? c.author?.id ?? '?');
};

describe('the blind rule follows the seat, whatever the role (decision C-15)', () => {
  it('a recruiter seated on a round of the application reads none of the others\' scorecards on it; unseated, all of them', async () => {
    expect((await cardsOn(REX, 'iv-d7q4n9xe')).length).toBeGreaterThan(0);
    seatOnScoredApplication('u-rex');
    expect(await cardsOn(REX, 'iv-d7q4n9xe')).toEqual([]);
    expect(await cardsOn(REX, 'iv-f2b6t5zh')).toEqual([]);
    // The recruiter who is not seated still reads every one.
    expect((await cardsOn(GRETA, 'iv-d7q4n9xe')).length).toBeGreaterThan(0);
  });

  it('a hiring manager seated on a round of her own opening reads none of the others\' scorecards on it', async () => {
    expect((await cardsOn(AMARA, 'iv-d7q4n9xe')).length).toBeGreaterThan(0);
    seatOnScoredApplication('u-amara', 'lead');
    expect(await cardsOn(AMARA, 'iv-d7q4n9xe')).toEqual([]);
  });

  it('once their own scorecard is in for every round they sit on, the others\' show again', () => {
    seatOnScoredApplication('u-rex');
    const world = { interviews: interviewsFixture.rows(), scorecards: interviewScorecardsFixture.rows() };
    const others = world.scorecards.filter((s) => s.interviewId === 'iv-d7q4n9xe');
    expect(blindScorecards(world, 'u-rex', world.scorecards).filter((s) => s.interviewId === 'iv-d7q4n9xe')).toEqual([]);
    const own = { ...others[0]!, id: 'sc-rex', interviewId: 'iv-seat-c7', interviewerId: 'u-rex' };
    const after = { ...world, scorecards: [...world.scorecards, own] };
    expect(blindScorecards(after, 'u-rex', after.scorecards)).toEqual(after.scorecards);
    // Someone seated nowhere on it reads them unchanged.
    expect(blindScorecards(world, 'u-greta', world.scorecards)).toEqual(world.scorecards);
  });
});

describe('GET /interviews/panel-notice for a seated person of another role', () => {
  it('answers a recruiter or hiring manager who holds interviewer, with their accepted seats; refuses one who does not', async () => {
    seatOnScoredApplication('u-rex');
    const rex = await REX.get('/interviews/panel-notice');
    expect(rex.status).toBe(200);
    expect(rex.body).toMatchObject({ pendingRounds: 1, roundId: 'iv-seat-c7' });
    expect((await AMARA.get('/interviews/panel-notice')).status).toBe(200);
    expect((await GRETA.get('/interviews/panel-notice')).status).toBe(403);
  });
});

describe('inviting Milo follows the lead seat, not the role (ledger C-7)', () => {
  const sessionOf = (id: string, role: string): Session => ({ sub: id, tenant: 'interviews', role, grants: USERS.find((x) => x.id === id)!.grants, iat: 0, epoch: 0 } as Session);
  const callApp = (role: string, id: string) => {
    const a = express();
    a.use((req, _res, next) => { req.session = sessionOf(id, role); next(); });
    a.post('/api/calls/:callId/assistant/invite', markCallLead(async (callId) => (callId === 'call-1' ? interviewLobbyName(roundId) : callId === 'call-2' ? interviewLobbyName('iv-h4m7c3vu') : 'orgiq:work:x')),
      requireAction('InviteMeetingAssistant'), (req, res) => { res.json({ seatedOn: req.session?.seatedOn ?? null }); });
    return a;
  };
  let roundId = '';
  let n = 0;
  /** A round of op-backend with this lead and panel, as the assign form would leave it; its id. */
  const seat = (leadId: string, panelIds: string[] = []): string => {
    const base = interviewsFixture.rows().find((i) => i.id === 'iv-d7q4n9xe')!;
    const id = `iv-milo-c7-${++n}`;
    interviewsFixture.rows().push({ ...base, id, state: 'accepted', leadId, panelIds });
    return id;
  };

  it('a hiring manager leading the round passes InviteMeetingAssistant on its call, and on no other call', async () => {
    roundId = seat('u-amara');
    expect(await ledRoundOfCall(sessionOf('u-amara', 'hiring-manager'), interviewLobbyName(roundId))).toBe(roundId);
    const ok = await request(callApp('hiring-manager', 'u-amara')).post('/api/calls/call-1/assistant/invite');
    expect([ok.status, ok.body.seatedOn]).toEqual([200, roundId]);
    // Another round's call, and a call that is not an interview's: the role decides, and it has no invite.
    expect((await request(callApp('hiring-manager', 'u-amara')).post('/api/calls/call-2/assistant/invite')).status).toBe(403);
    expect((await request(callApp('hiring-manager', 'u-amara')).post('/api/calls/call-3/assistant/invite')).status).toBe(403);
  });

  it('a recruiter who interviews and leads passes too; seated on the panel, or without the interviewer grant, they do not', async () => {
    roundId = seat('u-rex');
    expect((await request(callApp('recruiter', 'u-rex')).post('/api/calls/call-1/assistant/invite')).status).toBe(200);
    roundId = seat('u-wen', ['u-rex']);
    expect(await ledRoundOfCall(sessionOf('u-rex', 'recruiter'), interviewLobbyName(roundId))).toBeNull();
    expect((await request(callApp('recruiter', 'u-rex')).post('/api/calls/call-1/assistant/invite')).status).toBe(403);
    roundId = seat('u-dana');
    expect(await ledRoundOfCall(sessionOf('u-dana', 'hiring-manager'), interviewLobbyName(roundId))).toBeNull();
  });
});

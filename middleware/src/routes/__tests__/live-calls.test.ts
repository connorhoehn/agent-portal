// A conversation's live call for its readers (ledger S-4, audit CM-51, CM-52)
// GET /api/calls/live answers who is in the call to anyone who may read the
// conversation, by the conversation's own read rule; a non-reader is refused and
// another tenant's lobby does not exist. The mock's seeded live huddle reads as
// live.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } } }));
jest.mock('../../providers/identity.js', () => ({ getUser: jest.fn(), listUsers: jest.fn(async () => []) }));
jest.mock('../../lib/authz.js', () => ({
  resolveSession: (req: { session?: unknown }) => req.session,
  requireSession: () => (req: { session?: unknown }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => (req.session ? next() : res.status(401).json({ error: 'no' })),
  isAllowed: jest.fn(),
}));
jest.mock('../../lib/page-resources.js', () => ({ pageResourceVisible: jest.fn(async () => true) }));
jest.mock('../../lib/gateway/authority.js', () => ({
  ...jest.requireActual('../../lib/gateway/authority.js'),
  admitSocialConversation: jest.fn(async (userId: string, conversation: string) => conversation === 'social:ch:general' && ['lena', 'mira', 'sana'].includes(userId)),
}));

const assistantRecords = new Map<string, { state: string }>();
let assistantOn = false;
jest.mock('../../lib/meeting-assistant/index.js', () => ({
  meetingAssistantEnabled: () => assistantOn,
  assistantStore: () => ({ get: async (callId: string) => assistantRecords.get(callId) ?? null }),
}));
import express from 'express';
import request from '../../test-support/http.js';
import { pageCallsRouter } from '../page-calls.js';
import { errorHandler } from '../../lib/async-handler.js';
import { getUser, listUsers, type UserInfo } from '../../providers/identity.js';
import { isAllowed } from '../../lib/authz.js';
import { socialCallLogFixture, type SocialCallLogRow } from '../../mock/social-platform.js';
import { occupancyRunning, setLiveCallSource } from '../../lib/live-calls.js';
import type { Session } from '../../lib/session.js';

const POLICY: Record<string, string[]> = { assessor: ['ViewAssessment'], 'assessment-reader': [], sme: [], participant: ['ViewSocial'] };
let users: Map<string, UserInfo>;
const user = (id: string, grants: Record<string, string[]>): UserInfo => ({ id, displayName: id.toUpperCase(), email: null, personId: null, epoch: 1, grants });
const sessionFor = (sub: string, tenant: string, role: string): Session => ({ sub, tenant, role, epoch: 1, iat: 1, grants: structuredClone(users.get(sub)?.grants ?? {}) }) as Session;

const app = express();
app.use((req, _res, next) => {
  const raw = req.headers['x-as'];
  if (typeof raw === 'string') { const [sub, tenant, role] = raw.split('/'); req.session = sessionFor(sub!, tenant!, role!); }
  next();
});
app.use('/api/calls', pageCallsRouter);
app.use(errorHandler);

const TEAM = 'assessment:team:TEAM-001';
const GENERAL = 'social:ch:general';
const live = (as: string, ...lobbies: string[]) => request(app).get('/api/calls/live').query(lobbies.map((l) => `lobby=${encodeURIComponent(l)}`).join('&')).set('x-as', as);
const seeded = (userId: string): SocialCallLogRow => ({ userId, callId: 'mock-call-live-general', direction: 'joined', callerId: 'mira', targetUserIds: [], lobbyName: GENERAL,
  audioOnly: false, outcome: 'answered', startedAt: '2026-11-30T10:00:00.000Z', answeredAt: '2026-11-30T10:00:00.000Z', updatedAt: '2026-11-30T10:00:00.000Z' });

beforeEach(() => {
  users = new Map([
    ['ana', user('ana', { assessment: ['assessor'] })],
    ['bo', user('bo', { assessment: ['assessor'] })],
    ['rae', user('rae', { assessment: ['assessment-reader'] })],
    ['olu', user('olu', { orgiq: ['sme'] })],
    ['sana', user('sana', { social: ['participant'] })],
    ['kai', user('kai', { social: ['participant'] })],
  ]);
  jest.mocked(getUser).mockImplementation(async (id) => structuredClone(users.get(id) ?? null));
  jest.mocked(listUsers).mockImplementation(async () => [...users.values()]);
  jest.mocked(isAllowed).mockImplementation(async (p, action) => (POLICY[p.role] ?? []).includes(action));
  setLiveCallSource(async (lobby) => lobby === TEAM
    ? { active: true, callId: 'call-team', participantUserIds: ['ana', 'bo'], startedAt: '2026-11-30T10:00:00.000Z' }
    : { active: false, callId: null, participantUserIds: [], startedAt: null });
  socialCallLogFixture.rows().splice(0, socialCallLogFixture.rows().length, seeded('mira'), seeded('lena'));
});
afterAll(() => setLiveCallSource(null));

describe('GET /api/calls/live', () => {
  it('a reader of the conversation who is not in the call sees it is live, with who is in it', async () => {
    users.set('cy', user('cy', { assessment: ['assessor'] }));
    const res = await live('cy/assessment/assessor', TEAM);
    expect(res.status).toBe(200);
    expect(res.body.calls).toEqual([expect.objectContaining({ lobbyName: TEAM, callId: 'call-team', source: 'gateway',
      participants: [{ userId: 'ana', displayName: 'ANA' }, { userId: 'bo', displayName: 'BO' }] })]);
  });

  it('S-6: a reader outside the call is told Milo is in it (listening, invited or paused), never when Milo has left or is off', async () => {
    users.set('cy', user('cy', { assessment: ['assessor'] }));
    const milo = async () => (await live('cy/assessment/assessor', TEAM)).body.calls[0].assistant;
    try {
      assistantOn = true;
      expect(await milo()).toBeNull();
      for (const [state, told] of [['listening', 'listening'], ['invited', 'listening'], ['paused', 'paused']] as const) {
        assistantRecords.set('call-team', { state });
        expect(await milo()).toEqual({ state: told });
      }
      assistantRecords.set('call-team', { state: 'left' });
      expect(await milo()).toBeNull();
      assistantRecords.set('call-team', { state: 'listening' });
      assistantOn = false;
      expect(await milo()).toBeNull();
    } finally { assistantOn = false; assistantRecords.clear(); }
  });

  it('a same-tenant caller who may not read the conversation is refused', async () => {
    expect((await live('rae/assessment/assessment-reader', TEAM)).status).toBe(403);
  });

  it('another tenant\'s lobby does not exist from here', async () => {
    expect((await live('olu/orgiq/sme', TEAM)).status).toBe(404);
    expect((await live('ana/assessment/assessor', GENERAL)).status).toBe(404);
  });

  it('several lobbies drop the ones the caller may not read', async () => {
    const res = await live('ana/assessment/assessor', TEAM, GENERAL, 'orgiq:initiative:p-1');
    expect(res.status).toBe(200);
    expect(res.body.calls.map((c: { lobbyName: string }) => c.lobbyName)).toEqual([TEAM]);
  });

  it('the mock\'s seeded live huddle reads as live to a channel member who is not in it; a non-member is refused', async () => {
    const res = await live('sana/social/participant', GENERAL);
    expect(res.status).toBe(200);
    expect(res.body.calls).toEqual([expect.objectContaining({ callId: 'mock-call-live-general', source: 'seeded', participantUserIds: ['mira', 'lena'] })]);
    expect((await live('kai/social/participant', GENERAL)).status).toBe(403);
  });

  it('scope=tenant lists the live calls in the active tenant the caller may read', async () => {
    const member = await request(app).get('/api/calls/live?scope=tenant').set('x-as', 'sana/social/participant');
    expect(member.body.calls.map((c: { callId: string }) => c.callId)).toEqual(['mock-call-live-general']);
    const outsider = await request(app).get('/api/calls/live?scope=tenant').set('x-as', 'kai/social/participant');
    expect(outsider.body.calls).toEqual([]);
  });

  it('a lobby is required', async () => {
    expect((await request(app).get('/api/calls/live').set('x-as', 'ana/assessment/assessor')).status).toBe(400);
  });
});

describe('which calls are running for everyone else', () => {
  const occ = (people: string[], pageHuddle?: boolean) => ({ active: true, callId: 'c1', participantUserIds: people, startedAt: null, ...(pageHuddle ? { pageHuddle } : {}) });
  it('a page huddle with one person in it is running', () => {
    expect(occupancyRunning(occ(['ana'], true))).toBe(true);
  });
  it('a rung call with anyone in it is running (the library closes it at one seat, realtime-modules 0.157)', () => {
    expect(occupancyRunning(occ(['ana']))).toBe(true);
    expect(occupancyRunning(occ(['ana', 'bo']))).toBe(true);
    expect(occupancyRunning({ active: true, callId: 'c1', participantUserIds: [], startedAt: null })).toBe(false);
  });
  it('an inactive lobby is not running', () => {
    expect(occupancyRunning({ active: false, callId: null, participantUserIds: [], startedAt: null })).toBe(false);
    expect(occupancyRunning(null)).toBe(false);
  });
});

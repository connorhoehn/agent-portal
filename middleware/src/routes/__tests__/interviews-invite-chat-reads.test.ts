// The candidate's read position in their interview's call chat (routes/interview-invite-chat-reads.ts), mounted as
// index.ts mounts the guest's door, with ConductInterview decided from the REAL seeds/roles/*/*.cedar files and the real
// guest cookie (exchange). The call runtime is a stand-in that names the call's lobby and who is seated in it.
//
//   GET/PUT /api/interview-invite/calls/:callId/chat/reads
//     the admitted guest of the live interview whose call this is, seated in it now; the subject is the guest's own.
//     Anyone else (no cookie, a guest not admitted, a guest not seated, another interview's call) is refused.
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { policyStoreId: undefined, sessionSigningSecretArn: '', cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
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
jest.mock('../../providers/identity.js', () => ({ ...jest.requireActual('../../providers/identity.js'), listUsers: jest.fn(), getUser: jest.fn() }));
process.env['SESSION_SIGNING_KEY_DEV'] = 'interviews-chat-reads-test-key';

import express from 'express';
import cookieParser from 'cookie-parser';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requireTenant } from '../../lib/authz.js';
import { GUEST_COOKIE_NAME, sessionMiddleware, type Session } from '../../lib/session.js';
import { getUser, listUsers, type UserInfo } from '../../providers/identity.js';
import { interviewsFlagGate, interviewsRouter } from '../interviews.js';
import { interviewInviteRouter, resetInviteThrottle } from '../interview-invite.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { interviewInvitesFixture } from '../../mock/interviews-invites.js';
import { interviewsFixture } from '../../mock/interviews.js';
import { setCallChatRuntime, type CallChatRuntime } from '../../lib/call-chat.js';
import { createMemorySocialChatBackend, setSocialChatBackend } from '../../lib/social-chat.js';

const USERS: UserInfo[] = [
  { id: 'u-greta', displayName: 'Greta Lindqvist', email: null, personId: null, epoch: 0, grants: { interviews: ['recruiter'] } },
];
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(sessionMiddleware());
app.use((req, _res, next) => {
  const me = USERS.find((x) => x.id === String(req.headers['x-user'] ?? ''));
  if (me) {
    req.session = { sub: me.id, name: me.displayName, tenant: 'interviews', role: 'recruiter', grants: me.grants, iat: 0, epoch: 0 } as Session;
    req.sessionInvalid = false;
    req.sessionSource = 'cookie';
  }
  next();
});
app.use('/api/interview-invite', interviewInviteRouter);
app.use('/api/interviews', requireTenant('interviews'), interviewsFlagGate, interviewsRouter);
app.use(errorHandler);

// Kwame's coding round is live in the seed (iv-s4e8u2zk); its call is call-live. Mateo's round (iv-k1p5w8ra) is made live
// here too, with its own call, call-other.
const LIVE = 'iv-s4e8u2zk';
const OTHER = 'iv-k1p5w8ra';
const AT = '2026-11-17T10:00:00.000Z';
let seated: string[] = [];
const LOBBIES: Record<string, string> = { 'call-live': `interviews:interview:${LIVE}`, 'call-other': `interviews:interview:${OTHER}` };
setCallChatRuntime({
  lobbyOf: async (callId: string) => LOBBIES[callId] ?? null,
  seatedUsers: async () => seated.map((userId) => ({ userId, active: true })),
} as unknown as CallChatRuntime);
afterAll(() => setCallChatRuntime(null));

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const line = ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []).find((c) => c.startsWith(`${GUEST_COOKIE_NAME}=`));
  if (!line) throw new Error('no guest cookie was set');
  return line.split(';')[0]!;
}
/** A guest of `id`: the recruiter's link, opened, and (unless told otherwise) admitted; with the guest's subject. */
async function guestOf(id: string, admitted = true): Promise<{ cookie: string; subject: string }> {
  const made = await request(app).post(`/api/interviews/interviews/${id}/invite`).set('x-user', 'u-greta').send({});
  expect(made.status).toBe(201);
  const cookie = cookieOf(await request(app).post('/api/interview-invite/exchange').send({ token: String(made.body.linkPath).split('#')[1] }));
  const row = interviewInvitesFixture.rows().find((r) => r.interviewId === id && r.revokedAt === null)!;
  if (admitted) Object.assign(row, { admissionState: 'admitted', knockedAt: AT, admissionDecidedAt: AT });
  return { cookie, subject: `guest:${row.id}` };
}

beforeEach(() => {
  (listUsers as jest.Mock).mockResolvedValue(USERS);
  (getUser as jest.Mock).mockImplementation(async (id: string) => USERS.find((x) => x.id === id) ?? null);
  delete process.env['INTERVIEWS_ENABLED'];
  fixtureRegistry.resetAll('default');
  resetInviteThrottle();
  setSocialChatBackend(createMemorySocialChatBackend({ fixtures: false }));
  (interviewsFixture.rows().find((i) => i.id === OTHER)! as { state: string }).state = 'live';
  seated = [];
});

describe('the candidate\'s chat read position', () => {
  it('the admitted, seated guest moves their own position and reads it back', async () => {
    const g = await guestOf(LIVE);
    seated = [g.subject];
    const at = new Date(Date.now() - 1_000).toISOString();
    expect((await request(app).get('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', g.cookie)).body.reads.chat).toBeNull();
    const marked = await request(app).put('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', g.cookie).send({ tab: 'chat', readAt: at });
    expect(marked.status).toBe(200);
    expect(marked.body.reads.chat).toMatchObject({ readAt: at });
    const read = await request(app).get('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', g.cookie);
    expect(read.status).toBe(200);
    expect(read.body.reads.chat).toMatchObject({ readAt: at });
    // The candidate has no Milo tab.
    expect((await request(app).put('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', g.cookie).send({ tab: 'milo', readAt: at })).status).toBe(400);
  });

  it('no cookie, a guest not yet admitted, a guest not seated in the call, and another interview\'s call are refused; nothing is stored', async () => {
    const at = new Date(Date.now() - 1_000).toISOString();
    expect([401, 404]).toContain((await request(app).get('/api/interview-invite/calls/call-live/chat/reads')).status);
    expect([401, 404]).toContain((await request(app).put('/api/interview-invite/calls/call-live/chat/reads').send({ tab: 'chat', readAt: at })).status);

    const waiting = await guestOf(LIVE, false);
    seated = [waiting.subject];
    expect((await request(app).get('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', waiting.cookie)).status).toBe(404);
    expect((await request(app).put('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', waiting.cookie).send({ tab: 'chat', readAt: at })).status).toBe(404);

    const g = await guestOf(OTHER);
    seated = [];
    expect((await request(app).put('/api/interview-invite/calls/call-other/chat/reads').set('Cookie', g.cookie).send({ tab: 'chat', readAt: at })).status).toBe(404);
    seated = [g.subject];
    // Seated in their own call, but asking about Kwame's.
    expect((await request(app).get('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', g.cookie)).status).toBe(404);
    expect((await request(app).put('/api/interview-invite/calls/call-live/chat/reads').set('Cookie', g.cookie).send({ tab: 'chat', readAt: at })).status).toBe(404);
    // Their own call answers, and nothing was stored by the refusals.
    expect((await request(app).get('/api/interview-invite/calls/call-other/chat/reads').set('Cookie', g.cookie)).body.reads.chat).toBeNull();
  });
});

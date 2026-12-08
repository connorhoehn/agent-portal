// The whiteboard's checkpoint read and the lead's provided-design reveal (routes/interviews/board.ts), and the lead's
// Milo setting (routes/interviews/milo.ts PUT …/milo-settings), mounted as index.ts mounts them, with ConductInterview
// decided from the REAL seeds/roles/*/*.cedar files. Every call names its literal path, so the route-coverage scan
// (scripts/validate-route-coverage.sh) credits it; interviews-invite-sweep.test.ts walks the reveal against a booted
// server through fetch, which the scan does not count.
//
//   GET  …/board/snapshots       the record's readers of a live or ended technical round; anyone else 404, another tenant 403
//   POST …/board/reveal          the lead of a live technical round, for a question chosen for it; logs nothing
//   POST …/board/reveal/shown    the lead's ack: logged once per question; a repeat answers `already`
//   GET  …/board/reveals         the questions revealed so far, for the round's readers
//   PUT  …/milo-settings         the lead, before the round closes; a panel member and the recruiter are refused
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
process.env['SESSION_SIGNING_KEY_DEV'] = 'interviews-board-test-key';

import express from 'express';
import request from '../../test-support/http.js';
import { errorHandler } from '../../lib/async-handler.js';
import { requireTenant } from '../../lib/authz.js';
import { getUser, listUsers, type UserInfo } from '../../providers/identity.js';
import { interviewsFlagGate, interviewsRouter } from '../interviews.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { interviewsFixture } from '../../mock/interviews.js';
import { sessionMiddleware, type Session } from '../../lib/session.js';
import { setPadLogStore } from '../../lib/interviews/pad/log/index.js';

const u = (id: string, displayName: string, grants: Record<string, string[]>): UserInfo =>
  ({ id, displayName, email: null, personId: null, epoch: 0, grants });
const USERS: UserInfo[] = [
  u('u-greta', 'Greta Lindqvist', { interviews: ['recruiter'] }),
  u('u-hugo', 'Hugo Marchetti', { interviews: ['interviewer'] }),
  u('u-wen', 'Wen Zhao', { interviews: ['interviewer'] }),
  u('u-third', 'Ola Brandt', { interviews: ['interviewer'] }),
  u('u-priya', 'Priya Venkataraman', { access: ['access-admin'] }),
];

const app = express();
app.use(express.json());
app.use(sessionMiddleware());
app.use((req, _res, next) => {
  const me = USERS.find((x) => x.id === String(req.headers['x-user'] ?? ''));
  if (me) {
    const tenant = Object.keys(me.grants)[0]!;
    req.session = { sub: me.id, name: me.displayName, tenant, role: me.grants[tenant]![0], grants: me.grants, iat: 0, epoch: 0 } as Session;
    req.sessionInvalid = false;
    req.sessionSource = 'cookie';
  }
  next();
});
app.use('/api/interviews', requireTenant('interviews'), interviewsFlagGate, interviewsRouter);
app.use(errorHandler);

// Mateo's system design round (iv-k1p5w8ra, opening app-7b69njmx): Hugo leads. Here it is live, Wen joins its panel and
// "Design Twitter" (q-be-twitter, whose answer key carries a provided design) is the question chosen for it.
const row = () => interviewsFixture.rows().find((i) => i.id === 'iv-k1p5w8ra')! as { state: string; panelIds: string[]; questionIds: string[] };

beforeEach(() => {
  (listUsers as jest.Mock).mockResolvedValue(USERS);
  (getUser as jest.Mock).mockImplementation(async (id: string) => USERS.find((x) => x.id === id) ?? null);
  delete process.env['INTERVIEWS_ENABLED'];
  fixtureRegistry.resetAll('default');
  setPadLogStore(null);
  Object.assign(row(), { state: 'live', panelIds: ['u-wen'], questionIds: ['q-be-twitter'] });
});

describe('the board\'s checkpoints', () => {
  it('a seat\'s checkpoint is read back by the round\'s readers; an interviewer without a seat is not found, another tenant refused', async () => {
    const posted = await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/snapshots').set('x-user', 'u-wen')
      .send({ elements: [{ id: 'box-1', type: 'rectangle' }] });
    expect(posted.status).toBe(200);
    expect(posted.body.stored).toBe(true);
    for (const reader of ['u-hugo', 'u-wen', 'u-greta']) {
      const read = await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/snapshots').set('x-user', reader);
      expect([reader, read.status]).toEqual([reader, 200]);
      expect(read.body.snapshots).toHaveLength(1);
      expect(read.body.snapshots[0].who.name).toBe('Wen Zhao');
    }
    expect((await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/snapshots').set('x-user', 'u-third')).status).toBe(404);
    expect((await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/snapshots').set('x-user', 'u-priya')).status).toBe(403);
  });

  it('before the round starts there is no board to read', async () => {
    row().state = 'ready';
    expect((await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/snapshots').set('x-user', 'u-hugo')).status).toBe(404);
  });
});

describe('the provided design', () => {
  it('only the lead reveals, for the chosen question; the ack logs it once and the reveals list it', async () => {
    for (const who of ['u-wen', 'u-greta', 'u-third']) {
      expect([who, (await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal').set('x-user', who).send({ questionId: 'q-be-twitter' })).status]).toEqual([who, 404]);
      expect([who, (await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal/shown').set('x-user', who).send({ questionId: 'q-be-twitter' })).status]).toEqual([who, 404]);
    }
    expect((await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal').set('x-user', 'u-priya').send({ questionId: 'q-be-twitter' })).status).toBe(403);
    // A question not chosen for this round reveals nothing.
    expect((await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal').set('x-user', 'u-hugo').send({ questionId: 'q-be-twosum' })).status).toBe(404);
    // The refusals logged nothing.
    expect((await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/reveals').set('x-user', 'u-hugo')).body).toEqual({ questionIds: [] });

    const shown = await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal').set('x-user', 'u-hugo').send({ questionId: 'q-be-twitter' });
    expect(shown.status).toBe(200);
    expect(shown.body.board.name).toBe('Provided design');
    expect(shown.body.already).toBe(false);
    // The ask itself logs nothing; only the ack does, once.
    expect((await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/reveals').set('x-user', 'u-hugo')).body).toEqual({ questionIds: [] });
    expect((await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal/shown').set('x-user', 'u-hugo').send({ questionId: 'q-be-twitter' })).body).toEqual({ logged: true, already: false });
    expect((await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal/shown').set('x-user', 'u-hugo').send({ questionId: 'q-be-twitter' })).body).toEqual({ logged: false, already: true });
    expect((await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal').set('x-user', 'u-hugo').send({ questionId: 'q-be-twitter' })).body.already).toBe(true);

    for (const reader of ['u-hugo', 'u-wen', 'u-greta']) {
      expect([reader, (await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/reveals').set('x-user', reader)).body]).toEqual([reader, { questionIds: ['q-be-twitter'] }]);
    }
    expect((await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/reveals').set('x-user', 'u-third')).status).toBe(404);
    expect((await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/board/reveals').set('x-user', 'u-priya')).status).toBe(403);
  });

  it('once the round has ended the lead can no longer reveal', async () => {
    row().state = 'ended';
    expect((await request(app).post('/api/interviews/interviews/iv-k1p5w8ra/board/reveal').set('x-user', 'u-hugo').send({ questionId: 'q-be-twitter' })).status).toBe(404);
  });
});

describe('the lead\'s Milo setting', () => {
  it('the lead lets the candidate ask Milo and turns it off again; the panel and the recruiter are refused and change nothing', async () => {
    const read = async () => (await request(app).get('/api/interviews/interviews/iv-k1p5w8ra/milo-settings').set('x-user', 'u-hugo')).body.settings.candidateMayAsk;
    const before = await read();
    for (const who of ['u-wen', 'u-greta', 'u-third']) {
      expect([who, (await request(app).put('/api/interviews/interviews/iv-k1p5w8ra/milo-settings').set('x-user', who).send({ candidateMayAsk: !before })).status]).toEqual([who, 404]);
    }
    expect((await request(app).put('/api/interviews/interviews/iv-k1p5w8ra/milo-settings').set('x-user', 'u-priya').send({ candidateMayAsk: !before })).status).toBe(403);
    expect(await read()).toBe(before);

    expect((await request(app).put('/api/interviews/interviews/iv-k1p5w8ra/milo-settings').set('x-user', 'u-hugo').send({ candidateMayAsk: 'yes' })).status).toBe(400);
    const set = await request(app).put('/api/interviews/interviews/iv-k1p5w8ra/milo-settings').set('x-user', 'u-hugo').send({ candidateMayAsk: !before });
    expect(set.status).toBe(200);
    expect(set.body.settings.candidateMayAsk).toBe(!before);
    expect(await read()).toBe(!before);
    expect((await request(app).put('/api/interviews/interviews/iv-k1p5w8ra/milo-settings').set('x-user', 'u-hugo').send({ candidateMayAsk: before })).body.settings.candidateMayAsk).toBe(before);
  });

  it('after the round closes the setting is fixed', async () => {
    row().state = 'ended';
    expect((await request(app).put('/api/interviews/interviews/iv-k1p5w8ra/milo-settings').set('x-user', 'u-hugo').send({ candidateMayAsk: true })).status).toBe(404);
  });
});

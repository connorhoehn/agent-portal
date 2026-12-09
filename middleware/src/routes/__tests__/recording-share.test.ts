// Guest links to one Social recording (ledger S-12, audit AU-12): a person who may manage recordings and was on the
// call mints a link; the guest, with no account, reads that one recording and its transcript by names only; the
// link expires, is refused after revoke, and closes when the sharer loses the role or the recording is deleted;
// every refusal is the same 404; each mint and revoke is in the Social moderation log.

jest.mock('../../config.js', () => ({
  config: { auth: { policyStoreId: undefined, cognito: null }, mock: { aurora: true } },
}));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] },
    { id: 'participant', tenant: 'social', label: 'Participant', summary: '', capabilities: ['ViewSocial', 'PostMessage', 'StartCall'] },
    { id: 'moderator', tenant: 'social', label: 'Moderator', summary: '', capabilities: ['ViewSocial', 'PostMessage', 'StartCall', 'ManageChannels', 'ManageTeams', 'ManageRecordings'] },
    { id: 'community-admin', tenant: 'social', label: 'Community Admin', summary: '', capabilities: ['ViewSocial', 'PostMessage', 'StartCall', 'ManageChannels', 'ManageTeams', 'ManageRecordings', 'ManageSocialConfig'] },
  ],
}));
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));
/** Users the directory answers as demoted to participant (the sharer lost the role). */
const demoted = new Set<string>();
jest.mock('../../providers/identity.js', () => {
  const actual = jest.requireActual('../../providers/identity.js');
  return {
    ...actual,
    getUser: async (id: string, opts?: unknown) => {
      const user = await actual.getUser(id, opts);
      return user && demoted.has(id) ? { ...user, grants: { social: ['participant'] } } : user;
    },
  };
});

import express from 'express';
import request from '../../test-support/http.js';
import { socialRouter } from '../social.js';
import { recordingShareRouter, resetRecordingShareThrottle, RECORDING_LINK_REFUSAL } from '../recording-share.js';
import { requireTenant } from '../../lib/authz.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Role, type Session } from '../../lib/session.js';
import {
  socialRecordingSharesFixture, socialRecordingsFixture, socialRecordingTranscriptsFixture, socialRoomsFixture,
} from '../../mock/social-platform.js';
import { socialModerationLogFixture } from '../../mock/social-channels.js';

function appAs(sub: string, role: Role, extra: Partial<Session> = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { sub, iat: 0, role, tenant: 'social', grants: { social: [role] }, ...extra } as unknown as Session;
    next();
  });
  app.use('/api/social', requireTenant('social'), socialRouter);
  app.use(errorHandler);
  return app;
}
const mira = () => appAs('u-mira', 'community-admin');
const lena = () => appAs('u-lena', 'moderator');
const sana = () => appAs('u-sana', 'participant');

/** The guest: no session at all, only the door. */
function guest() {
  const app = express();
  app.use(express.json());
  app.use('/api/recording-share', recordingShareRouter);
  app.use(errorHandler);
  return app;
}
const open = (token: unknown) => request(guest()).post('/api/recording-share/view').send(token === undefined ? {} : { token });

const REC = 'mock-rec-town-hall-1';
const tokenOf = (link: string) => link.split('#')[1]!;
async function mint(app = mira(), recordingId = REC, body: object = {}) {
  const res = await request(app).post(`/api/social/recordings/${recordingId}/shares`).send(body);
  return res;
}

const FIXTURES = [socialRecordingSharesFixture, socialRecordingsFixture, socialRecordingTranscriptsFixture, socialRoomsFixture, socialModerationLogFixture];
const saved = { ...process.env };
beforeAll(() => {
  delete process.env['SOCIAL_PLATFORM_INTERNAL_URL'];
  delete process.env['SOCIAL_PLATFORM_BACKEND'];
  delete process.env['DOCUMENT_PLATFORM_INTERNAL_URL'];
  delete process.env['PLATFORM_API_URL'];
});
afterAll(() => { process.env = saved; });
afterEach(() => { for (const f of FIXTURES) f.reset(); demoted.clear(); resetRecordingShareThrottle(); });

describe('minting, listing and revoking (staff)', () => {
  it('mints a link whose token is shown once, lists it without the token, and logs who shared', async () => {
    const res = await mint();
    expect(res.status).toBe(201);
    expect(res.body.link).toMatch(/^\/shared\/recording#[A-Za-z0-9_-]{43}$/);
    expect(res.body.share).toMatchObject({ createdByName: 'Mira Okafor', openCount: 0 });
    // Seven days by default.
    const days = (Date.parse(res.body.share.expiresAt) - Date.parse(res.body.share.createdAt)) / 86_400_000;
    expect(Math.round(days)).toBe(7);
    // Only the hash is kept.
    expect(JSON.stringify(socialRecordingSharesFixture.rows())).not.toContain(tokenOf(res.body.link));

    const list = await request(mira()).get(`/api/social/recordings/${REC}/shares`);
    expect(list.status).toBe(200);
    expect(list.body.shares).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(tokenOf(res.body.link));
    expect(JSON.stringify(list.body)).not.toMatch(/tokenHash|token_hash/);

    const log = socialModerationLogFixture.rows();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: 'recording-shared', moderatorId: 'u-mira', detail: 'Town hall' });
  });

  it('refuses a participant, someone who was not on the call, a bad length, and a masquerading admin', async () => {
    expect((await mint(sana())).status).toBe(403);
    // Lena was not on the second town hall: it does not exist for her.
    expect((await mint(lena(), 'mock-rec-town-hall-2')).status).toBe(404);
    expect((await mint(mira(), REC, { days: 365 })).status).toBe(400);
    expect([401, 403]).toContain((await mint(appAs('u-mira', 'community-admin', { act: { sub: 'u-admin', epoch: 0 } } as Partial<Session>))).status);
    expect(socialRecordingSharesFixture.rows()).toHaveLength(0);
  });

  it('revokes a link, logs who revoked once, and drops it from the list', async () => {
    const res = await mint();
    // Lena was on the call and may manage recordings: she withdraws Mira's link.
    const revoked = await request(lena()).delete(`/api/social/recordings/${REC}/shares/${res.body.share.id}`);
    expect(revoked.status).toBe(200);
    expect((await request(lena()).delete(`/api/social/recordings/${REC}/shares/${res.body.share.id}`)).status).toBe(200);
    expect((await request(mira()).get(`/api/social/recordings/${REC}/shares`)).body.shares).toHaveLength(0);
    const rows = socialModerationLogFixture.rows().filter((r) => r.kind === 'recording-share-revoked');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ moderatorId: 'u-lena', authorId: 'u-mira' });
    // A link of another recording is not this recording's to revoke.
    expect((await request(mira()).delete(`/api/social/recordings/mock-rec-town-hall-2/shares/${res.body.share.id}`)).status).toBe(404);
    // A participant cannot revoke.
    expect((await request(sana()).delete(`/api/social/recordings/${REC}/shares/${res.body.share.id}`)).status).toBe(403);
  });
});

describe('the guest door', () => {
  it('opens the one recording and its transcript by names only, with no cookie and no internal id', async () => {
    const { body } = await mint();
    const res = await open(tokenOf(body.link));
    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    const rec = res.body.recording;
    expect(rec.title).toBe('Town hall');
    expect(rec.people).toEqual(['Mira Okafor', 'Lena Brandt', 'Sana Iqbal']);
    expect(rec.transcript.status).toBe('ready');
    expect(rec.transcript.lines[0]).toEqual({ startMs: 0, endMs: expect.any(Number), speaker: 'Mira Okafor', text: expect.stringContaining('Welcome to the town hall') });
    // No person id, lobby, call or recording id reaches the guest.
    expect(JSON.stringify(res.body)).not.toMatch(/u-mira|u-lena|u-sana|social:|mock-rec|mock-call|rshare-/);
    expect(socialRecordingSharesFixture.rows()[0]!.openCount).toBe(1);
  });

  it('names a direct call by who was on it, never by its lobby', async () => {
    const { body } = await mint(lena(), 'mock-rec-dm-lena-sana', { sharedWith: 'Sam' });
    const res = await open(tokenOf(body.link));
    expect(res.body.recording.title).toBe('Call between Lena Brandt and Sana Iqbal');
    expect(res.body.recording.allowDownload).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/u-lena|u-sana|social:dm/);
  });

  it('cannot be steered to another recording', async () => {
    const { body } = await mint();
    const res = await request(guest()).post('/api/recording-share/view').send({ token: tokenOf(body.link), recordingId: 'mock-rec-town-hall-2' });
    expect(res.body.recording.durationMs).toBe(41 * 60_000);
    // The door has no other route.
    expect((await request(guest()).get('/api/recording-share/view')).status).toBe(404);
    expect((await request(guest()).get(`/api/recording-share/recordings/mock-rec-town-hall-2`)).status).toBe(404);
    // The token opens nothing on a staff route either: no session, no Social answer.
    const staff = express(); staff.use('/api/social', requireTenant('social'), socialRouter); staff.use(errorHandler);
    expect([401, 403]).toContain((await request(staff).get('/api/social/recordings')).status);
  });

  it('answers the same 404 for no, malformed and unknown tokens', async () => {
    for (const t of [undefined, '', 'short', 'x'.repeat(43), 42]) {
      const res = await open(t);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: RECORDING_LINK_REFUSAL });
    }
  });

  it('is refused once expired', async () => {
    const { body } = await mint();
    socialRecordingSharesFixture.rows()[0]!.expiresAt = new Date(Date.now() - 1000).toISOString();
    const res = await open(tokenOf(body.link));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: RECORDING_LINK_REFUSAL });
    expect((await request(mira()).get(`/api/social/recordings/${REC}/shares`)).body.shares).toHaveLength(0);
  });

  it('is refused after revoke', async () => {
    const { body } = await mint();
    expect((await open(tokenOf(body.link))).status).toBe(200);
    await request(mira()).delete(`/api/social/recordings/${REC}/shares/${body.share.id}`);
    const res = await open(tokenOf(body.link));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: RECORDING_LINK_REFUSAL });
  });

  it('closes when the sharer may no longer manage recordings, or the recording is deleted', async () => {
    const { body } = await mint();
    demoted.add('u-mira');
    expect((await open(tokenOf(body.link))).status).toBe(404);
    demoted.clear();
    expect((await open(tokenOf(body.link))).status).toBe(200);
    expect((await request(mira()).delete(`/api/social/recordings/${REC}`)).status).toBeLessThan(300);
    expect((await open(tokenOf(body.link))).status).toBe(404);
  });
});

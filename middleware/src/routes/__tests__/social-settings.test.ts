// Social's Configuration page gets its first setting (ledger S-2, audit CM-9):
// who may create a channel, changed by Social admins only, enforced on create
// and written to the moderation log.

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

import express from 'express';
import request from '../../test-support/http.js';
import { socialEmbedRouter, socialRouter } from '../social.js';
import { requireTenant } from '../../lib/authz.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Role, type Session } from '../../lib/session.js';
import { socialChannelMembersFixture, socialChannelsFixture, socialModerationLogFixture, socialSettingsFixture } from '../../mock/social-channels.js';

function appAs(sub: string, role: Role, tenant = 'social') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { sub, iat: 0, role, tenant, grants: { [tenant]: [role] } } as unknown as Session;
    next();
  });
  app.use('/api/social', socialEmbedRouter);
  app.use('/api/social', requireTenant('social'), socialRouter);
  app.use(errorHandler);
  return app;
}
const sana = () => appAs('u-sana', 'participant');
const lena = () => appAs('u-lena', 'moderator');
const mira = () => appAs('u-mira', 'community-admin');
const setTo = (app: express.Express, channelCreation: unknown) => request(app).patch('/api/social/settings').send({ channelCreation });
const create = (app: express.Express, name: string) => request(app).post('/api/social/channels').send({ name });

afterEach(() => {
  socialSettingsFixture.reset(); socialChannelsFixture.reset(); socialChannelMembersFixture.reset(); socialModerationLogFixture.reset();
});

describe('Social\'s first setting: who creates channels (S-2, CM-9)', () => {
  it('only a Social admin changes it; a moderator and a participant are refused, and a value outside the list is a 400', async () => {
    expect((await setTo(lena(), 'admins')).status).toBe(403);
    expect((await setTo(sana(), 'admins')).status).toBe(403);
    expect((await setTo(mira(), 'everyone')).status).toBe(400);
    expect(socialSettingsFixture.rows()).toHaveLength(0);
    expect(socialModerationLogFixture.rows()).toHaveLength(0);
  });

  it('reads as moderators-and-admins until changed, for everyone with Social access', async () => {
    const res = await request(sana()).get('/api/social/settings');
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ channelCreation: 'moderators', updatedBy: null });
  });

  it('set to admins only: a moderator is refused a new channel, the admin still creates one, and the change is logged', async () => {
    const res = await setTo(mira(), 'admins');
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ channelCreation: 'admins', updatedBy: 'u-mira' });
    expect((await request(lena()).get('/api/social/settings')).body.settings.channelCreation).toBe('admins');
    const refused = await create(lena(), 'Night shift');
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/community admin/);
    expect((await create(mira(), 'Night shift')).status).toBe(201);
    const log = (await request(mira()).get('/api/social/moderation')).body.removals;
    expect(log).toEqual([expect.objectContaining({ kind: 'setting-changed', where: 'This workspace', moderatorId: 'u-mira', subjectName: expect.stringMatching(/community admins only/) })]);
    // Setting it to what it already is writes nothing more.
    expect((await setTo(mira(), 'admins')).status).toBe(200);
    expect(socialModerationLogFixture.rows()).toHaveLength(1);
    // Back to moderators: Lena creates again.
    await setTo(mira(), 'moderators');
    expect((await create(lena(), 'Day shift')).status).toBe(201);
  });
});

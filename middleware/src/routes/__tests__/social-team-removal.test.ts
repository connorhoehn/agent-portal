// Removing someone from a team (ledger S-2, audit CM-31): the team's owner only,
// never its last owner; the removed person hears it, the team's channel says it,
// and the moderation log keeps it.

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
import { socialChat } from '../../lib/social-chat.js';
import { setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';
import { type Role, type Session } from '../../lib/session.js';
import { socialChannelMessagesFixture, socialModerationLogFixture } from '../../mock/social-channels.js';
import { socialRoomsFixture, socialTeamMembersFixture, socialTeamsFixture } from '../../mock/social-platform.js';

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

afterEach(() => {
  socialTeamsFixture.reset(); socialTeamMembersFixture.reset(); socialRoomsFixture.reset();
  socialChannelMessagesFixture.reset();
  socialModerationLogFixture.reset();
  setNotificationSink(null);
});

/** Lena's team with Sana and Theo on it. */
async function crew(): Promise<{ teamId: string; slug: string }> {
  const created = await request(lena()).post('/api/social/teams').send({ name: 'Harbour crew', visibility: 'org' });
  expect(created.status).toBe(201);
  const { teamId, slug } = created.body.team as { teamId: string; slug: string };
  for (const userId of ['u-sana', 'u-theo']) expect((await request(lena()).post(`/api/social/teams/${teamId}/members`).send({ userId })).status).toBe(201);
  return { teamId, slug };
}
const removeMember = (app: express.Express, teamId: string, userId: string, reason?: string) =>
  request(app).delete(`/api/social/teams/${teamId}/members/${userId}`).send(reason === undefined ? {} : { reason });

describe('removing someone from a team is announced (S-2, CM-31)', () => {
  it('refuses a member who does not own the team, and the last owner', async () => {
    const { teamId } = await crew();
    expect((await removeMember(sana(), teamId, 'u-theo')).status).toBe(403);
    // Lena is the only owner: she cannot leave it ownerless.
    const last = await removeMember(lena(), teamId, 'u-lena');
    expect(last.status).toBe(409);
    expect(last.body.error).toMatch(/only owner/);
    expect(socialModerationLogFixture.rows()).toHaveLength(0);
  });

  it('the owner removes Sana with a reason: her bell names the team and Lena, the team channel says so, the log keeps it', async () => {
    const { teamId, slug } = await crew();
    const sent: Array<{ userId: string; input: NotificationInputLike }> = [];
    setNotificationSink({ notifyUser: async (userId, input) => { sent.push({ userId, input }); return {}; } });
    expect((await removeMember(lena(), teamId, 'u-sana', 'Moved to the night shift')).status).toBe(204);
    expect(sent.map((s) => s.userId)).toEqual(['u-sana']);
    expect(sent[0]!.input.title).toMatch(/removed you from the team Harbour crew/);
    expect(sent[0]!.input.title).not.toMatch(/^u-lena/);
    expect(sent[0]!.input.body).toContain('Moved to the night shift');
    expect(sent[0]!.input.payload).toMatchObject({ tenant: 'social', kind: 'team-member-removed', teamId, managerId: 'u-lena' });
    const channel = `social:team:${slug}:general`;
    const notices = (await socialChat().chatStore.listMessages(channel, 50)).filter((m) => m.metadata?.['channelNotice']);
    expect(notices.map((m) => m.message)).toEqual([expect.stringMatching(/^removed .+ from the team$/)]);
    expect(notices[0]!.userId).toBe('u-lena');
    expect(socialModerationLogFixture.rows()).toEqual([expect.objectContaining({ kind: 'team-member-removed', authorId: 'u-sana', moderatorId: 'u-lena', reason: 'Moved to the night shift', detail: teamId })]);
    // The admin's log shows it with the team's name and no message.
    const log = await request(mira()).get('/api/social/moderation');
    expect(log.body.removals[0]).toMatchObject({ kind: 'team-member-removed', where: 'Harbour crew', subjectName: expect.any(String) });
  });

  it('leaving on your own tells nobody and logs nothing', async () => {
    const { teamId } = await crew();
    const sent: string[] = [];
    setNotificationSink({ notifyUser: async (userId) => { sent.push(userId); return {}; } });
    expect((await removeMember(sana(), teamId, 'u-sana')).status).toBe(204);
    expect(sent).toEqual([]);
    expect(socialModerationLogFixture.rows()).toHaveLength(0);
  });
});

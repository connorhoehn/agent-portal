// A moderator removes someone else's message (ledger S-2, audit CM-8, CM-25):
// a Social admin or the channel's owner, with a reason; the message is deleted
// the author's way and says who removed it and when; the reason reaches the log,
// the author and the channel's moderators only.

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
import { postThreadMessage, socialChat } from '../../lib/social-chat.js';
import { mayRemoveMessage } from '../../lib/social-moderation.js';
import { setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';
import { type Role, type Session } from '../../lib/session.js';
import { socialChannelMembersFixture, socialChannelMessagesFixture, socialChannelsFixture, socialModerationLogFixture } from '../../mock/social-channels.js';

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
const theo = () => appAs('u-theo', 'participant');
const lena = () => appAs('u-lena', 'moderator');
const mira = () => appAs('u-mira', 'community-admin');
/** The seeded message's id (mock/social-channels.ts \`msg\` derives it from the key and the time). */
const seeded = (key: string) => socialChannelMessagesFixture.rows().find((m) => m.id.endsWith(`seed${key.replace(/[^a-z0-9]/g, '')}`))?.id ?? key;
const remove = (app: express.Express, slug: string, key: string, reason?: unknown) =>
  request(app).post(`/api/social/channels/${slug}/messages/${seeded(key)}/remove`).send(reason === undefined ? {} : { reason });
const stored = async (channel: string, key: string) => socialChat().chatStore.getMessage!(channel, seeded(key));

afterEach(() => {
  socialChannelsFixture.reset();
  socialChannelMembersFixture.reset();
  socialChannelMessagesFixture.reset();
  socialModerationLogFixture.reset();
});

describe('a moderator removes someone else\'s message', () => {
  it('a Social admin removes Theo\'s message with a reason: deleted, marked with who and when, logged without its text', async () => {
    const res = await remove(mira(), 'general', 'seed-general-3', 'Off-topic: the call agenda lives in #events');
    expect(res.status).toBe(200);
    expect(res.body.removal).toMatchObject({ slug: 'general', messageId: seeded('seed-general-3'), authorId: 'u-theo', moderatorId: 'u-mira', reason: 'Off-topic: the call agenda lives in #events' });
    const message = await stored('social:ch:general', 'seed-general-3');
    expect(message?.deletedAt).toBeTruthy();
    expect(message?.message).toBe('');
    expect(message?.metadata).toMatchObject({ deleted: true, moderation: { removedBy: 'u-mira' } });
    // The reason is not on the message every reader receives.
    expect(JSON.stringify(message)).not.toContain('Off-topic');
    const log = socialModerationLogFixture.rows();
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain('billing export');
  });

  it('the channel\'s owner removes one; a moderator who does not own the channel and an ordinary member are refused', async () => {
    expect((await remove(lena(), 'design-reviews', 'seed-design-2', 'Moved to the review doc')).status).toBe(200);
    expect((await remove(lena(), 'general', 'seed-general-3', 'not hers to remove')).status).toBe(403);
    expect((await remove(sana(), 'general', 'seed-general-3', 'not hers to remove')).status).toBe(403);
    expect((await stored('social:ch:general', 'seed-general-3'))?.deletedAt).toBeFalsy();
  });

  it('refuses a session parked in another tenant, a Social admin outside a private channel, your own message, and a missing reason', async () => {
    expect((await remove(appAs('u-mira', 'member', 'orgiq'), 'general', 'seed-general-3', 'x')).status).toBe(403);
    // Mira is a Social admin; once she is no longer in the private #moderators it is not hers to moderate.
    const row = socialChannelMembersFixture.rows().find((m) => m.channel === 'social:ch:moderators' && m.userId === 'u-mira')!;
    await socialChat().membershipStore.putMember({ ...row, removedAt: new Date().toISOString() });
    expect((await remove(mira(), 'moderators', 'seed-mods-1', 'x')).status).toBe(404);
    expect((await remove(mira(), 'general', 'seed-general-1', 'mine')).status).toBe(400);
    expect((await remove(mira(), 'general', 'seed-general-3')).status).toBe(400);
    expect((await remove(mira(), 'general', 'no-such-message', 'x')).status).toBe(404);
    expect(socialModerationLogFixture.rows()).toHaveLength(0);
  });

  it('the rule itself (also the gateway frame\'s) refuses a channel owner with no Social grant', async () => {
    const parked = { sub: 'u-lena', iat: 0, role: 'member', tenant: 'orgiq', grants: { orgiq: ['member'] } } as unknown as Session;
    const owner = { sub: 'u-lena', iat: 0, role: 'moderator', tenant: 'social', grants: { social: ['moderator'] } } as unknown as Session;
    const message = { userId: 'u-theo' };
    expect(await mayRemoveMessage(owner, 'social:ch:design-reviews', message)).toBe(true);
    expect(await mayRemoveMessage(parked, 'social:ch:design-reviews', message)).toMatchObject({ ok: false, status: 403 });
  });

  it('the author gets a bell item naming who removed it, where and why, linking to the channel; the moderator does not', async () => {
    const sent: Array<{ userId: string; input: NotificationInputLike }> = [];
    setNotificationSink({ notifyUser: async (userId, input) => { sent.push({ userId, input }); return {}; } });
    try {
      expect((await remove(mira(), 'general', 'seed-general-3', 'Off-topic: the call agenda lives in #events')).status).toBe(200);
    } finally { setNotificationSink(null); }
    expect(sent.map((s) => s.userId)).toEqual(['u-theo']);
    const item = sent[0]!.input;
    expect(item.title).toMatch(/removed your message in #general/);
    expect(item.title).toMatch(/^Mira Okafor removed/);
    expect(item.body).toContain('Off-topic: the call agenda lives in #events');
    expect(item.payload).toMatchObject({ tenant: 'social', kind: 'message-removed', channel: 'social:ch:general', moderatorId: 'u-mira' });
    expect(item.action?.href).toBe('/social/channels/general');
    expect(JSON.stringify(item)).not.toContain('billing export');
  });

  it('a membership line (the library\'s, stamped with the actor) is not a message to remove', async () => {
    const at = new Date().toISOString();
    await postThreadMessage({ id: 'membership-line-1', clientId: 'system', channel: 'social:ch:general', userId: 'u-theo', message: 'Theo added Sana', timestamp: at,
      metadata: { kind: 'membership', event: 'added', system: true } });
    const res = await request(mira()).post('/api/social/channels/general/messages/membership-line-1/remove').send({ reason: 'x' });
    expect(res.status).toBe(404);
    expect(socialModerationLogFixture.rows()).toHaveLength(0);
  });

  it('the bell item names a renamed channel by its current name', async () => {
    expect((await request(mira()).patch('/api/social/channels/general').send({ name: 'Town square' })).status).toBe(200);
    const sent: Array<{ userId: string; input: NotificationInputLike }> = [];
    setNotificationSink({ notifyUser: async (userId, input) => { sent.push({ userId, input }); return {}; } });
    try {
      expect((await remove(mira(), 'general', 'seed-general-3', 'Off-topic')).status).toBe(200);
    } finally { setNotificationSink(null); }
    expect(sent[0]?.input.title).toMatch(/in #town-square$/);
    expect(sent[0]?.input.action?.href).toBe('/social/channels/general');
  });

  it('refuses on an archived channel until it is restored', async () => {
    expect((await request(mira()).post('/api/social/channels/general/archive').send({ reason: 'Moved to #announcements' })).status).toBe(200);
    expect((await remove(mira(), 'general', 'seed-general-3', 'Off-topic')).status).toBe(409);
    expect((await stored('social:ch:general', 'seed-general-3'))?.deletedAt).toBeFalsy();
    expect(socialModerationLogFixture.rows()).toHaveLength(0);
  });

  it('the channel read says who may remove messages: a Social admin and the owner, not a member, and nobody once it is archived', async () => {
    const may = async (app: express.Express, slug: string) => (await request(app).get(`/api/social/channels/${slug}`)).body.channel?.mayRemoveMessages;
    expect(await may(mira(), 'general')).toBe(true);
    expect(await may(lena(), 'design-reviews')).toBe(true);
    expect(await may(lena(), 'general')).toBe(false);
    expect(await may(theo(), 'design-reviews')).toBe(false);
    expect((await request(mira()).post('/api/social/channels/general/archive').send({ reason: 'Moved to #announcements' })).status).toBe(200);
    expect(await may(mira(), 'general')).toBe(false);
  });

  it('the reason is read by the author and the channel\'s moderators, not by other members; the log is for Social admins', async () => {
    await remove(mira(), 'general', 'seed-general-3', 'Off-topic');
    const reasons = async (app: express.Express) => ((await request(app).get('/api/social/channels/general/removals')).body.removals as Array<{ reason: string }>).map((r) => r.reason);
    expect(await reasons(theo())).toEqual(['Off-topic']);
    expect(await reasons(mira())).toEqual(['Off-topic']);
    expect(await reasons(sana())).toEqual([]);
    const log = await request(mira()).get('/api/social/moderation');
    expect(log.status).toBe(200);
    expect(log.body.removals[0]).toMatchObject({ slug: 'general', authorName: expect.any(String), moderatorId: 'u-mira', reason: 'Off-topic' });
    expect((await request(lena()).get('/api/social/moderation')).status).toBe(403);
  });
});

describe('the moderation log names a channel by its current name (S-2)', () => {
  it('after #general is renamed, its removal is listed under the new name', async () => {
    expect((await remove(mira(), 'general', 'seed-general-3', 'Off-topic')).status).toBe(200);
    expect((await request(mira()).patch('/api/social/channels/general').send({ name: 'Town square' })).status).toBe(200);
    const log = (await request(mira()).get('/api/social/moderation')).body.removals;
    expect(log[0]).toMatchObject({ kind: 'message-removed', slug: 'general', where: '#town-square' });
  });
});

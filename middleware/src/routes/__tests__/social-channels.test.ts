// /api/social channels, DMs and the tenant roster (docs/social-tenant-design.md
// §4.3–§4.5, lane S1), on the memory chat backend whose `social:` rows are the
// registered fixtures (MOCK_AURORA). Pins:
//   - the directory lists public channels plus the private ones you are in;
//     a private channel you are not in 404s on read AND join (no existence leak);
//   - create needs ManageChannels (a participant 403s), makes you its owner,
//     refuses a duplicate with 409 and a nameless one with 400;
//   - join/leave flip membership in the store the gateway's guard reads;
//   - DMs: your conversations from the index; opening one names the sorted
//     lobby, refuses yourself and anyone without a social grant;
//   - the roster is the users holding a social grant, less the platform operator account;
//   - the whole surface stays behind requireTenant('social').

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
import { type Role, type Session } from '../../lib/session.js';
import { socialChannelMembersFixture, socialChannelMessagesFixture, socialChannelsFixture, socialReadCursorsFixture } from '../../mock/social-channels.js';
import { identityClonesFixture } from '../../mock/identity-clones.js';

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
  socialChannelsFixture.reset();
  socialChannelMembersFixture.reset();
  socialChannelMessagesFixture.reset();
  socialReadCursorsFixture.reset();
});

describe('GET /api/social/channels', () => {
  it('lists public channels and the private ones you are in, joined first', async () => {
    const res = await request(sana()).get('/api/social/channels');
    expect(res.status).toBe(200);
    const slugs = res.body.channels.map((c: { slug: string }) => c.slug);
    expect(slugs).toEqual(expect.arrayContaining(['general', 'random', 'events', 'auth-migration', 'design-reviews']));
    // Sana is in neither #moderators nor #incidents (not a member; private/hidden or not offered).
    expect(slugs).not.toContain('moderators');
    expect(res.body.channels.find((c: { slug: string }) => c.slug === 'design-reviews').joined).toBe(false);
    const general = res.body.channels.find((c: { slug: string }) => c.slug === 'general');
    expect(general).toMatchObject({ channel: 'social:ch:general', joined: true, role: 'member', privacy: 'public' });
    // Counted from the member rows, never stored.
    expect(general.memberCount).toBe(socialChannelMembersFixture.rows().filter((m) => m.channel === 'social:ch:general' && !m.removedAt).length);
    expect(general.lastMessagePreview).toBeTruthy();

    const mod = await request(lena()).get('/api/social/channels');
    expect(mod.body.channels.map((c: { slug: string }) => c.slug)).toContain('moderators');
  });

  it('an orgiq session is refused at the tenant gate', async () => {
    const res = await request(appAs('u-theo', 'member', 'orgiq')).get('/api/social/channels');
    expect(res.status).toBe(403);
  });
});

describe('POST /api/social/channels', () => {
  it('a participant cannot create a channel', async () => {
    const res = await request(sana()).post('/api/social/channels').send({ name: 'Book club' });
    expect(res.status).toBe(403);
  });

  it('a moderator creates one, owns it, and a participant then sees it', async () => {
    const res = await request(lena()).post('/api/social/channels').send({ name: 'Book Club!', description: 'Monthly picks' });
    expect(res.status).toBe(201);
    expect(res.body.channel).toMatchObject({ slug: 'book-club', channel: 'social:ch:book-club', name: 'Book Club!', privacy: 'public', joined: true, role: 'owner', memberCount: 1, createdBy: 'u-lena' });
    expect(socialChat().membershipStore.isActiveMember('social:ch:book-club', 'u-lena')).toBe(true);
    const list = await request(sana()).get('/api/social/channels');
    expect(list.body.channels.find((c: { slug: string }) => c.slug === 'book-club')).toMatchObject({ joined: false });
  });

  it('refuses a duplicate with 409 and a nameless channel with 400', async () => {
    expect((await request(mira()).post('/api/social/channels').send({ name: 'General' })).status).toBe(409);
    expect((await request(mira()).post('/api/social/channels').send({ name: '   ' })).status).toBe(400);
    expect((await request(mira()).post('/api/social/channels').send({ name: '!!!' })).status).toBe(400);
  });

  it('a private channel is invisible to a non-member: absent from the list, 404 on read and on join', async () => {
    const created = await request(mira()).post('/api/social/channels').send({ name: 'Staff', privacy: 'private' });
    expect(created.status).toBe(201);
    expect(created.body.channel.privacy).toBe('private');
    const list = await request(sana()).get('/api/social/channels');
    expect(list.body.channels.map((c: { slug: string }) => c.slug)).not.toContain('staff');
    expect((await request(sana()).get('/api/social/channels/staff')).status).toBe(404);
    expect((await request(sana()).post('/api/social/channels/staff/join')).status).toBe(404);
    expect((await request(sana()).get('/api/social/channels/moderators')).status).toBe(404);
  });
});

describe('GET /api/social/channels/:slug', () => {
  it('returns the channel, its members (owner first) and recent messages', async () => {
    const res = await request(sana()).get('/api/social/channels/general');
    expect(res.status).toBe(200);
    expect(res.body.channel.slug).toBe('general');
    expect(res.body.members[0]).toMatchObject({ userId: 'u-mira', displayName: 'Mira Okafor', role: 'owner' });
    expect(res.body.recent.length).toBe(socialChannelMessagesFixture.rows().filter((m) => m.channel === 'social:ch:general').length);
    expect(res.body.recent[0]).toMatchObject({ userId: 'u-mira', displayName: 'Mira Okafor' });
  });

  it('404s an unknown or malformed slug', async () => {
    expect((await request(sana()).get('/api/social/channels/no-such-channel')).status).toBe(404);
    expect((await request(sana()).get('/api/social/channels/Not_A_Slug')).status).toBe(404);
  });
});

describe('POST /api/social/channels/:slug/join and /leave', () => {
  it('join opens the channel to the guard; leave closes it again', async () => {
    const joined = await request(sana()).post('/api/social/channels/design-reviews/join');
    expect(joined.status).toBe(200);
    expect(joined.body.channel).toMatchObject({ joined: true, role: 'member' });
    expect(socialChat().membershipStore.isActiveMember('social:ch:design-reviews', 'u-sana')).toBe(true);
    // Joining twice is a no-op, not a second row.
    await request(sana()).post('/api/social/channels/design-reviews/join');
    expect(socialChannelMembersFixture.rows().filter((m) => m.channel === 'social:ch:design-reviews' && m.userId === 'u-sana')).toHaveLength(1);

    const left = await request(sana()).post('/api/social/channels/design-reviews/leave');
    expect(left.status).toBe(200);
    expect(left.body.channel).toMatchObject({ joined: false, role: null });
    expect(socialChat().membershipStore.isActiveMember('social:ch:design-reviews', 'u-sana')).toBe(false);
    // Re-joining restores the row rather than adding one.
    await request(sana()).post('/api/social/channels/design-reviews/join');
    expect(socialChat().membershipStore.isActiveMember('social:ch:design-reviews', 'u-sana')).toBe(true);
  });

  it('join 404s an unknown channel', async () => {
    expect((await request(sana()).post('/api/social/channels/nope/join')).status).toBe(404);
  });
});

describe('DMs', () => {
  it('GET /api/social/dms lists your conversations with the other person named', async () => {
    const res = await request(sana()).get('/api/social/dms');
    expect(res.status).toBe(200);
    expect(res.body.conversations).toEqual(expect.arrayContaining([
      expect.objectContaining({ channel: 'social:dm:u-lena:u-sana', peers: [{ userId: 'u-lena', displayName: 'Lena Brandt', avatarUrl: '/avatars/photos/u-lena.jpg' }], lastMessagePreview: 'Thanks Lena, will do.', lastMessageUserId: 'u-sana' }),
    ]));
    const miraDms = await request(mira()).get('/api/social/dms');
    expect(miraDms.body.conversations.map((c: { channel: string }) => c.channel)).toEqual(expect.arrayContaining(['social:dm:u-lena:u-mira']));
  });

  it('POST /api/social/dms opens the sorted lobby; refuses yourself and anyone outside the tenant', async () => {
    const res = await request(sana()).post('/api/social/dms').send({ userId: 'u-mira' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ channel: 'social:dm:u-mira:u-sana', peers: [{ userId: 'u-mira', displayName: 'Mira Okafor' }] });
    expect((await request(sana()).post('/api/social/dms').send({ userId: 'u-sana' })).status).toBe(400);
    expect((await request(sana()).post('/api/social/dms').send({})).status).toBe(400);
    // u-hr holds orgiq only.
    expect((await request(sana()).post('/api/social/dms').send({ userId: 'u-hr' })).status).toBe(404);
  });
});

describe('DM unread counts and POST /api/social/dms/read', () => {
  it('counts messages from the other person after your cursor and your own last message; reading clears it', async () => {
    // Sana answered Lena last, so she has read the thread; Lena has not read Mira's question.
    const sanaDms = await request(sana()).get('/api/social/dms');
    expect(sanaDms.body.conversations.find((c: { channel: string }) => c.channel === 'social:dm:u-lena:u-sana').unreadCount).toBe(0);
    const lenaDms = await request(lena()).get('/api/social/dms');
    const withMira = lenaDms.body.conversations.find((c: { channel: string }) => c.channel === 'social:dm:u-lena:u-mira');
    expect(withMira.unreadCount).toBe(1);

    const read = await request(lena()).post('/api/social/dms/read').send({ channel: 'social:dm:u-lena:u-mira' });
    expect(read.status).toBe(200);
    expect(socialReadCursorsFixture.rows()).toEqual([expect.objectContaining({ channel: 'social:dm:u-lena:u-mira', userId: 'u-lena' })]);
    const after = await request(lena()).get('/api/social/dms');
    expect(after.body.conversations.find((c: { channel: string }) => c.channel === 'social:dm:u-lena:u-mira').unreadCount).toBe(0);
  });

  it('refuses a DM that does not name you (404) and anything that is not a DM (400)', async () => {
    expect((await request(sana()).post('/api/social/dms/read').send({ channel: 'social:dm:u-lena:u-mira' })).status).toBe(404);
    expect((await request(sana()).post('/api/social/dms/read').send({ channel: 'social:ch:general' })).status).toBe(400);
    expect((await request(sana()).post('/api/social/dms/read').send({})).status).toBe(400);
  });
});

describe('the seeded messages', () => {
  it('carry ids that sort like their timestamps (chat-messages orders a channel by messageId)', () => {
    const rows = socialChannelMessagesFixture.rows();
    for (const channel of new Set(rows.map((m) => m.channel))) {
      const mine = rows.filter((m) => m.channel === channel);
      const byId = [...mine].sort((a, b) => a.id.localeCompare(b.id)).map((m) => m.id);
      const byTime = [...mine].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).map((m) => m.id);
      expect(byId).toEqual(byTime);
      // …and before any id the library mints now.
      for (const id of byId) expect(id < Date.now().toString(36)).toBe(true);
    }
  });
});

describe('GET /api/social/people', () => {
  it('is exactly the users holding a social grant', async () => {
    const res = await request(sana()).get('/api/social/people');
    expect(res.status).toBe(200);
    const ids = res.body.people.map((p: { userId: string }) => p.userId);
    expect(ids).toEqual(expect.arrayContaining(['u-mira', 'u-lena', 'u-sana', 'u-theo']));
    expect(ids).not.toContain('u-hr');
    // The cross-tenant platform operator holds a Social grant to administer the tenant; it is not a contact.
    expect(ids).not.toContain('u-operator');
    expect(res.body.people.find((p: { userId: string }) => p.userId === 'u-mira')).toEqual({ userId: 'u-mira', displayName: 'Mira Okafor', roles: ['community-admin'], avatarUrl: '/avatars/photos/u-mira.jpg' });
  });
});

// docs/demo-content-goal.md rule 4: a clone of a persona sees the persona's
// world. Membership and DM lobbies are keyed by user id, so before
// lib/record-owner.ts a clone of Mira was "not in #general" and a clone of
// Sana had no DMs. A clone maps only to its own persona: personas stay apart.
describe('an identity clone acts as its persona for membership and DMs', () => {
  const clone = (id: string, from: string, displayName: string, grants: Record<string, string[]>) => identityClonesFixture.rows().push({
    id, from, label: 'record-owner', displayName, email: null, personId: null, grants, epoch: 0,
    createdAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  afterEach(() => identityClonesFixture.reset());

  it('a clone of Sana reads her conversation fixtures under its own DM id, without moderator access', async () => {
    clone('u-sana-clone-1', 'u-sana', 'Sana Iqbal', { social: ['participant'] });
    const app = appAs('u-sana-clone-1', 'participant');
    const channels = await request(app).get('/api/social/channels');
    const general = channels.body.channels.find((c: { slug: string }) => c.slug === 'general');
    expect(general).toMatchObject({ joined: true });
    expect(channels.body.channels.map((c: { slug: string }) => c.slug)).not.toContain('moderators');
    const dms = await request(app).get('/api/social/dms');
    const dmChannels = dms.body.conversations.map((c: { channel: string }) => c.channel);
    expect(dmChannels).toContain('social:dm:u-lena:u-sana-clone-1');
    expect(dmChannels).not.toContain('social:dm:u-lena:u-sana');
    expect(chatGuardMember('social:ch:general', 'u-sana-clone-1')).toBe(true);
  });

  it('a clone of Lena is in #moderators; a clone of Sana is not (isolation between personas)', async () => {
    clone('u-lena-clone-1', 'u-lena', 'Lena Brandt', { social: ['moderator'] });
    clone('u-sana-clone-2', 'u-sana', 'Sana Iqbal', { social: ['participant'] });
    const mod = await request(appAs('u-lena-clone-1', 'moderator')).get('/api/social/channels');
    expect(mod.body.channels.map((c: { slug: string }) => c.slug)).toContain('moderators');
    expect(chatGuardMember('social:ch:moderators', 'u-lena-clone-1')).toBe(true);
    expect(chatGuardMember('social:ch:moderators', 'u-sana-clone-2')).toBe(false);
    // An id that merely looks like a clone, with no live clone row, is nobody's persona.
    expect(chatGuardMember('social:ch:moderators', 'u-lena-clone-dead')).toBe(false);
  });
});

function chatGuardMember(channel: string, userId: string): boolean {
  return socialChat().membershipStore.isActiveMember(channel, userId);
}

// Ledger S-2 (audit CM-7): a channel is renamed, re-described, archived with a
// reason and restored by its owner or a tenant admin; never deleted.
describe('managing a channel (S-2)', () => {
  it('refuses a rename by a member who is not its owner, and by a moderator who does not own it', async () => {
    const res = await request(sana()).patch('/api/social/channels/general').send({ name: 'Front door' });
    expect(res.status).toBe(403);
    const mod = await request(lena()).patch('/api/social/channels/general').send({ name: 'Front door' });
    expect(mod.status).toBe(403);
    expect(socialChannelsFixture.rows().find((r) => r.slug === 'general')!.name).toBe('General');
  });

  it('refuses a session parked in another tenant (the tenant gate), and an unknown channel with 404', async () => {
    const res = await request(appAs('u-theo', 'member', 'orgiq')).patch('/api/social/channels/general').send({ name: 'Elsewhere' });
    expect(res.status).toBe(403);
    expect((await request(mira()).patch('/api/social/channels/no-such').send({ name: 'x' })).status).toBe(404);
  });

  it('lets the owner rename and re-describe it: the slug stays, the handle follows the name, the channel says so', async () => {
    const res = await request(lena()).patch('/api/social/channels/design-reviews').send({ name: 'Design crit', description: 'Weekly crit.' });
    expect(res.status).toBe(200);
    expect(res.body.channel).toMatchObject({ slug: 'design-reviews', name: 'Design crit', handle: 'design-crit', description: 'Weekly crit.', mayManage: true });
    const notice = socialChannelMessagesFixture.rows().filter((m) => m.channel === 'social:ch:design-reviews').pop()!;
    expect(notice.message).toBe('renamed the channel to #design-crit');
    expect(notice.metadata?.['channelNotice']).toMatchObject({ kind: 'renamed', to: 'Design crit' });
    // A name whose handle another channel already uses is refused.
    expect((await request(lena()).patch('/api/social/channels/design-reviews').send({ name: 'General' })).status).toBe(409);
  });

  it('lets a tenant admin manage a channel she does not own', async () => {
    const res = await request(mira()).patch('/api/social/channels/design-reviews').send({ description: 'Reviews, async first.' });
    expect(res.status).toBe(200);
    expect(res.body.channel.description).toBe('Reviews, async first.');
  });

  it('archives with a reason: listed as archived, joins refused, renames refused; restore reopens it', async () => {
    expect((await request(sana()).post('/api/social/channels/general/archive').send({ reason: 'Moved' })).status).toBe(403);
    expect((await request(mira()).post('/api/social/channels/general/archive').send({})).status).toBe(400);
    const res = await request(mira()).post('/api/social/channels/general/archive').send({ reason: 'Moved to #announcements' });
    expect(res.status).toBe(200);
    expect(res.body.channel).toMatchObject({ archivedBy: 'u-mira', archiveReason: 'Moved to #announcements' });
    expect(res.body.channel.archivedAt).toBeTruthy();
    // Still listed and readable to its members.
    const list = await request(sana()).get('/api/social/channels');
    expect(list.body.channels.find((c: { slug: string }) => c.slug === 'general').archivedAt).toBeTruthy();
    expect((await request(sana()).get('/api/social/channels/general')).status).toBe(200);
    // Nobody joins an archived channel; nobody renames it before it is restored.
    socialChannelMembersFixture.rows().filter((m) => m.channel === 'social:ch:general' && m.userId === 'u-sana').forEach((m) => { m.removedAt = '2026-01-01T00:00:00.000Z'; });
    expect((await request(sana()).post('/api/social/channels/general/join')).status).toBe(409);
    expect((await request(mira()).patch('/api/social/channels/general').send({ name: 'Lobby' })).status).toBe(409);
    const restored = await request(mira()).post('/api/social/channels/general/restore');
    expect(restored.status).toBe(200);
    expect(restored.body.channel).toMatchObject({ archivedAt: null, archivedBy: null, archiveReason: null });
    expect((await request(sana()).post('/api/social/channels/general/join')).status).toBe(200);
  });
});

// Ledger S-2 (audit CM-24, CM-36): a channel's members are added and removed by
// its owner or a Social admin; the last owner hands ownership over before they
// can leave or be removed; the channel's last member leaving archives it.
describe('a channel\'s members (S-2)', () => {
  const active = (slug: string) => socialChannelMembersFixture.rows().filter((m) => m.channel === `social:ch:${slug}` && !m.removedAt);
  const lastNotice = (slug: string) => socialChannelMessagesFixture.rows().filter((m) => m.channel === `social:ch:${slug}`).pop()!;

  it('the owner adds a person to a private channel: she can read it and it is in her list; the channel says so', async () => {
    expect((await request(sana()).get('/api/social/channels/moderators')).status).toBe(404);
    const res = await request(lena()).post('/api/social/channels/moderators/members').send({ userIds: ['u-sana'] });
    expect(res.status).toBe(200);
    expect(res.body.members.map((m: { userId: string }) => m.userId)).toContain('u-sana');
    expect((await request(sana()).get('/api/social/channels/moderators')).status).toBe(200);
    expect((await request(sana()).get('/api/social/channels')).body.channels.map((c: { slug: string }) => c.slug)).toContain('moderators');
    expect(lastNotice('moderators').metadata?.['channelNotice']).toMatchObject({ kind: 'members-added', userIds: ['u-sana'] });
  });

  it('refuses adds and removals by a member who does not manage it, and unknown people', async () => {
    expect((await request(sana()).post('/api/social/channels/general/members').send({ userIds: ['u-vera'] })).status).toBe(403);
    expect((await request(sana()).delete('/api/social/channels/general/members/u-theo')).status).toBe(403);
    expect((await request(mira()).post('/api/social/channels/general/members').send({ userIds: ['u-nobody'] })).status).toBe(400);
    expect((await request(mira()).post('/api/social/channels/general/members').send({})).status).toBe(400);
  });

  it('the owner removes a member: she can no longer read the private channel', async () => {
    await request(lena()).post('/api/social/channels/moderators/members').send({ userIds: ['u-sana'] });
    const res = await request(lena()).delete('/api/social/channels/moderators/members/u-sana');
    expect(res.status).toBe(200);
    expect(socialChat().membershipStore.isActiveMember('social:ch:moderators', 'u-sana')).toBe(false);
    expect((await request(sana()).get('/api/social/channels/moderators')).status).toBe(404);
    expect(lastNotice('moderators').metadata?.['channelNotice']).toMatchObject({ kind: 'member-removed', userId: 'u-sana' });
  });

  it('the last owner can neither leave nor be removed while others remain', async () => {
    const leave = await request(lena()).post('/api/social/channels/moderators/leave');
    expect(leave.status).toBe(409);
    expect(leave.body.error).toMatch(/owner/);
    expect((await request(mira()).delete('/api/social/channels/general/members/u-mira')).status).toBe(409);
    expect(socialChat().membershipStore.isActiveMember('social:ch:moderators', 'u-lena')).toBe(true);
  });

  it('hands ownership to another member, recorded in the channel; then the old owner may leave', async () => {
    expect((await request(sana()).post('/api/social/channels/general/owner').send({ userId: 'u-sana' })).status).toBe(403);
    expect((await request(lena()).post('/api/social/channels/moderators/owner').send({ userId: 'u-sana' })).status).toBe(400);
    const res = await request(lena()).post('/api/social/channels/moderators/owner').send({ userId: 'u-mira' });
    expect(res.status).toBe(200);
    const roles = Object.fromEntries(active('moderators').map((m) => [m.userId, m.role]));
    expect(roles).toEqual({ 'u-lena': 'member', 'u-mira': 'owner' });
    expect(lastNotice('moderators').metadata?.['channelNotice']).toMatchObject({ kind: 'owner-handed', from: 'u-lena', to: 'u-mira' });
    expect((await request(lena()).post('/api/social/channels/moderators/leave')).status).toBe(200);
  });

  it('the channel\'s last member leaving archives it with the reason "last member left"', async () => {
    await request(lena()).post('/api/social/channels/moderators/owner').send({ userId: 'u-mira' });
    await request(lena()).post('/api/social/channels/moderators/leave');
    const res = await request(mira()).post('/api/social/channels/moderators/leave');
    expect(res.status).toBe(200);
    const row = socialChannelsFixture.rows().find((r) => r.slug === 'moderators')!;
    expect(row.archivedAt).toBeTruthy();
    expect(row.archiveReason).toBe('last member left');
  });
});

// Audit CM-6: a channel row carries its unread count, counted the way a DM's is
// (messages from others after your read cursor), and opening it clears the count.
describe('a channel\'s unread count (CM-6)', () => {
  const unreadOf = async (app: express.Express, slug: string) =>
    ((await request(app).get('/api/social/channels')).body.channels as Array<{ slug: string; unreadCount?: number }>).find((c) => c.slug === slug);
  let tick = 0;
  // Each line a second later than the last, all after the read cursor set "now".
  const post = (userId: string, text: string, channel = 'social:ch:general') => postThreadMessage({
    id: `unread-${userId}-${++tick}`, clientId: 'test', channel, userId, message: text, timestamp: new Date(Date.now() + 1000 * tick).toISOString() });

  it('counts others\' messages after the cursor, not your own; reading the channel clears it', async () => {
    expect((await request(sana()).post('/api/social/channels/general/read')).status).toBe(200);
    expect((await unreadOf(sana(), 'general'))?.unreadCount).toBe(0);
    await post('u-theo', 'a new line from Theo');
    await post('u-sana', 'Sana\'s own');
    // Sana's own later message moves her floor past Theo's, as in a DM.
    expect((await unreadOf(sana(), 'general'))?.unreadCount).toBe(0);
    await post('u-theo', 'and another line after hers');
    expect((await unreadOf(sana(), 'general'))?.unreadCount).toBe(1);
    const read = await request(sana()).post('/api/social/channels/general/read');
    expect(read.status).toBe(200);
    expect(read.body.readAt).toBeTruthy();
  });

  it('an archived channel carries no count; reading a channel you are not in is refused', async () => {
    expect((await unreadOf(mira(), 'general'))?.unreadCount).toEqual(expect.any(Number));
    expect((await request(mira()).post('/api/social/channels/general/archive').send({ reason: 'Moved' })).status).toBe(200);
    expect((await unreadOf(mira(), 'general'))?.unreadCount).toBeUndefined();
    expect((await request(sana()).post('/api/social/channels/moderators/read')).status).toBe(404);
  });
});

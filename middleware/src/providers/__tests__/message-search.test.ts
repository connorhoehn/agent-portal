// Work's search over chat messages (S-5): Social's own index, read as the reader
// under Social's read authority, so Work finds only what the Communication rail
// would already show them.
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true, agentcore: true, guardrails: true, cloudwatch: true } } }));
jest.mock('../../lib/authz.js', () => ({ isAllowed: jest.fn(async () => true) }));
jest.mock('../../lib/social-authority.js', () => ({ currentSocialActionSession: jest.fn() }));
import { AppError } from '../../lib/async-handler.js';
import { currentSocialActionSession } from '../../lib/social-authority.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { __resetSearchIndex } from '../../lib/search-index/registry.js';
import { listMessageSearchRecords, resolveMessageSearchRecord, workHref } from '../message-search.js';

const reader = (sub: string, social: string[] = ['participant']) => ({ sub, tenant: 'orgiq', role: 'org-leader', grants: { orgiq: ['org-leader'], ...(social.length ? { social } : {}) } });
const live = currentSocialActionSession as jest.Mock;

beforeEach(() => {
  fixtureRegistry.resetAll(); __resetSearchIndex();
  live.mockReset();
  live.mockImplementation(async (s: { grants?: Record<string, string[]> }) => {
    if (!s.grants?.['social']?.length) throw new AppError(403, 'Your Social grants do not allow this action');
    return s;
  });
});

test('a message in a public channel is found, and links into Work\'s Communication section', async () => {
  const { records, partial } = await listMessageSearchRecords(reader('u-lena'), 'keyboard arrived');
  const hit = records.find(r => r.title.includes('The keyboard arrived'));
  expect(hit).toMatchObject({ type: 'message', href: '/iq/communication/channels/random' });
  expect(hit?.subtitle).toContain('#random');
  expect(partial).toEqual([]);
  expect(live).toHaveBeenCalledWith(expect.objectContaining({ sub: 'u-lena' }), 'ViewSocial');
});

test('a private channel\'s messages are found by its members only', async () => {
  const q = 'moderators two reports on the same thread';
  const member = (await listMessageSearchRecords(reader('u-lena'), q)).records.filter(r => r.id.includes('moderators'));
  expect(member.length).toBeGreaterThan(0);
  const outsider = (await listMessageSearchRecords(reader('u-sana'), q)).records.filter(r => r.id.includes('moderators'));
  expect(outsider).toEqual([]);
  // Resolving the member's hit by id as the outsider is refused the same way.
  expect(await resolveMessageSearchRecord(reader('u-sana'), member[0]!.id)).toBeNull();
  expect(await resolveMessageSearchRecord(reader('u-lena'), member[0]!.id)).toMatchObject({ type: 'message', id: member[0]!.id });
});

test('a DM\'s messages are found by its participants only', async () => {
  const q = 'lightning talk slot confirmed';
  expect((await listMessageSearchRecords(reader('u-lena'), q)).records.some(r => r.id.includes('social:dm:u-lena:u-sana'))).toBe(true);
  expect((await listMessageSearchRecords(reader('u-theo'), q)).records.some(r => r.id.includes('social:dm:u-lena:u-sana'))).toBe(false);
});

test('no Social grant, or a grant revoked since sign-in, searches no messages and is not a partial read', async () => {
  expect(await listMessageSearchRecords(reader('u-lena', []), 'keyboard arrived')).toEqual({ records: [], partial: [] });
  expect(live).not.toHaveBeenCalled();
  live.mockRejectedValueOnce(new AppError(403, 'Your Social grants do not allow this action'));
  expect(await listMessageSearchRecords(reader('u-lena'), 'keyboard arrived')).toEqual({ records: [], partial: [] });
  live.mockRejectedValueOnce(new AppError(403, 'Your Social grants do not allow this action'));
  expect(await resolveMessageSearchRecord(reader('u-lena'), 'social:ch:random|r13')).toBeNull();
});

test('an empty query lists no messages', async () => {
  expect((await listMessageSearchRecords(reader('u-lena'), '  ')).records).toEqual([]);
  expect(live).not.toHaveBeenCalled();
});

test('Social links move into the Communication section', () => {
  expect(workHref('/social/channels/random')).toBe('/iq/communication/channels/random');
  expect(workHref('/social/dms/social%3Adm%3Aa%3Ab')).toBe('/iq/communication/dms/social%3Adm%3Aa%3Ab');
  expect(workHref('/social/rooms')).toBe('/iq/communication');
});

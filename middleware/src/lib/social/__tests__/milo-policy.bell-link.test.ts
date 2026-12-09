// The bell's link for a Social call (ledger AU-13): Work's /iq/meetings/<callId> is outside the Social tenant, so a Social-only person
// was sent to a page they may not open (and the notification service refuses the link). A channel's, a direct message's and a room's
// call each link to Social's own meeting page; a Work call still links to Work's. The real tenant check judges every link sent.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => null) }));
jest.mock('../../call-chat.js', () => ({ callChatRuntime: () => ({ seatedUsers: async () => [] }) }));
jest.mock('../../meeting-assistant/chat.js', () => ({ nameOf: async (id: string) => id }));
const mockSent: Array<{ users: string[]; input: { action?: { href?: string } } }> = [];
jest.mock('../../social-notify.js', () => {
  const real = jest.requireActual('../../social-notify.js');
  return { ...real, notify: async (users: string[], input: never) => { mockSent.push({ users, input }); return users; } };
});

import { hrefInsideTenant } from '../../social-notify.js';
import { notifyMinutesReady } from '../../meeting-assistant/minutes-service.js';
import { forgetProposalNotices, notifyProposalNeeds } from '../../meeting-assistant/proposal-notify.js';
import { buildProposal } from '../../meeting-assistant/proposals.js';
import { MemoryAssistantStore } from '../../meeting-assistant/store.js';
import { setAssistantStore } from '../../meeting-assistant/store-select.js';
import type { MinutesRecord } from '../../meeting-assistant/types.js';
import { registerSocialMiloPolicy, unregisterSocialMiloPolicy } from '../milo-policy.js';

const LOBBIES = ['social:ch:general', 'social:dm:u-lena:u-mira', 'social:room:r-standup'] as const;
let store: MemoryAssistantStore;

const minutes = (over: Partial<MinutesRecord> = {}): MinutesRecord => ({
  callId: 'call-s', tenant: 'social', lobby: 'social:ch:general', initiativeId: null, callName: 'Huddle', startedAt: 0, endedAt: 1, invitedBy: 'u-lena', attendees: ['u-lena', 'u-mira'],
  summary: 's', decisions: [], actionItems: [], topics: [], lineCount: 1, truncated: false, writer: 'scripted', createdAt: 1, ...over,
});

beforeEach(() => { mockSent.length = 0; forgetProposalNotices(); store = new MemoryAssistantStore(); setAssistantStore(store); registerSocialMiloPolicy(); });
afterEach(() => unregisterSocialMiloPolicy());
afterAll(() => setAssistantStore(null));

it.each(LOBBIES)('"Minutes are ready" for a call in %s links to Social\'s meeting page', async (lobby) => {
  const m = minutes({ callId: `call ${lobby}`, lobby });
  await store.putMinutes(m);
  await notifyMinutesReady(m);
  expect(mockSent).toHaveLength(1);
  const href = mockSent[0]!.input.action!.href;
  expect(href).toBe(`/social/meetings/${encodeURIComponent(`call ${lobby}`)}`);
  expect(hrefInsideTenant('social', href)).toBe(true);
});

it('a proposal that needs someone, in a Social call, links inside the Social tenant', async () => {
  await store.create({ callId: 'call-s', tenant: 'social', lobby: 'social:ch:general', initiativeId: null, state: 'left', invitedBy: 'u-lena', invitedAt: 0, pausedBy: null, leftAt: 5, leftBy: 'u-lena',
    acked: [], attendees: [], presentAtInvite: [], requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [] } as never);
  const p = buildProposal({ id: 'p1', callId: 'call-s', tenant: 'social', statement: 'x', outcome: { kind: 'decision', initiativeId: null }, named: ['u-mira'], executor: 'u-lena', source: 'dev', at: 1 } as never);
  await notifyProposalNeeds(p, new Set());
  expect(mockSent).toHaveLength(1);
  expect(mockSent[0]!.input.action!.href).toBe('/social/meetings/call-s');
  expect(hrefInsideTenant('social', mockSent[0]!.input.action!.href)).toBe(true);
});

it('a Work call still links to Work\'s meeting page', async () => {
  const work = minutes({ callId: 'call-w', tenant: 'orgiq', lobby: 'orgiq:initiative:p-auth' });
  await store.putMinutes(work);
  await notifyMinutesReady(work);
  expect(mockSent[0]!.input.action!.href).toBe('/iq/meetings/call-w');
});

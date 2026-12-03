// P-28 (audit AU-13): the candidate's socket reads no internal user id. The gateway's aliasing hooks
// (invite/aliases.ts, wired in lib/realtime-gateway.ts) turn every panel id in a frame bound for the guest into
// an opaque per-seat alias, the room answer names the lead by the same alias, and the guest's own frames are
// turned back before any service reads them. Staff sockets are untouched.
jest.mock('../../../../config.js', () => ({ config: { region: 'us-east-1', aurora: {}, auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true } } }));

import { InMemoryGuestAliasStore } from '@connorhoehn/realtime-modules/server';
import { guestAliasFor, guestScopeOfContext, interviewGuestAliasing, setGuestAliasStore } from '../aliases.js';
import { GUEST_ROLE } from '../guest.js';

const IV = 'iv-p28';
const LEAD = 'u-hugo';
const PANEL = 'u-wen';
const guestCtx = { userId: 'guest:inv-p28', role: GUEST_ROLE, org: 'interviews', tenants: [], guest: { interviewId: IV, inviteId: 'inv-p28', session: 's-1' } };
const staffCtx = { userId: PANEL, role: 'recruiter', org: 'interviews', tenants: ['interviews'] };
const lobbyName = `interviews:interview:${IV}`;

const frames = [
  { type: 'call', action: 'invite', data: { callId: 'c-1', lobbyName, callerId: LEAD, targetUserIds: ['guest:inv-p28', PANEL] } },
  { type: 'call', action: 'participant-state', data: { callId: 'c-1', lobbyName, callerId: LEAD, participantId: `${LEAD}-k3j2:screen`, displayName: 'Hugo' } },
  { type: 'call', action: 'lobby-occupancy', data: { lobbyName, active: true, callId: 'c-1', participantUserIds: [LEAD, PANEL, 'agent:meeting-assistant'], participantCount: 3, callerId: LEAD } },
  { type: 'call', action: 'user-status', data: { callId: 'c-1', lobbyName, callerId: LEAD, userId: PANEL, status: 'left' } },
  { type: 'chat', action: 'message', channel: `${lobbyName}:chat`, message: { id: 'm-1', userId: LEAD, text: 'Welcome' } },
];

beforeEach(() => setGuestAliasStore(new InMemoryGuestAliasStore()));

test('the candidate reads no panel member’s user id in any call or chat frame, and the lead by the room answer’s alias', async () => {
  const filter = interviewGuestAliasing().filterClientMessage();
  const seen = await Promise.all(frames.map((message) => filter({ clientId: 'c-guest', message, ctx: guestCtx })));
  const text = JSON.stringify(seen);
  expect(text).not.toMatch(/u-hugo|u-wen/);
  // Its own id and Milo's public seat stay as they are.
  expect(text).toContain('guest:inv-p28');
  expect(text).toContain('agent:meeting-assistant');
  const leadAlias = await guestAliasFor({ interviewId: IV, inviteId: 'inv-p28' }, LEAD);
  expect((seen[0] as { data: { callerId: string } }).data.callerId).toBe(leadAlias);
  expect(text).toContain(`${leadAlias}-k3j2:screen`);
});

test('a staff socket reads the very frames it read before', async () => {
  const filter = interviewGuestAliasing().filterClientMessage();
  for (const message of frames) expect(await filter({ clientId: 'c-staff', message, ctx: staffCtx })).toBe(message);
  expect(guestScopeOfContext(staffCtx)).toBeNull();
});

test('the candidate addressing the lead by alias reaches the lead’s user id on the server side', async () => {
  const aliasing = interviewGuestAliasing();
  const leadAlias = await guestAliasFor({ interviewId: IV, inviteId: 'inv-p28' }, LEAD);
  const back = await aliasing.transformInbound({ clientId: 'c-guest', ctx: guestCtx, message: { service: 'call', action: 'accepted', callId: 'c-1', targetUserIds: [leadAlias] } });
  expect(back).toEqual({ service: 'call', action: 'accepted', callId: 'c-1', targetUserIds: [LEAD] });
});

test('two candidates read different aliases for the same lead; a malformed guest claim is still aliased', async () => {
  const a = await guestAliasFor({ interviewId: IV, inviteId: 'inv-a' }, LEAD);
  const b = await guestAliasFor({ interviewId: IV, inviteId: 'inv-b' }, LEAD);
  expect(a).not.toBe(b);
  expect(guestScopeOfContext({ userId: 'guest:inv-x' })).toMatch(/^interviews:unbound:/);
});

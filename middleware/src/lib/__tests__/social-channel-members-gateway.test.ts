// A Social channel's members at the gateway (ledger S-2, audit CM-24), over a
// real http.Server and raw `ws` clients with real realtime tokens, on the memory
// chat backend whose `social:` rows are the registered fixtures (harness copied
// from realtime-gateway-tenants.test.ts).

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', aurora: {}, auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
}));
jest.mock('../role-registry.js', () => ({ roleRegistry: () => [
  { id: 'participant', tenant: 'social', capabilities: ['ViewSocial', 'PostMessage', 'StartCall'] },
  { id: 'moderator', tenant: 'social', capabilities: ['ViewSocial', 'PostMessage', 'StartCall'] },
  { id: 'community-admin', tenant: 'social', capabilities: ['ViewSocial', 'PostMessage', 'StartCall'] },
] }));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { attachRealtimeGateway, REALTIME_GATEWAY_PATH } from '../realtime-gateway.js';
import { signRealtimeToken, realtimeClaims } from '../realtime-token.js';
import type { Session } from '../session.js';
import { socialChannelMembersFixture, socialChannelMessagesFixture } from '../../mock/social-channels.js';


const SECRET = 'test-realtime-secret';
type Frame = Record<string, unknown> & { type?: string; action?: string; code?: string };
type Open = { ws: WebSocket; frames: Frame[] };

let server: http.Server;
let port: number;
let dispose: () => Promise<void>;
const prevSecret = process.env['REALTIME_JWT_SECRET'];
const sockets: WebSocket[] = [];

beforeAll(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  process.env['REALTIME_JWT_SECRET'] = SECRET;
  server = http.createServer((_req, res) => { res.statusCode = 404; res.end(); });
  dispose = attachRealtimeGateway(server, { redisUrl: null, pingIntervalMs: 0 }).dispose;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const ws of sockets) ws.terminate();
  await dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  socialChannelMembersFixture.reset();
  socialChannelMessagesFixture.reset();
  if (prevSecret === undefined) delete process.env['REALTIME_JWT_SECRET'];
  else process.env['REALTIME_JWT_SECRET'] = prevSecret;
});

function session(sub: string, name: string, tenant: string, grants: Record<string, string[]>): Session {
  return { sub, name, role: grants[tenant]?.[0] ?? 'member', tenant, grants, iat: Math.floor(Date.now() / 1000) } as Session;
}

async function connect(s: Session): Promise<Open> {
  const { token } = await signRealtimeToken(realtimeClaims(s), SECRET);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${REALTIME_GATEWAY_PATH}`, ['bearer-token-v1', token]);
    sockets.push(ws);
    const frames: Frame[] = [];
    ws.on('message', (data) => frames.push(JSON.parse(String(data)) as Frame));
    ws.on('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
    ws.on('error', reject);
    ws.on('open', () => {
      const start = Date.now();
      const tick = setInterval(() => {
        if (frames.some((f) => f.type === 'session')) { clearInterval(tick); resolve({ ws, frames }); }
        else if (Date.now() - start > 2_000) { clearInterval(tick); reject(new Error('no session frame')); }
      }, 10);
    });
  });
}

const send = (o: Open, frame: Record<string, unknown>) => o.ws.send(JSON.stringify(frame));
const settle = (ms = 200) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 2_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting for a frame');
    await new Promise((r) => setTimeout(r, 10));
  }
}
const denied = (o: Open) => o.frames.filter((f) => f.type === 'error' && f.code === 'AUTHZ_CHANNEL_DENIED');
const chatMessages = (o: Open, channel: string) => o.frames
  .filter((f) => f.type === 'chat' && f.action === 'message' && (f['message'] as { channel?: string } | undefined)?.channel === channel)
  .map((f) => f['message'] as { message: string; userId?: string });
// Ledger S-2 (audit CM-24): a member removed from a private channel through the
// portal's route reads nothing more of it at the gateway, at once; and the
// library's own addMembers / removeMember frames are refused on Social channels
// (the route keeps the last owner from going, the library does not).
import { socialChat } from '../social-chat.js';

const MODS = 'social:ch:moderators';
const lena = () => session('u-lena', 'Lena Brandt', 'social', { social: ['moderator'] });
const mira = () => session('u-mira', 'Mira Okafor', 'social', { social: ['community-admin'] });

describe('a removed member at the gateway', () => {
  it('reads the private channel while a member; after removal, no new message reaches her and history is refused', async () => {
    const L = await connect(lena());
    const M = await connect(mira());
    try {
      send(L, { service: 'chat', action: 'join', channel: MODS });
      send(M, { service: 'chat', action: 'join', channel: MODS });
      await settle();
      send(L, { service: 'chat', action: 'send', channel: MODS, message: 'before' });
      await until(() => chatMessages(M, MODS).some((m) => m.message === 'before'));
      // What DELETE /channels/moderators/members/u-mira writes (routes/social.ts).
      const row = await socialChat().membershipStore.getMember(MODS, 'u-mira');
      await socialChat().membershipStore.putMember({ ...row!, removedAt: new Date().toISOString() });
      expect(socialChat().membershipStore.isActiveMember(MODS, 'u-mira')).toBe(false);
      await settle(300);
      send(L, { service: 'chat', action: 'send', channel: MODS, message: 'after' });
      await until(() => chatMessages(L, MODS).some((m) => m.message === 'after'));
      await settle(300);
      expect(chatMessages(M, MODS).some((m) => m.message === 'after')).toBe(false);
      const before = denied(M).length;
      send(M, { service: 'chat', action: 'history', channel: MODS, limit: 10 });
      await until(() => denied(M).length > before);
    } finally { for (const o of [L, M]) o.ws.close(); }
  });

  it('refuses the library\'s addMembers and removeMember frames on a Social channel', async () => {
    const L = await connect(lena());
    try {
      send(L, { service: 'chat', action: 'join', channel: MODS });
      await settle();
      send(L, { service: 'chat', action: 'removeMember', channel: MODS, userId: 'u-lena' });
      send(L, { service: 'chat', action: 'addMembers', channel: MODS, userIds: ['u-sana'], history: { mode: 'none' } });
      await until(() => L.frames.filter((f) => f.type === 'error' && f.code === 'SOCIAL_CHANNEL_MEMBERS_BY_ROUTE').length >= 2);
      expect(socialChat().membershipStore.isActiveMember(MODS, 'u-lena')).toBe(true);
      expect(socialChat().membershipStore.isActiveMember(MODS, 'u-sana')).toBe(false);
    } finally { L.ws.close(); }
  });
});

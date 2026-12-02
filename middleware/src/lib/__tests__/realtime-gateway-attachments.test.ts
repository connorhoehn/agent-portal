// Reactions and file uploads on the realtime gateway (parity gaps #2, #9):
// a member may subscribe, react, request an upload and move its bytes; a
// cross-tenant caller is refused at every step (the router's channelGuard,
// reached with the `reactions:` prefix stripped); size and type limits hold.

// Real Cedar seed roles: tenant channel families ask ViewAssessment etc. (lib/tenant-channels.ts).
jest.mock('../role-registry.js', () => ({ roleRegistry: () => jest.requireActual('../../test-support/seed-roles').seedRoleRegistry() }));
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
}));

import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { attachRealtimeGateway, authenticateGatewayUpgrade, REALTIME_GATEWAY_PATH } from '../realtime-gateway.js';
import { channelGuards } from '../gateway/authority.js';
import { baseChannel } from '@connorhoehn/realtime-modules/server';
import { createUploadsRouter, gatewayUploadConfig, resetGatewayUploadBackendForTests, sizeInWords, uploadTypeAllowed } from '../gateway-attachments.js';
import { rejectUnsupportedUpgrades } from '../unsupported-upgrades.js';
import { signRealtimeToken, realtimeClaims } from '../realtime-token.js';
import type { Session } from '../session.js';
import { getUser } from '../../providers/identity.js';

const SECRET = 'test-realtime-secret';
const UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-uploads-'));
const MAX = 64;
const DOC_CHANNEL = 'assessment:doc:page:100002';
const PRESENCE_CHANNEL = 'assessment:knowledge:confluence-eng';
type Frame = Record<string, unknown> & { type?: string; action?: string; code?: string };
type Open = { ws: WebSocket; frames: Frame[] };

let server: http.Server;
let port: number;
let dispose: () => Promise<void>;
const prevSecret = process.env['REALTIME_JWT_SECRET'];
const sockets: WebSocket[] = [];

beforeAll(async () => {
  process.env['REALTIME_JWT_SECRET'] = SECRET;
  process.env['GATEWAY_UPLOAD_DIR'] = UPLOAD_DIR;
  process.env['GATEWAY_UPLOAD_MAX_BYTES'] = String(MAX);
  resetGatewayUploadBackendForTests();
  const app = express();
  app.use('/api/uploads', createUploadsRouter(
    token => authenticateGatewayUpgrade({ headers: { 'sec-websocket-protocol': `bearer-token-v1, ${token}` } } as never),
    channelGuards,
    gatewayUploadConfig(),
    // Stands in for the signed session cookie: the header names whose session it is.
    async req => tokens.get(req.get('x-test-session') ?? '') ?? null));
  server = http.createServer(app);
  const handle = attachRealtimeGateway(server, { redisUrl: null, pingIntervalMs: 0 });
  dispose = handle.dispose;
  rejectUnsupportedUpgrades(server, { allowPaths: [REALTIME_GATEWAY_PATH] });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const ws of sockets) ws.terminate();
  await dispose();
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (prevSecret === undefined) delete process.env['REALTIME_JWT_SECRET'];
  else process.env['REALTIME_JWT_SECRET'] = prevSecret;
});

let warn: jest.SpyInstance;
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { warn.mockRestore(); });

const tokens = new Map<string, string>();
async function connectAs(sub: string, name: string, tenant: string): Promise<Open> {
  const user = await getUser(sub, { authoritative: true });
  const session = { sub, name, role: user?.grants[tenant]?.[0], tenant, grants: user?.grants ?? {}, epoch: user?.epoch ?? 0, iat: Math.floor(Date.now() / 1000) } as Session;
  const { token } = await signRealtimeToken(realtimeClaims(session), SECRET);
  tokens.set(sub, token);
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
const chatFrames = (o: Open) => o.frames.filter((f) => f.type === 'chat');
const messageTexts = (o: Open) => chatFrames(o).map((f) => JSON.stringify(f)).join('\n');

let theo: Open;
let farah: Open;
let jonas: Open;
beforeEach(async () => {
  theo = await connectAs('u-theo', 'Theo Orgiq', 'orgiq');
  farah = await connectAs('u-farah', 'Farah Assessor', 'assessment');
  jonas = await connectAs('u-jonas', 'Jonas Assessor', 'assessment');
});
afterEach(() => { for (const o of [theo, farah, jonas]) o.ws.close(); });

const REACTIONS = `reactions:${DOC_CHANNEL}`;
const reactionFrames = (o: Open, action: string) => o.frames.filter((f) => f.type === 'reaction' && f.action === action);

describe('reactions', () => {
  it('fan out between members of the channel and persist a targeted one for a later subscriber', async () => {
    send(farah, { service: 'reaction', action: 'subscribe', channel: DOC_CHANNEL });
    send(jonas, { service: 'reaction', action: 'subscribe', channel: DOC_CHANNEL });
    await settle();
    send(farah, { service: 'reaction', action: 'send', channel: DOC_CHANNEL, emoji: '👍', targetId: 'm-1' });
    await until(() => reactionFrames(jonas, 'reaction_received').length > 0);
    expect(JSON.stringify(reactionFrames(jonas, 'reaction_received')[0])).toContain('m-1');
    expect(denied(farah)).toHaveLength(0);
    const late = await connectAs('u-farah', 'Farah Assessor', 'assessment');
    send(late, { service: 'reaction', action: 'subscribe', channel: DOC_CHANNEL });
    await until(() => JSON.stringify(late.frames).includes('m-1'));
    late.ws.close();
  });

  it('refuse another tenant: no subscribe, no send, nothing reaches the members', async () => {
    send(jonas, { service: 'reaction', action: 'subscribe', channel: DOC_CHANNEL });
    await settle();
    send(theo, { service: 'reaction', action: 'subscribe', channel: DOC_CHANNEL });
    send(theo, { service: 'reaction', action: 'send', channel: DOC_CHANNEL, emoji: '🔥', targetId: 'm-9' });
    await settle(400);
    expect(JSON.stringify(theo.frames)).toContain('AUTHZ_CHANNEL_DENIED');
    expect(reactionFrames(jonas, 'reaction_received').filter((f) => JSON.stringify(f).includes('m-9'))).toHaveLength(0);
    expect(REACTIONS.startsWith('reactions:')).toBe(true);
  });
});

describe('uploads', () => {
  const request = async (o: Open, channel: string, id: string, size: number) => {
    send(o, { service: 'fileupload', action: 'request-upload', channel, id, filename: 'note.png', size });
  };
  const put = (sub: string, uploadUrl: string, body: Buffer | string, type = 'image/png') =>
    fetch(`http://127.0.0.1:${port}${uploadUrl}`, { method: 'PUT', headers: { Authorization: `Bearer ${tokens.get(sub)}`, 'Content-Type': type }, body: typeof body === 'string' ? body : new Uint8Array(body) });
  const get = (sub: string, url: string) => fetch(`http://127.0.0.1:${port}${url}`, { headers: { Authorization: `Bearer ${tokens.get(sub)}` } });
  const urlFrame = (o: Open, id: string) => o.frames.find((f) => f.type === 'fileupload:url' && f['id'] === id) as (Frame & { uploadUrl: string }) | undefined;

  it('a member requests an upload, sends the bytes and another member downloads them', async () => {
    // Completion is a channel broadcast, so the sender is in the chat like the real hook's host.
    send(farah, { service: 'chat', action: 'join', channel: DOC_CHANNEL });
    await settle();
    await request(farah, DOC_CHANNEL, 'c-1', 5);
    await until(() => !!urlFrame(farah, 'c-1'));
    const url = urlFrame(farah, 'c-1')!.uploadUrl;
    expect((await put('u-farah', url, 'hello')).status).toBe(200);
    send(farah, { service: 'fileupload', action: 'complete', channel: DOC_CHANNEL, id: 'c-1' });
    await until(() => farah.frames.some((f) => f.type === 'fileupload:complete'));
    const down = await get('u-jonas', url);
    expect(down.status).toBe(200);
    expect(down.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await down.text()).toBe('hello');
  });

  it('refuses an outsider at the request, the PUT and the GET', async () => {
    await request(theo, DOC_CHANNEL, 'o-1', 5);
    await settle(400);
    expect(urlFrame(theo, 'o-1')).toBeUndefined();
    await request(farah, DOC_CHANNEL, 'c-2', 5);
    await until(() => !!urlFrame(farah, 'c-2'));
    const url = urlFrame(farah, 'c-2')!.uploadUrl;
    expect((await put('u-theo', url, 'hello')).status).toBe(403);
    expect((await put('u-farah', url, 'hello')).status).toBe(200);
    expect((await get('u-theo', url)).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}${url}`)).status).toBe(401);
  });

  it('an expired bearer falls back to the session, which still faces the channel guard', async () => {
    await request(farah, DOC_CHANNEL, 'c-s', 5);
    await until(() => !!urlFrame(farah, 'c-s'));
    const url = urlFrame(farah, 'c-s')!.uploadUrl;
    const stale = (session?: string) => fetch(`http://127.0.0.1:${port}${url}`, { method: 'PUT',
      headers: { Authorization: 'Bearer expired.token.value', 'Content-Type': 'image/png', ...(session ? { 'x-test-session': session } : {}) }, body: 'hello' });
    expect((await stale()).status).toBe(401);
    expect((await stale('u-theo')).status).toBe(403);
    expect((await stale('u-farah')).status).toBe(200);
  });

  it('enforces the byte cap and the type allowlist', async () => {
    await request(farah, DOC_CHANNEL, 'c-3', 5);
    await until(() => !!urlFrame(farah, 'c-3'));
    const url = urlFrame(farah, 'c-3')!.uploadUrl;
    expect((await put('u-farah', url, '<script>1</script>', 'text/html')).status).toBe(415);
    await request(farah, DOC_CHANNEL, 'c-4', 5);
    await until(() => !!urlFrame(farah, 'c-4'));
    expect((await put('u-farah', urlFrame(farah, 'c-4')!.uploadUrl, Buffer.alloc(MAX + 1))).status).toBe(413);
  });

  it('allows documents and images but never markup', () => {
    for (const ok of ['image/png', 'application/pdf', 'text/plain; charset=utf-8', 'video/mp4']) expect(uploadTypeAllowed(ok)).toBe(true);
    for (const bad of ['text/html', 'image/svg+xml', 'application/javascript', 'application/json', 'application/octet-stream']) expect(uploadTypeAllowed(bad)).toBe(false);
  });
});

describe('a .pptx shared into a Social channel', () => {
  const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const CHANNEL = 'social:ch:deck-reviews';
  const row = (userId: string, removedAt: string | null = null) => ({ channel: CHANNEL, userId, role: 'member' as const, addedBy: 'u-farah',
    addedAt: '2026-10-05T00:00:00.000Z', historyFrom: null, removedAt });
  const urlFrame = (o: Open, id: string) => o.frames.find((f) => f.type === 'fileupload:url' && f['id'] === id) as (Frame & { uploadUrl: string }) | undefined;
  const fetchAs = (sub: string, url: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${url}`, { ...init, headers: { Authorization: `Bearer ${tokens.get(sub)}`, ...(init.headers ?? {}) } });

  async function upload(): Promise<string> {
    const { socialChat } = await import('../social-chat.js');
    const store = socialChat().membershipStore;
    await store.putMember(row('u-farah'));
    await store.putMember(row('u-jonas'));
    send(farah, { service: 'chat', action: 'join', channel: CHANNEL });
    await settle();
    send(farah, { service: 'fileupload', action: 'request-upload', channel: CHANNEL, id: 'deck-1', filename: 'Review.pptx', size: 5 });
    await until(() => !!urlFrame(farah, 'deck-1'));
    const url = urlFrame(farah, 'deck-1')!.uploadUrl;
    expect((await fetchAs('u-farah', url, { method: 'PUT', headers: { 'Content-Type': PPTX }, body: 'slide' })).status).toBe(200);
    return url;
  }

  it('lets a channel member download it and refuses a non-member', async () => {
    const url = await upload();
    const ok = await fetchAs('u-jonas', url);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('slide');
    expect((await fetchAs('u-theo', url)).status).toBe(403);
  });

  it('refuses a member once they are removed from the channel', async () => {
    const url = await upload();
    const { socialChat } = await import('../social-chat.js');
    await socialChat().membershipStore.putMember(row('u-jonas', '2026-10-05T01:00:00.000Z'));
    expect((await fetchAs('u-jonas', url)).status).toBe(403);
    expect((await fetchAs('u-farah', url)).status).toBe(200);
  });
});

describe('the Files list for a conversation', () => {
  const PDF = 'application/pdf';
  const CHANNEL = 'social:ch:files-view';
  const member = (userId: string, extra: Record<string, unknown> = {}) => ({ channel: CHANNEL, userId, role: 'member' as const, addedBy: 'u-farah',
    addedAt: '2026-10-05T00:00:00.000Z', historyFrom: null, removedAt: null, ...extra });
  const urlFrame = (o: Open, id: string) => o.frames.find((f) => f.type === 'fileupload:url' && f['id'] === id) as (Frame & { uploadUrl: string }) | undefined;
  const asUser = (sub: string, url: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${url}`, { ...init, headers: { Authorization: `Bearer ${tokens.get(sub)}`, ...(init.headers ?? {}) } });
  const list = (sub: string, channel: string) => asUser(sub, `/api/uploads?channel=${encodeURIComponent(channel)}`);

  async function share(id: string, filename: string): Promise<void> {
    send(farah, { service: 'fileupload', action: 'request-upload', channel: CHANNEL, id, filename, size: 5 });
    await until(() => !!urlFrame(farah, id));
    expect((await asUser('u-farah', urlFrame(farah, id)!.uploadUrl, { method: 'PUT', headers: { 'Content-Type': PDF }, body: 'bytes' })).status).toBe(200);
  }

  it('lists a member the files with sender, size and a working download, and refuses everyone else', async () => {
    const { socialChat } = await import('../social-chat.js');
    const store = socialChat().membershipStore;
    await store.putMember(member('u-farah')); await store.putMember(member('u-jonas'));
    await share('lf-1', 'Brief.pdf');
    const res = await list('u-jonas', CHANNEL);
    expect(res.status).toBe(200);
    const body = await res.json() as { files: Array<{ name: string; size: number; uploader: string; uploaderName: string; url: string; sentAt: string }> };
    const found = body.files.find((f) => f.name === 'Brief.pdf')!;
    expect(found).toMatchObject({ size: 5, uploader: 'u-farah' });
    expect(found.uploaderName).not.toBe('');
    expect(Number.isFinite(Date.parse(found.sentAt))).toBe(true);
    expect(await (await asUser('u-jonas', found.url)).text()).toBe('bytes');
    // Not a member (u-theo holds a social grant but no seat): refused, and never enumerated.
    expect((await list('u-theo', CHANNEL)).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/api/uploads?channel=${CHANNEL}`)).status).toBe(401);
  });

  it('refuses a non-member who holds the tenant, and a member once removed', async () => {
    const { socialChat } = await import('../social-chat.js');
    const store = socialChat().membershipStore;
    await store.putMember(member('u-farah')); await store.putMember(member('u-jonas'));
    await share('lf-2', 'Plan.pdf');
    await store.putMember(member('u-jonas', { removedAt: '2026-10-05T01:00:00.000Z' }));
    expect((await list('u-jonas', CHANNEL)).status).toBe(403);
    expect((await list('u-farah', CHANNEL)).status).toBe(200);
  });

  it('hides files shared before a member\'s history floor, as the download does', async () => {
    const { socialChat } = await import('../social-chat.js');
    const store = socialChat().membershipStore;
    await store.putMember(member('u-farah')); await store.putMember(member('u-jonas', { historyFrom: new Date(Date.now() + 60_000).toISOString() }));
    await share('lf-3', 'Early.pdf');
    const body = await (await list('u-jonas', CHANNEL)).json() as { files: Array<{ name: string; url: string }> };
    expect(body.files.map((f) => f.name)).not.toContain('Early.pdf');
    const farahList = await (await list('u-farah', CHANNEL)).json() as { files: Array<{ name: string; url: string }> };
    const early = farahList.files.find((f) => f.name === 'Early.pdf')!;
    expect((await asUser('u-jonas', early.url)).status).toBe(403);
  });

  it('answers 404 for another tenant\'s channel', async () => {
    expect((await list('u-theo', DOC_CHANNEL)).status).toBe(404);
    expect((await list('u-farah', DOC_CHANNEL)).status).toBe(200);
  });

  it('lists a Social huddle under its orgiq namespace only while the caller holds a live seat', async () => {
    const social = await connectAs('u-sana', 'Sana Social', 'social');
    const callId = 'social-files-huddle', lobbyName = 'social:room:files-huddle', channel = `orgiq:huddle:${callId}`;
    try {
      send(social, { service: 'call', action: 'join', callId, lobbyName, callerId: 'u-sana', callerName: 'Sana' });
      await until(() => social.frames.some(f => f.type === 'call-chat' && f.action === 'members' && f.callId === callId));
      const res = await list('u-sana', channel);
      expect(res.status).toBe(200); expect(await res.json()).toEqual({ files: [] });
      expect((await list('u-theo', channel)).status).toBe(403);
      send(social, { service: 'call', action: 'ended', callId, lobbyName, callerId: 'u-sana', targetUserIds: ['u-sana'] });
      await settle();
      expect((await list('u-sana', channel)).status).toBe(403);
    } finally { social.ws.close(); }
  });
});

describe('attachments in the orgiq and pipelines discussions', () => {
  const urlFrame = (o: Open, id: string) => o.frames.find((f) => f.type === 'fileupload:url' && f['id'] === id) as (Frame & { uploadUrl: string }) | undefined;
  const fetchAs = (sub: string, url: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${url}`, { ...init, headers: { Authorization: `Bearer ${tokens.get(sub)}`, ...(init.headers ?? {}) } });
  const PDF = { 'Content-Type': 'application/pdf' };

  async function requestUpload(o: Open, channel: string, id: string): Promise<string | undefined> {
    send(o, { service: 'fileupload', action: 'request-upload', channel, id, filename: 'plan.pdf', size: 5 });
    await settle(400);
    return urlFrame(o, id)?.uploadUrl;
  }

  it('orgiq:initiative and orgiq:work: DispatchAgentRun holders upload; a plain member can read but not attach', async () => {
    const nora = await connectAs('u-nora', 'Nora Sme', 'orgiq');
    for (const channel of ['orgiq:initiative:p-auth-migration', 'orgiq:work:w-1']) {
      const id = `o-${channel.split(':')[1]}`;
      const url = await requestUpload(nora, channel, id);
      expect(url).toBeDefined();
      expect((await fetchAs('u-nora', url!, { method: 'PUT', headers: PDF, body: 'hello' })).status).toBe(200);
      const read = await fetchAs('u-theo', url!);
      expect(read.status).toBe(200);
      expect(await read.text()).toBe('hello');
      // The reader's own request is refused at the socket, and a forged PUT of the member's own row would be too.
      expect(await requestUpload(theo, channel, `${id}-r`)).toBeUndefined();
    }
    nora.ws.close();
  });

  it('pipelines:run and pipelines:def: any ViewPipelines holder uploads; another tenant is refused at PUT and GET', async () => {
    const ines = await connectAs('u-ines', 'Ines Author', 'pipelines');
    const kofi = await connectAs('u-kofi', 'Kofi Operator', 'pipelines');
    for (const channel of ['pipelines:run:r-1', 'pipelines:def:d-1']) {
      const id = `p-${channel.split(':')[1]}`;
      const url = await requestUpload(ines, channel, id);
      expect(url).toBeDefined();
      expect((await fetchAs('u-ines', url!, { method: 'PUT', headers: PDF, body: 'hello' })).status).toBe(200);
      expect((await fetchAs('u-kofi', url!)).status).toBe(200);
      // Cross-tenant (orgiq session): GET 403.
      expect((await fetchAs('u-theo', url!)).status).toBe(403);
      expect(await requestUpload(theo, channel, `${id}-x`)).toBeUndefined();
    }
    expect(await requestUpload(kofi, 'pipelines:run:r-1', 'k-1')).toBeDefined();
    ines.ws.close(); kofi.ws.close();
  });

  it('a reader whose publish authority is gone is refused on PUT but still reads', async () => {
    const nora = await connectAs('u-nora', 'Nora Sme', 'orgiq');
    const url = (await requestUpload(nora, 'orgiq:initiative:p-rag-search', 'pr-1'))!;
    // theo (member, no DispatchAgentRun) cannot move bytes even for his own request id.
    expect((await fetchAs('u-theo', url, { method: 'PUT', headers: PDF, body: 'hello' })).status).toBe(403);
    expect((await fetchAs('u-nora', url, { method: 'PUT', headers: PDF, body: 'hello' })).status).toBe(200);
    expect((await fetchAs('u-theo', url)).status).toBe(200);
    nora.ws.close();
  });
});

describe('a file follows its message (S-3, CM-22)', () => {
  const CHANNEL = 'social:ch:file-life';
  const member = (userId: string) => ({ channel: CHANNEL, userId, role: 'member' as const, addedBy: 'u-farah',
    addedAt: '2026-10-05T00:00:00.000Z', historyFrom: null, removedAt: null });
  const urlFrame = (o: Open, id: string) => o.frames.find((f) => f.type === 'fileupload:url' && f['id'] === id) as (Frame & { uploadUrl: string }) | undefined;
  const asUser = (sub: string, url: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${url}`, { ...init, headers: { Authorization: `Bearer ${tokens.get(sub)}`, ...(init.headers ?? {}) } });
  const listed = async (sub: string) => ((await (await asUser(sub, `/api/uploads?channel=${encodeURIComponent(CHANNEL)}`)).json()) as { files: Array<{ id: string }> }).files.map((f) => f.id);
  const uploadIdOf = (url: string) => decodeURIComponent(url.split('/').pop()!);

  async function share(id: string, filename: string): Promise<string> {
    const { socialChat } = await import('../social-chat.js');
    await socialChat().membershipStore.putMember(member('u-farah')); await socialChat().membershipStore.putMember(member('u-jonas'));
    send(farah, { service: 'chat', action: 'join', channel: CHANNEL });
    send(jonas, { service: 'chat', action: 'join', channel: CHANNEL });
    await settle();
    send(farah, { service: 'fileupload', action: 'request-upload', channel: CHANNEL, id, filename, size: 5 });
    await until(() => !!urlFrame(farah, id));
    const url = urlFrame(farah, id)!.uploadUrl;
    expect((await asUser('u-farah', url, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'notes' })).status).toBe(200);
    return url;
  }
  const messageWith = (o: Open, text: string) => o.frames.find((f) => f.type === 'chat' && f.action === 'message'
    && JSON.stringify(f).includes(text)) as Frame | undefined;
  const idOf = (f: Frame) => ((f['message'] as { id?: string } | undefined)?.id ?? f['id']) as string;

  it('a deleted message\'s file answers not-found to a member who could read it, and leaves the list; a non-member is still refused', async () => {
    const url = await share('fl-1', 'notes.txt');
    const uploadId = uploadIdOf(url);
    send(farah, { service: 'chat', action: 'send', channel: CHANNEL, message: 'here are the notes',
      metadata: { attachments: [{ id: uploadId, url, name: 'notes.txt', size: 5, contentType: 'text/plain' }] } });
    await until(() => !!messageWith(jonas, 'here are the notes'));
    expect((await asUser('u-jonas', url)).status).toBe(200);
    expect(await listed('u-jonas')).toContain(uploadId);
    // The uploader cannot take back a file that is in a sent message: they delete the message.
    expect((await asUser('u-farah', url, { method: 'DELETE' })).status).toBe(409);

    send(farah, { service: 'chat', action: 'delete', channel: CHANNEL, messageId: idOf(messageWith(farah, 'here are the notes')!) });
    await until(() => jonas.frames.some((f) => f.type === 'chat' && f.action === 'messageDeleted'));
    await settle(100);
    expect((await asUser('u-jonas', url)).status).toBe(404);
    expect((await asUser('u-farah', url)).status).toBe(404);
    expect(await listed('u-jonas')).not.toContain(uploadId);
    expect((await asUser('u-theo', url)).status).toBe(403);
  });

  it('the uploader may delete a file no message carries; nobody else may', async () => {
    const url = await share('fl-2', 'draft.txt');
    expect((await asUser('u-jonas', url, { method: 'DELETE' })).status).toBe(403);
    expect((await asUser('u-farah', url, { method: 'DELETE' })).status).toBe(204);
    expect((await asUser('u-farah', url)).status).toBe(404);
    expect(await listed('u-farah')).not.toContain(uploadIdOf(url));
    expect((await asUser('u-farah', url, { method: 'DELETE' })).status).toBe(404);
  });
});

describe('the one upload rule (S-3, CM-28)', () => {
  it('GET /api/uploads/rules hands the composer the PUT\'s own type pattern and cap, in words', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/uploads/rules`);
    expect(res.status).toBe(200);
    const rule = await res.json() as { maxBytes: number; maxSize: string; typePattern: string; kinds: string };
    expect(rule).toMatchObject({ maxBytes: MAX, maxSize: '64 bytes' });
    expect(rule.kinds).toMatch(/PDFs/);
    const picked = new RegExp(`^(?:${rule.typePattern})$`, 'i');
    for (const type of ['image/png', 'application/pdf', 'text/plain', 'text/markdown', 'video/mp4', 'text/html', 'image/svg+xml',
      'application/x-msdownload', 'application/octet-stream', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']) {
      expect(picked.test(type)).toBe(uploadTypeAllowed(type));
    }
    // The picker's list never lets through a type the PUT refuses (a wildcard is checked on a sample of its family).
    const accept = (rule as { accept?: string }).accept ?? '';
    expect(accept).toContain('application/pdf');
    for (const entry of accept.split(',')) {
      expect(entry).not.toMatch(/^\./);
      expect(uploadTypeAllowed(entry.endsWith('/*') ? `${entry.slice(0, -1)}mpeg` : entry)).toBe(true);
    }
  });

  it('says the cap the way people do', () => {
    expect(sizeInWords(10 * 1024 * 1024)).toBe('10 MB');
    expect(sizeInWords(1536 * 1024)).toBe('1.5 MB');
    expect(sizeInWords(64)).toBe('64 bytes');
  });

  it('refuses a markup file in plain words that name it', async () => {
    send(farah, { service: 'fileupload', action: 'request-upload', channel: DOC_CHANNEL, id: 'r-1', filename: 'page.html', size: 5 });
    await until(() => farah.frames.some((f) => f.type === 'fileupload:url' && f['id'] === 'r-1'));
    const url = (farah.frames.find((f) => f.type === 'fileupload:url' && f['id'] === 'r-1') as Frame & { uploadUrl: string }).uploadUrl;
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method: 'PUT', headers: { Authorization: `Bearer ${tokens.get('u-farah')}`, 'Content-Type': 'text/html' }, body: '<p>' });
    expect(res.status).toBe(415);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe('page.html cannot be attached. You can share files up to 64 bytes: images, PDFs, Office documents, ZIP archives, text, audio or video.');
  });
});

describe('a moderator\'s removal takes the message\'s files too (S-2, CM-8)', () => {
  const GENERAL = 'social:ch:general';
  const urlFrame = (o: Open, id: string) => o.frames.find((f) => f.type === 'fileupload:url' && f['id'] === id) as (Frame & { uploadUrl: string }) | undefined;
  const asUser = (sub: string, url: string) => fetch(`http://127.0.0.1:${port}${url}`, { headers: { Authorization: `Bearer ${tokens.get(sub)}` } });
  const sent = (o: Open, text: string) => o.frames.find((f) => f.type === 'chat' && f.action === 'message' && JSON.stringify(f).includes(text)) as Frame | undefined;
  const idOf = (f: Frame) => ((f['message'] as { id?: string } | undefined)?.id ?? f['id']) as string;

  it('Mira (Social admin, owner of #general) removes Farah\'s message by the removeMessage frame: everyone sees who, nobody sees the reason, the file is gone, the log has it; Jonas may not', async () => {
    const { socialModerationLogFixture } = await import('../../mock/social-channels.js');
    const mira = await connectAs('u-mira', 'Mira Okafor', 'social');
    try {
      for (const o of [farah, jonas, mira]) send(o, { service: 'chat', action: 'join', channel: GENERAL });
      await settle();
      send(farah, { service: 'fileupload', action: 'request-upload', channel: GENERAL, id: 'mod-1', filename: 'notes.txt', size: 5 });
      await until(() => !!urlFrame(farah, 'mod-1'));
      const url = urlFrame(farah, 'mod-1')!.uploadUrl;
      expect((await fetch(`http://127.0.0.1:${port}${url}`, { method: 'PUT', headers: { Authorization: `Bearer ${tokens.get('u-farah')}`, 'Content-Type': 'text/plain' }, body: 'notes' })).status).toBe(200);
      send(farah, { service: 'chat', action: 'send', channel: GENERAL, message: 'a pasted access token',
        metadata: { attachments: [{ id: decodeURIComponent(url.split('/').pop()!), url, name: 'notes.txt', size: 5, contentType: 'text/plain' }] } });
      await until(() => !!sent(mira, 'a pasted access token'));
      const messageId = idOf(sent(mira, 'a pasted access token')!);

      // An ordinary member is refused, and nothing changes.
      send(jonas, { service: 'chat', action: 'removeMessage', channel: GENERAL, messageId, reason: 'not mine to remove' });
      await until(() => jonas.frames.some((f) => f.type === 'error' && f.action === 'removeMessage'));
      expect((await asUser('u-farah', url)).status).toBe(200);

      send(mira, { service: 'chat', action: 'removeMessage', channel: GENERAL, messageId, reason: 'Contains a credential' });
      await until(() => farah.frames.some((f) => f.type === 'chat' && f.action === 'messageDeleted' && f['messageId'] === messageId));
      const deleted = farah.frames.find((f) => f.type === 'chat' && f.action === 'messageDeleted' && f['messageId'] === messageId)!;
      expect(deleted['moderation']).toMatchObject({ removedBy: 'u-mira' });
      expect(JSON.stringify(deleted)).not.toContain('credential');
      await settle(100);
      expect((await asUser('u-farah', url)).status).toBe(404);
      expect(socialModerationLogFixture.rows().find((r) => r.messageId === messageId)).toMatchObject({ authorId: 'u-farah', moderatorId: 'u-mira', reason: 'Contains a credential' });
    } finally { mira.ws.close(); }
  });
});

// Milo's one-off edits to an interview's shared documents (../milo-doc.ts, row C-8): the pad's language and a note on the board,
// through this process's real gateway and the documents' own authority (../authority.ts, ../../board/authority.ts), as Milo's seat.
jest.mock('../../../role-registry.js', () => ({ roleRegistry: () => jest.requireActual('../../../../test-support/seed-roles').seedRoleRegistry() }));
jest.mock('../../../../config.js', () => ({
  config: { region: 'us-east-1', port: 0, auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true } },
}));

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Y from 'yjs';
import { attachRealtimeGateway, REALTIME_GATEWAY_PATH } from '../../../realtime-gateway.js';
import { MemoryInterviewsStore } from '../../store.js';
import { setInterviewsStore } from '../../store-select.js';
import type { Interview, InterviewState } from '../../types.js';
import { boardChannel } from '../../board/channel.js';
import { PAD_LANGUAGE_KEY, PAD_META_NAME, padChannel } from '../channel.js';
import { editDocAsMilo, setMiloDocDeps } from '../milo-doc.js';

const SECRET = 'test-realtime-secret';
const ROUND = 'iv-k1p5w8ra';   // Hugo's technical round in the seed
let state: InterviewState = 'live';
class LiveStore extends MemoryInterviewsStore {
  override async listInterviews(): Promise<Interview[]> { return (await super.listInterviews()).map((i) => (i.id === ROUND ? { ...i, state } : i)); }
  override async getInterview(id: string): Promise<Interview | null> { const r = await super.getInterview(id); return r && r.id === ROUND ? { ...r, state } : r; }
}

let server: http.Server; let dispose: () => Promise<void>;
const prevSecret = process.env['REALTIME_JWT_SECRET'];

beforeAll(async () => {
  process.env['REALTIME_JWT_SECRET'] = SECRET;
  setInterviewsStore(new LiveStore());
  server = http.createServer((_req, res) => { res.statusCode = 404; res.end(); });
  dispose = attachRealtimeGateway(server, { redisUrl: null, pingIntervalMs: 0, authorityCache: true }).dispose;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  setMiloDocDeps({ gatewayUrl: () => `ws://127.0.0.1:${port}${REALTIME_GATEWAY_PATH}`, secret: () => SECRET, syncMs: 3000, writeMs: 3000 });
});
afterAll(async () => {
  setMiloDocDeps(null);
  await dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  setInterviewsStore(null);
  if (prevSecret === undefined) delete process.env['REALTIME_JWT_SECRET']; else process.env['REALTIME_JWT_SECRET'] = prevSecret;
});
beforeEach(() => { state = 'live'; jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { jest.restoreAllMocks(); });

/** What the stored document holds, read by a second edit that changes nothing. */
async function read<T>(channel: string | null, look: (doc: Y.Doc) => T): Promise<T | undefined> {
  let seen: T | undefined;
  await editDocAsMilo(ROUND, channel, (doc) => { seen = look(doc); return false; });
  return seen;
}

it('sets the pad\'s shared language, and the stored document keeps it', async () => {
  const out = await editDocAsMilo(ROUND, padChannel(ROUND), (doc) => { doc.getMap(PAD_META_NAME).set(PAD_LANGUAGE_KEY, 'swift'); return true; });
  expect(out).toEqual({ ok: true });
  expect(await read(padChannel(ROUND), (doc) => doc.getMap(PAD_META_NAME).get(PAD_LANGUAGE_KEY))).toBe('swift');
});

it('adds an element to the board as Milo\'s seat (the board admits it), kept by the board document', async () => {
  const out = await editDocAsMilo(ROUND, boardChannel(ROUND), (doc) => {
    const elements = new Y.Map<unknown>();
    doc.getMap('excalidraw').set('elements', elements);
    const note = new Y.Map<unknown>(); note.set('id', 'milo-1'); note.set('type', 'text'); note.set('text', 'cache the timeline');
    elements.set('milo-1', note);
    return true;
  });
  expect(out).toEqual({ ok: true });
  const text = await read(boardChannel(ROUND), (doc) => ((doc.getMap('excalidraw').get('elements') as Y.Map<Y.Map<unknown>> | undefined)?.get('milo-1')?.get('text')));
  expect(text).toBe('cache the timeline');
});

it('an edit that changes nothing sends nothing; a round that is not live refuses the seat', async () => {
  expect(await editDocAsMilo(ROUND, padChannel(ROUND), () => false)).toEqual({ ok: false, code: 'nothing' });
  state = 'ended' as InterviewState;
  const out = await editDocAsMilo(ROUND, boardChannel(ROUND), (doc) => { doc.getMap('excalidraw').set('x', 1); return true; });
  expect(out.ok).toBe(false);
});

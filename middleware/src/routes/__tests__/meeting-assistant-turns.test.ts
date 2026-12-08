// Turns through the real routes and the real call chat (package 4a), with Milo on the turn owner: a fake listening side hands it each
// person's finished sentence, and Decide is scripted through `_setTextFetch` (no provider is reached). Harness:
// routes/__tests__/meeting-assistant.test.ts, on a test clock.
const mockConfig = { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true },
  meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } };
jest.mock('../../config.js', () => ({ config: mockConfig }));
jest.mock('../../providers/identity.js', () => ({ getUser: jest.fn() }));
jest.mock('../../providers/projects.js', () => ({ getProject: jest.fn() }));
jest.mock('../../providers/work-items.js', () => ({ getWorkItem: jest.fn() }));
// The turn owner's voice: a tone that says the logged words, so nothing reaches a provider.
jest.mock('../../lib/voice/speech.js', () => ({
  speechBackend: () => ({ id: 'tone', sampleRate: 24_000, speak: async (text: string, o: { onInput(t: string): void; onAudio(b: Buffer): void }) => { o.onInput(text); o.onAudio(Buffer.alloc(4800, 1)); return { firstAudioMs: 0, ms: 0, bytes: 4800 }; } }),
}));
const mockInviters = new Set<string>();
jest.mock('../../lib/authz.js', () => ({
  resolveSession: (req: { session?: unknown }) => req.session,
  isAllowed: jest.fn(async () => true),
  requireTenant: (tenant: string) => (req: { session?: { tenant: string; role: string } }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) =>
    (req.session?.tenant === tenant || req.session?.role === 'admin' ? next() : res.status(403).json({ error: 'Forbidden' })),
  requireAction: (action: string) => (req: { session?: { sub: string } }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) =>
    (action === 'InviteMeetingAssistant' && req.session && mockInviters.has(req.session.sub) ? next() : res.status(403).json({ error: 'Forbidden', action })),
}));

import express from 'express';
import request from '../../test-support/http.js';
import { InMemoryCallStateStore } from '@connorhoehn/realtime-modules/call';
import { InMemoryChatStore } from '@connorhoehn/realtime-modules/chat';
import type { RealtimeRouter } from '@connorhoehn/realtime-modules/server';
import { meetingAssistantRouter } from '../meeting-assistant.js';
import { meetingAssistantDevRouter } from '../meeting-assistant-dev.js';
import { errorHandler } from '../../lib/async-handler.js';
import { CallChatRuntime, callChatChannel, setCallChatRuntime } from '../../lib/call-chat.js';
import { MemoryCallChatStateStore } from '../../lib/call-chat-state.js';
import { observeCallPageLifecycle } from '../../lib/call-pages.js';
import { setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';
import { assistantStore, assistantIntake, setAssistantStore, setAssistantIntake, LineIntake, MemoryAssistantStore, setTranscriptSource, MockTranscriptSource } from '../../lib/meeting-assistant/index.js';
import { AssistantRuntime, setAssistantRuntime, defaultRolesOf } from '../../lib/meeting-assistant/orchestrator.js';
import type { RuntimeDeps } from '../../lib/meeting-assistant/orchestrator.js';
import type { HandsfreeClock } from '../../lib/meeting-assistant/turn/listening-types.js';
import { FakeListening, type FakeClock } from '../../lib/meeting-assistant/__tests__/handsfree-fakes.js';
import { _setTextFetch } from '../../lib/voice/openai-text.js';
import { getUser } from '../../providers/identity.js';
import type { Session } from '../../lib/session.js';

const CALL = 'call-1'; const LOBBY = 'orgiq:dm:alice:bob:carol'; const CHANNEL = callChatChannel(CALL);
const NAMES: Record<string, string> = { alice: 'Alice Ames', bob: 'Bob Baker' };
const mk = (sub: string): Session => ({ sub, name: NAMES[sub] ?? sub, tenant: 'orgiq', role: 'member', epoch: 0, grants: { orgiq: ['member'], social: ['participant'] }, iat: 100 });
let sessions: Map<string, Session>; let contexts: Map<string, Record<string, unknown>>;
let calls: InMemoryCallStateStore; let rt: CallChatRuntime; let source: MockTranscriptSource; let clock: number; let chatStore: InMemoryChatStore;
let notified: Array<{ userId: string; input: NotificationInputLike }>;
const app = express(); app.use(express.json());
app.use((req, _res, next) => { req.session = sessions.get(String(req.headers['x-user'])); next(); });
app.use(meetingAssistantDevRouter);
app.use('/api/calls/:callId/assistant', meetingAssistantRouter); app.use(errorHandler);
const ctx = (s: Session) => ({ userId: s.sub, org: s.tenant, role: s.role, displayName: s.sub, epoch: s.epoch ?? 0, sessionIat: s.iat });
const url = (path: string) => `/api/calls/${CALL}/assistant/${path}`;
const post = (path: string, user = 'alice', body: object = {}) => request(app).post(url(path)).set('x-user', user).send(body);
// The turn routes, called by their own paths (the route-coverage scan reads them there).
const claimTurn = (id: string, user: string) => request(app).post(`/api/calls/${CALL}/assistant/turns/${id}/claim`).set('x-user', user).send({});
const turnResult = (id: string, user: string, body: object) => request(app).post(`/api/calls/${CALL}/assistant/turns/${id}/result`).set('x-user', user).send(body);
const get = (path: string, user = 'alice') => request(app).get(url(path)).set('x-user', user);
const chat = async () => (await chatStore.listMessages(CHANNEL, 100));
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>((r) => setImmediate(r)); };
/** What Decide picks for the next sentence: a tool with its arguments, or a spoken answer. */
let decide: { tool: string; args?: object } | { text: string } = { tool: 'stay_silent' };
/** Until `ok` holds, at most about two seconds (the turn owner's steps run on real timers and promises). */
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100 && !(await ok()); i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); } };
/** A bounded quiet: long enough for a sentence that would be answered to have been answered. */
const settle = async () => { await new Promise<void>((r) => setTimeout(r, 200)); await flush(); };
let sentenceNo = 0;
/** A spoken request to Milo: the person's finished sentence from the listening side, ended long enough ago that nothing waits. */
async function ask(user: string, text: string) {
  clock += 5000;
  const at = hfClock ? hfClock.nowMs() : 0;
  sentenceNo += 1;
  listening?.emit('sentence', { userId: user, sentenceId: `s${sentenceNo}`, text, startMs: at - 4000, endMs: at - 3000, named: true });
  await flush();
}
const assistantRows = async (kind: string) => (await chat()).filter((m) => (m.metadata as { kind?: string } | undefined)?.kind === kind);


// Milo runs on the turn owner (every policy has the turn contract); its listening side is a fake, so nothing is heard but what a test
// says through `listening`. No room-mix session is given: while `makeSession` is still a required dep (a seam the room-mix deletion
// removes; `Extract` keeps this compiling after it), a call on the turn owner never calls it. `listens = false`: no listening side here.
let listening: FakeListening | null = null;
let hfClock: HandsfreeClock | null = null;
let listens = true;
type TurnOwnerSides = Pick<RuntimeDeps, Extract<keyof RuntimeDeps, 'makeSession' | 'handsfree'>>;
function turnOwnerSides(): TurnOwnerSides {
  const sides: Partial<TurnOwnerSides> = {
    handsfree: (_call, c) => { if (!listens) return null; hfClock = c; listening = new FakeListening(c as unknown as FakeClock); return { listening: listening as never }; },
  };
  return sides as TurnOwnerSides;
}
beforeEach(async () => {
  listening = null; hfClock = null; listens = true;
  clock = Date.parse('2026-11-13T12:00:00.000Z');
  mockConfig.meetingAssistant.enabled = true; mockConfig.mock.aurora = true;
  mockInviters.clear(); mockInviters.add('alice'); mockInviters.add('bob');
  const people = [mk('alice'), mk('bob'), mk('carol')];
  sessions = new Map(people.map((s) => [s.sub, s]));
  contexts = new Map([['a', ctx(mk('alice'))], ['b', ctx(mk('bob'))], ['c', ctx(mk('carol'))]]);
  jest.mocked(getUser).mockImplementation(async (id: string) => ({ id, displayName: NAMES[id] ?? id, email: null, personId: null, epoch: 0, grants: mk(id).grants }) as never);
  calls = new InMemoryCallStateStore(); chatStore = new InMemoryChatStore(); notified = [];
  setNotificationSink({ notifyUser: async (userId, input) => { notified.push({ userId, input }); } });
  const router = { sendToClient: jest.fn(), sendToChannel: jest.fn(), isClientLive: (id: string) => contexts.has(id), getClientData: (id: string) => ({ userContext: contexts.get(id) }), unsubscribeFromChannel: jest.fn() } as unknown as RealtimeRouter;
  rt = new CallChatRuntime({ calls, state: new MemoryCallChatStateStore(), messages: chatStore, router, maintenanceIntervalMs: 0, now: () => clock, lobbyAllowed: (_a, lobby) => lobby.startsWith('orgiq:') });
  setCallChatRuntime(rt);
  const observed = observeCallPageLifecycle(calls, () => null, () => rt);
  for (const [cid, u] of [['a', 'alice'], ['b', 'bob'], ['c', 'carol']] as const) await observed.registerParticipant(CALL, cid, u, LOBBY, ['alice', 'bob', 'carol']);
  setAssistantStore(new MemoryAssistantStore());
  source = new MockTranscriptSource(); setTranscriptSource(source);
  setAssistantIntake(new LineIntake(assistantStore(), { clock: () => clock, tickMs: 0, source: () => source }));
  setAssistantRuntime(new AssistantRuntime({ store: assistantStore, intake: assistantIntake, clock: () => clock, ...turnOwnerSides(), rolesOf: defaultRolesOf }, { tickMs: 0 }));
});
const savedKey = process.env['OPENAI_API_KEY'];
beforeEach(() => {
  decide = { tool: 'stay_silent' };
  process.env['OPENAI_API_KEY'] = 'test-key';
  _setTextFetch(async () => ({ status: 200, text: async () => JSON.stringify({ output: [
    'text' in decide ? { type: 'message', content: [{ type: 'output_text', text: decide.text }] } : { type: 'function_call', name: decide.tool, arguments: JSON.stringify(decide.args ?? {}) },
  ] }) }));
});
afterEach(() => {
  _setTextFetch(null);
  if (savedKey === undefined) delete process.env['OPENAI_API_KEY']; else process.env['OPENAI_API_KEY'] = savedKey;
});
afterEach(() => { setAssistantRuntime(null); setAssistantIntake(null); setAssistantStore(null); setTranscriptSource(null); setNotificationSink(null); rt.dispose(); setCallChatRuntime(null); });

describe('a read in the call chat', () => {
  it('"Milo, what is two plus two?" lands as a reply labelled with the asker', async () => {
    expect((await post('invite')).status).toBe(201);
    decide = { text: 'Four.' };
    await ask('alice', 'Milo, what is two plus two?');
    await until(async () => (await assistantRows('assistant-reply')).length > 0);
    const replies = await assistantRows('assistant-reply');
    expect(replies.map((m) => [m.message, (m.metadata as { askedBy: string; askedByName: string }).askedBy, (m.metadata as { askedByName: string }).askedByName])).toEqual([['Four.', 'alice', 'Alice Ames']]);
  });

  it('a search becomes a turn only the asker sees and can answer; the answer is shown by what Milo says, never the raw data', async () => {
    await post('invite'); await post('ack', 'bob');
    decide = { tool: 'search', args: { query: 'the Kubernetes experts' } };
    await ask('bob', 'Milo, find the Kubernetes experts');
    await until(async () => (await get('turns?mine=1', 'bob')).body.turns.length > 0);
    const mine = (await get('turns?mine=1', 'bob')).body.turns;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: 'read', status: 'pending', tool: { name: 'search', args: { query: 'the Kubernetes experts' } } });
    expect((await get('turns?mine=1', 'alice')).body.turns).toEqual([]);
    expect((await get('turns', 'alice')).body.turns).toEqual([]);
    // Everyone sees that Milo is looking something up for Bob, and nothing of what (the working mark).
    expect((await get('state', 'alice')).body).toMatchObject({ openRequests: [{ askerName: 'Bob Baker', kind: 'lookup' }], waitingActions: [], hearing: 'ok' });
    expect(JSON.stringify((await get('state', 'alice')).body.openRequests)).not.toContain('Kubernetes');
    const id = mine[0].turnId;
    expect((await claimTurn(id, 'alice')).status).toBe(404);
    expect((await claimTurn(id, 'carol')).status).toBe(404);
    expect((await turnResult(id, 'alice', { claimId: 'aaaaaaaaaaaaaaaa', ok: true, output: { rows: [] } })).status).toBe(404);
    expect((await turnResult(id, 'carol', { claimId: 'aaaaaaaaaaaaaaaa', ok: true, output: { rows: [] } })).status).toBe(404);
    const claimed = await claimTurn(id, 'bob');
    expect(claimed.status).toBe(200);
    expect(claimed.body).toEqual({ turnId: id, claimId: expect.stringMatching(/^[0-9a-f]{24}$/), tool: { name: 'search', args: { query: 'the Kubernetes experts' } }, kind: 'read', expiresAt: expect.any(Number) });
    const claimId = claimed.body.claimId;
    expect((await claimTurn(id, 'bob')).status).toBe(409);               // one claim per turn
    expect((await get('turns?mine=1', 'bob')).body.turns).toEqual([]);                // a claimed turn is not listed again
    expect((await get('state', 'alice')).body.openRequests).toEqual([{ askerName: 'Bob Baker', kind: 'lookup' }]); // claimed, still working
    expect((await turnResult(id, 'bob', { ok: true, output: {} })).status).toBe(400);                           // no claim id
    expect((await turnResult(id, 'bob', { claimId: 'bbbbbbbbbbbbbbbb', ok: true, output: {} })).status).toBe(409); // not the claim
    expect((await turnResult(id, 'bob', { claimId, ok: 'yes' })).status).toBe(400);
    expect((await turnResult(id, 'bob', { claimId, ok: true, output: { blob: 'x'.repeat(17 * 1024) } })).status).toBe(413);
    const done = await turnResult(id, 'bob', { claimId, ok: true, output: { say: 'Two people know Kubernetes well.', rows: [{ title: 'RAW-DATA-ROW' }] } });
    expect(done.status).toBe(200); expect(done.body).toEqual({ turnId: id, status: 'done' });
    await until(async () => (await assistantRows('assistant-reply')).length > 0);
    expect((await turnResult(id, 'bob', { claimId, ok: true, output: {} })).status).toBe(409);
    expect((await chat()).map((m) => m.message).join('\n')).not.toContain('RAW-DATA-ROW');
    expect((await assistantRows('assistant-reply')).map((m) => m.message)).toEqual(['Two people know Kubernetes well.']);
    expect((await get('state', 'alice')).body.openRequests).toEqual([]);
  });

  it('a private tool is answered to the asker alone: nothing of it in the chat, one private notification', async () => {
    await post('invite');
    decide = { tool: 'budget' };
    await ask('alice', 'Milo, how much budget do I have');
    await until(async () => (await get('turns?mine=1', 'alice')).body.turns.length > 0);
    const [turn] = (await get('turns?mine=1', 'alice')).body.turns;
    expect(turn.kind).toBe('private-read');
    const { claimId } = (await post(`turns/${turn.turnId}/claim`, 'alice')).body;
    await post(`turns/${turn.turnId}/result`, 'alice', { claimId, ok: true, output: { say: 'You have spent 3 dollars of 40.', spent: 3 } });
    await until(() => notified.some((n) => n.input.type === 'assistant-private-reply'));
    // Audit B2: the call chat gets none of the answer, only that Alice was answered; on the turn owner it is never said either.
    await until(async () => (await assistantRows('assistant-reply')).length > 0);
    expect((await assistantRows('assistant-reply')).map((m) => m.message)).toEqual(['Answered privately for Alice Ames.']);
    expect((await chat()).map((m) => m.message).join('\n')).not.toContain('3 dollars');
    expect(notified.filter((n) => n.input.type === 'assistant-private-reply').map((n) => n.userId)).toEqual(['alice']);
  });
});

describe('a write in the call chat', () => {
  it('shows a card for the asker; nothing reaches the browser until the asker confirms; another person cannot confirm', async () => {
    await post('invite');
    decide = { tool: 'create', args: { kind: 'work-item', fields: { title: 'the login cookie bug' } } };
    await ask('alice', 'Milo, create a work item for the login cookie bug');
    await until(async () => (await assistantRows('assistant-action')).length > 0);
    const cards = await assistantRows('assistant-action');
    expect(cards).toHaveLength(1);
    const meta = cards[0]!.metadata as { actionId: string; askedBy: string; status: string; summary: string };
    expect(meta).toMatchObject({ askedBy: 'alice', status: 'waiting', summary: 'Create a work item titled "the login cookie bug"' });
    expect((await get('turns?mine=1', 'alice')).body.turns).toEqual([]);
    // A card waiting for its decision is not "working"; it is counted, with its expiry, as waiting on Alice only.
    const waitingForAlice = (await get('state', 'alice')).body;
    expect(waitingForAlice.openRequests).toEqual([]);
    expect(waitingForAlice.waitingActions).toEqual([{ actionId: meta.actionId, expiresAt: expect.any(Number), mine: true }]);
    expect((await get('state', 'bob')).body.waitingActions).toEqual([{ actionId: meta.actionId, expiresAt: expect.any(Number), mine: false }]);
    expect((await post(`actions/${meta.actionId}/decision`, 'bob', { decision: 'confirm' })).status).toBe(403);
    expect((await get('turns?mine=1', 'alice')).body.turns).toEqual([]);
    const pendingWrite = (await assistantStore().listTurns(CALL))[0]!;
    expect((await post(`turns/${pendingWrite.turnId}/claim`, 'alice')).status).toBe(409);  // not confirmed yet: nothing to run
    expect((await post(`actions/${meta.actionId}/decision`, 'alice', { decision: 'confirm' })).status).toBe(200);
    const turns = (await get('turns?mine=1', 'alice')).body.turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ kind: 'write', status: 'running', actionId: meta.actionId, tool: { name: 'create' } });
    expect((await get('state', 'bob')).body).toMatchObject({ openRequests: [{ askerName: 'Alice Ames', kind: 'change' }], waitingActions: [] });
    expect((await get('turns?mine=1', 'bob')).body.turns).toEqual([]);
    expect((await post(`turns/${turns[0].turnId}/claim`, 'bob')).status).toBe(404);
    expect((await post(`turns/${turns[0].turnId}/result`, 'bob', { claimId: 'aaaaaaaaaaaaaaaa', ok: true })).status).toBe(404);
    const writeClaim = (await post(`turns/${turns[0].turnId}/claim`, 'alice')).body;
    expect(writeClaim).toMatchObject({ kind: 'write', tool: { name: 'create' } });
    expect((await post(`turns/${turns[0].turnId}/result`, 'alice', { claimId: writeClaim.claimId, ok: true, output: { say: 'Created.' } })).status).toBe(200);
    expect((await assistantStore().getAction(CALL, meta.actionId))).toMatchObject({ status: 'done', resultText: 'Created.' });
    const card = (await chat()).find((m) => m.id === cards[0]!.id)!;
    expect((card.metadata as { status: string }).status).toBe('done');
  });

  it('a declined card leaves no turn for the browser', async () => {
    await post('invite');
    decide = { tool: 'create', args: { kind: 'work-item', fields: { title: 'the login cookie bug' } } };
    await ask('alice', 'Milo, create a work item for the login cookie bug');
    await until(async () => (await assistantRows('assistant-action')).length > 0);
    const meta = (await assistantRows('assistant-action'))[0]!.metadata as { actionId: string };
    expect((await post(`actions/${meta.actionId}/decision`, 'alice', { decision: 'decline' })).status).toBe(200);
    expect((await get('turns?mine=1', 'alice')).body.turns).toEqual([]);
  });
});

describe('the turn routes with the flag off', () => {
  it('answer 404', async () => {
    mockConfig.meetingAssistant.enabled = false;
    expect((await get('turns', 'bob')).status).toBe(404);
  });
});

describe('turn routes: who may call them', () => {
  it('need the flag and a seat; a person without a seat is refused', async () => {
    await post('invite');
    sessions.set('dave', mk('dave'));
    expect((await get('turns', 'dave')).status).toBe(403);
    expect((await post('turns/t-1/result', 'dave', { claimId: 'aaaaaaaaaaaaaaaa', ok: true })).status).toBe(403);
    expect((await post('turns/t-1/claim', 'dave')).status).toBe(403);
    expect((await post('turns/t-nope/claim', 'alice')).status).toBe(404);
    expect((await post('turns/t-nope/result', 'alice', { claimId: 'aaaaaaaaaaaaaaaa', ok: true })).status).toBe(404);
  });
});

describe('pause and dismiss reach the turn owner', () => {
  it('while paused a request is not heard, and a dismissed assistant answers nothing more', async () => {
    await post('invite');
    decide = { text: 'Four.' };
    await post('pause', 'bob');
    await ask('alice', 'Milo, what is two plus two?');
    await settle();
    expect(await assistantRows('assistant-reply')).toEqual([]);
    await post('resume', 'bob');
    await ask('alice', 'Milo, what is two plus two?');
    await until(async () => (await assistantRows('assistant-reply')).length > 0);
    expect((await assistantRows('assistant-reply')).map((m) => m.message)).toEqual(['Four.']);
    await post('dismiss', 'alice');
    await ask('alice', 'Milo, what is two plus two?');
    await settle();
    expect((await assistantRows('assistant-reply')).length).toBe(1);
  });

});

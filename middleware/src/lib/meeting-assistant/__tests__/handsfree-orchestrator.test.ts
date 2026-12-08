// The orchestrator's turn-owner seam (Milo rebuild, M-3): a call whose policy has the turn contract is heard and answered by the turn
// owner, in a session slot that opens nothing with the provider (turn/owner-session.ts); any other call runs the room mix through the
// session `makeSession` gives. The listening side is a fake of lane A (handsfree-fakes.ts). The chat module is the same recorder as
// orchestrator.test.ts.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
// Everyone is a member of the Work tenant (the default policy's roles are a person's grants).
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => ({ grants: { orgiq: ['member'] } })) }));
// Notifications go nowhere here (the absent-people step of a dismiss would otherwise reach for a real inbox).
jest.mock('../../social-notify.js', () => ({ notify: jest.fn(async () => []) }));
// The turn owner's voice (the last block): a tone that says the logged words, so nothing reaches a provider.
jest.mock('../../voice/speech.js', () => ({
  speechBackend: () => ({ id: 'tone', sampleRate: 24_000, speak: async (text: string, o: { onInput(t: string): void; onAudio(b: Buffer): void }) => { o.onInput(text); o.onAudio(Buffer.alloc(4800, 1)); return { firstAudioMs: 0, ms: 0, bytes: 4800 }; } }),
}));
const mockPosts = {
  replies: [] as Array<{ text: string; askedBy: string; askedByName: string }>,
  privates: [] as Array<{ userId: string; text: string }>,
  actions: [] as Array<{ actionId: string; askedBy: string; summary: string; detail?: string[]; tool: { name: string; argsDigest: string } }>,
  notices: [] as string[],
};
jest.mock('../chat.js', () => {
  const store = () => (jest.requireActual('../store-select.js') as typeof import('../store-select.js')).assistantStore();
  return {
    nameOf: async (id: string) => ({ 'u-alice': 'Alice', 'u-bob': 'Bob', 'u-carol': 'Carol' } as Record<string, string>)[id] ?? id,
    postReply: async (_c: string, r: { text: string; askedBy: string; askedByName: string }) => { mockPosts.replies.push(r); return { id: 'm' }; },
    postPrivately: async (_c: string, userId: string, r: { text: string }) => { mockPosts.privates.push({ userId, text: r.text }); return true; },
    postNoticeQuietly: async (_c: string, text: string) => { mockPosts.notices.push(text); },
    postApprovedAnswer: async (_c: string, text: string, _o: unknown, r: { askedBy: string; askedByName: string }) => { mockPosts.replies.push({ text, ...r }); return { id: 'm-approved' }; },
    noticeText: (jest.requireActual('../chat.js') as typeof import('../chat.js')).noticeText,
    postAction: async (callId: string, input: { actionId: string; askedBy: string; summary: string; detail?: string[]; tool: { name: string; argsDigest: string } }) => {
      mockPosts.actions.push(input);
      await store().createAction({ callId, actionId: input.actionId, messageId: `msg-${input.actionId}`, askedBy: input.askedBy, toolName: input.tool.name,
        argsDigest: input.tool.argsDigest, status: 'waiting', createdAt: Date.now(), decidedBy: null, decidedAt: null, resultText: null });
      return { message: { id: `msg-${input.actionId}` }, created: true };
    },
    moveAction: async (callId: string, actionId: string, move: { from: never[]; to: never; by: string; resultText?: string }) =>
      store().decideAction(callId, actionId, { from: move.from, to: move.to, by: move.by, at: Date.now(), ...(move.resultText ? { resultText: move.resultText } : {}) }),
  };
});

import { LineIntake } from '../intake.js';
import { MemoryAssistantStore } from '../store.js';
import { MockTranscriptSource } from '../transcript-source.js';
import { AssistantRuntime, type StartContext } from '../orchestrator.js';
import { SessionEmitter, SessionTextUnsupported, type LiveMeetingSession, type SessionEvents, type SessionStartInput } from '../session.js';
import { newAssistantSession } from '../types.js';
import { setAssistantStore } from '../store-select.js';
import { DEFAULT_POLICY, registerMeetingAssistantPolicy, type MeetingAssistantPolicy } from '../policy.js';
import type { AudioSink } from '../audio-intake.js';
import { OwnerSession } from '../turn/owner-session.js';
import type { HandsfreeClock } from '../turn/listening-types.js';
import { FakeListening, type FakeClock } from './handsfree-fakes.js';
import { TurnOwner } from '../turn/turn-owner.js';
import { _setTextFetch } from '../../voice/openai-text.js';
import type { SpokenLine } from '../turn/types.js';
import { NO_WORDS_NOTICE } from '../chat-types.js';

const CALL = 'call-1';
const ALICE = 'u-alice', BOB = 'u-bob', CAROL = 'u-carol';
const T0 = Date.parse('2026-11-13T12:00:00.000Z');
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise<void>((r) => setImmediate(r)); };


let now: number;
let store: MemoryAssistantStore;
let intake: LineIntake;
let runtime: AssistantRuntime;
let listening: FakeListening | null;
let sent: number[];
/** The call's seats as the gateway reports them (null: the orchestrator's default roster). */
let seats: Array<{ userId: string; active: boolean }> | null = null;
const audioTap: { sink: AudioSink | null; attach(callId: string, sink: AudioSink): void; suspend(callId: string): void; detach(callId: string): void } = {
  sink: null, attach(_c, sink) { this.sink = sink; }, suspend() { this.sink = null; }, detach() { this.sink = null; },
};
const ctx: StartContext = { callId: CALL, tenant: 'orgiq', inviterId: ALICE, roster: ['Alice', 'Bob', 'Carol'], recordName: 'Auth Migration' };
const pcm = (tag: number) => Buffer.alloc(4800, tag);
let floors: Array<{ type: string; channel: string; handsfree: boolean; floor: { userId: string } | null }> = [];

async function boot(withSides = true): Promise<void> {
  listening = null; sent = []; floors = [];
  runtime = new AssistantRuntime({
    store: () => store, intake: () => intake, clock: () => now,
    rolesOf: async () => ['member'], audio: audioTap, ...(seats ? { seats: async () => seats! } : {}), voiceSink: (_c, frame) => { sent.push(frame.data.seq); return true; }, floorSink: (_c, frame) => { floors.push(frame); return true; },
    ...(withSides ? { handsfree: (_call: unknown, clock: HandsfreeClock) => { listening = new FakeListening(clock as unknown as FakeClock); return { listening: listening as never }; } } : {}),
  }, { tickMs: 0 });
  await runtime.start(ctx);
}

beforeEach(async () => {
  now = T0;
  mockPosts.replies.length = 0; mockPosts.privates.length = 0; mockPosts.actions.length = 0; mockPosts.notices.length = 0;
  store = new MemoryAssistantStore(); setAssistantStore(store);
  intake = new LineIntake(store, { clock: () => now, tickMs: 0, source: () => new MockTranscriptSource() });
  intake.start(CALL);
  await store.create({
    callId: CALL, tenant: 'orgiq', lobby: 'orgiq:initiative:p-auth', initiativeId: 'p-auth', state: 'listening', invitedBy: ALICE, invitedAt: now,
    pausedBy: null, leftAt: null, leftBy: null, acked: [ALICE, BOB, CAROL], attendees: [ALICE, BOB, CAROL], presentAtInvite: [ALICE, BOB, CAROL],
    requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [], session: newAssistantSession(3600),
  });
});
afterEach(async () => {
  seats = null;
  await runtime.dispose(); intake.dispose(); setAssistantStore(null);
});

describe('the turn owner seam', () => {
  const CAN_DO = 'I can repeat the question or tell you the time.';
  const logged: SpokenLine[] = [];
  const bodies: Array<{ store?: boolean; input: string }> = [];
  let pickTool = 'cannot_help';
  let off: (() => void) | null = null;
  const savedKey = process.env['OPENAI_API_KEY'];
  const contract: MeetingAssistantPolicy = {
    ...DEFAULT_POLICY, id: 'turn-test',
    roleOf: async () => 'lead', toolsFor: async () => [], answersFreely: () => false, instructions: () => 'A test call.', cannotHelp: () => CAN_DO,
    context: async () => '', mayHold: () => true, logSpoken: async (_c, line) => { logged.push(line); return 'row'; },
  };
  /** Bounded: the owner runs on real timers here (one 100 ms frame per line). */
  const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100 && !(await ok()); i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); } };
  beforeEach(() => {
    logged.length = 0; bodies.length = 0; pickTool = 'cannot_help';
    process.env['OPENAI_API_KEY'] = 'test-key';
    _setTextFetch(async (_u, init) => { bodies.push(JSON.parse(init.body)); return { status: 200, text: async () => JSON.stringify({ output: [{ type: 'function_call', name: pickTool, arguments: '{}' }] }) }; });
  });
  afterEach(() => {
    off?.(); off = null; _setTextFetch(null);
    if (savedKey === undefined) delete process.env['OPENAI_API_KEY']; else process.env['OPENAI_API_KEY'] = savedKey;
  });

  it('a policy with the turn contract: the turn owner, and no speech-to-speech session is opened (nothing kept alive or billed)', async () => {
    off = registerMeetingAssistantPolicy('orgiq:initiative', contract);
    await boot();
    expect(runtime.handsfreeRun(CALL)).toBeInstanceOf(TurnOwner);
    expect(runtime.sessionOf(CALL)).toBeInstanceOf(OwnerSession);
  });

  it('no listening side in this process: nothing could hear the call, so Milo does not start', async () => {
    off = registerMeetingAssistantPolicy('orgiq:initiative', contract);
    await expect(boot(false)).rejects.toThrow(/no turn owner/);
    expect(runtime.isRunning(CALL)).toBe(false);
  });

  it("a Work call (the default policy) runs on the turn owner too: no speech-to-speech session", async () => {
    await boot();
    expect(runtime.handsfreeRun(CALL)).toBeInstanceOf(TurnOwner);
    expect(runtime.sessionOf(CALL)).toBeInstanceOf(OwnerSession);
  });

  it('a named sentence is decided once (store: false), its fixed line is logged, posted and then said; the room mix reaches no session', async () => {
    off = registerMeetingAssistantPolicy('orgiq:initiative', contract);
    await boot();
    now += 5_000; // the sentences below ended over QUIET_AFTER_MS ago on the session's clock, so nothing waits on real timers
    await store.setVoice(CALL, true); runtime.setVoice(CALL, true);
    expect(runtime.handsfreeRun(CALL)).toBeInstanceOf(TurnOwner);
    audioTap.sink!.append(pcm(1));
    listening!.emit('sentence', { userId: BOB, sentenceId: 's0', text: 'I think the cache is fine.', startMs: 0, endMs: 900, named: false });
    listening!.emit('sentence', { userId: ALICE, sentenceId: 's1', text: 'Milo, is my approach right?', startMs: 1000, endMs: 2200, named: true });
    await until(() => sent.length === 1 && mockPosts.replies.length === 1);
    await new Promise<void>((r) => setTimeout(r, 150)); // the frame has played out
    // No provider session exists to hear the room or to be kept alive.
    audioTap.sink!.append(pcm(2));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.store).toBe(false);
    expect(JSON.stringify(bodies[0]!.input)).toContain('Milo, is my approach right?');
    expect(logged.map((l) => [l.text, l.askedBy, l.tool])).toEqual([[CAN_DO, ALICE, 'cannot_help']]);
    expect(mockPosts.replies).toEqual([{ text: CAN_DO, askedBy: ALICE, askedByName: 'Alice' }]);
    expect(sent).toHaveLength(1);
    expect(floors.some((f) => f.handsfree && f.floor?.userId === ALICE)).toBe(true);
    // "Have Milo ask": the server's words go through the owner's mouth.
    expect(await runtime.sayHeldTextWhy(CALL, 'What is a hash map?', ALICE)).toEqual({ outcome: 'spoken', why: null });
    expect(sent).toHaveLength(2);
  });

  it('"Milo, stop listening" pauses the call through the same steps as the button', async () => {
    off = registerMeetingAssistantPolicy('orgiq:initiative', contract);
    await boot();
    now += 5_000; // past the quiet after the sentence below (M-8)
    pickTool = 'pause_listening';
    listening!.emit('sentence', { userId: ALICE, sentenceId: 's1', text: 'Milo, please stop listening for now.', startMs: 0, endMs: 1200, named: true });
    await until(async () => (await store.get(CALL))!.state === 'paused' && runtime.handsfreeRun(CALL) === null && mockPosts.notices.length > 0);
    expect((await store.get(CALL))!.state).toBe('paused');
    expect(mockPosts.notices.some((n) => n.includes('Alice'))).toBe(true);
    expect(runtime.handsfreeRun(CALL)).toBeNull();
  });

  it('a person who leaves the call is let go: their lane (and its transcription stream) closes, once', async () => {
    off = registerMeetingAssistantPolicy('orgiq:initiative', contract);
    seats = [{ userId: ALICE, active: true }, { userId: BOB, active: true }];
    await boot();
    await runtime.tick();
    expect(listening!.closedLanes).toEqual([]);
    seats = [{ userId: ALICE, active: true }, { userId: BOB, active: false }];
    now += 5_000; await runtime.tick();
    expect(listening!.closedLanes).toEqual([BOB]);
    now += 5_000; await runtime.tick();
    expect(listening!.closedLanes).toEqual([BOB]);
  });

  it('a stop closes the listening side and clears the floor', async () => {
    off = registerMeetingAssistantPolicy('orgiq:initiative', contract);
    await boot();
    const l = listening!;
    await runtime.stop(CALL); await flush();
    expect(l.closed).toBe(true);
    expect(runtime.handsfreeRun(CALL)).toBeNull();
    expect(floors.at(-1)).toMatchObject({ handsfree: false, floor: null });
  });
});

describe('Work on the turn owner (the default policy, catalogue tools in the asker\'s browser)', () => {
  let pick: { name: string; args: object } = { name: 'stay_silent', args: {} };
  const savedKey = process.env['OPENAI_API_KEY'];
  const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100 && !(await ok()); i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); } };
  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'test-key';
    _setTextFetch(async () => ({ status: 200, text: async () => JSON.stringify({ output: [{ type: 'function_call', name: pick.name, arguments: JSON.stringify(pick.args) }] }) }));
  });
  afterEach(() => {
    _setTextFetch(null);
    if (savedKey === undefined) delete process.env['OPENAI_API_KEY']; else process.env['OPENAI_API_KEY'] = savedKey;
  });
  const ask = (who: string, text: string, id: string) => listening!.emit('sentence', { userId: who, sentenceId: id, text, startMs: 0, endMs: 1200, named: true });
  const miloLines = async () => (await store.lines(CALL, 0, 100)).filter((l) => l.speakerName === 'Milo').map((l) => l.text);

  it('a member asks for a work-item search: the turn runs as them in their browser, and the line Milo says names the results', async () => {
    pick = { name: 'search', args: { query: 'login' } };
    await boot();
    now += 5_000;
    await store.setVoice(CALL, true); runtime.setVoice(CALL, true);
    ask(ALICE, 'Milo, find the work items about login.', 's1');
    await until(async () => (await runtime.turnsFor(CALL, ALICE)).length === 1);
    const [turn] = await runtime.turnsFor(CALL, ALICE);
    expect(turn).toMatchObject({ askedBy: ALICE, kind: 'read', tool: { name: 'search', args: { query: 'login' } } });
    expect(await runtime.turnsFor(CALL, BOB)).toEqual([]);
    const claimed = await runtime.claimTurn(CALL, turn!.turnId, ALICE);
    const claimId = (claimed as { turn: { claimId: string } }).turn.claimId;
    const say = 'Two work items match: Login timeout and Token refresh.';
    await runtime.submitResult(CALL, turn!.turnId, ALICE, { ok: true, claimId, output: { say, items: [] } });
    await until(() => sent.length === 1);
    expect(await miloLines()).toEqual([say]);
    expect(mockPosts.replies).toEqual([{ text: say, askedBy: ALICE, askedByName: 'Alice' }]);
    expect(sent).toHaveLength(1);
  });

  it('a typed "@Milo" request is the person\'s own sentence: the same turn runs as them, with no "only spoken requests" reply', async () => {
    pick = { name: 'search', args: { query: 'login' } };
    await boot();
    now += 5_000;
    await runtime.onTypedMessage(CALL, ALICE, '@Milo find the work items about login');
    await until(async () => (await runtime.turnsFor(CALL, ALICE)).length === 1);
    const [turn] = await runtime.turnsFor(CALL, ALICE);
    expect(turn).toMatchObject({ askedBy: ALICE, kind: 'read', tool: { name: 'search', args: { query: 'login' } } });
  });

  it('a write: a confirm card for the asker, and nothing said or posted as done before it is confirmed', async () => {
    pick = { name: 'create', args: { kind: 'work-item', title: 'Fix the login timeout' } };
    await boot();
    now += 5_000;
    ask(ALICE, 'Milo, create a work item to fix the login timeout.', 's1');
    await until(() => mockPosts.actions.length === 1);
    expect(mockPosts.actions[0]).toMatchObject({ askedBy: ALICE, tool: { name: 'create' } });
    await flush();
    expect(mockPosts.replies).toEqual([]);
    expect(await miloLines()).toEqual([]);
    // Pending until confirmed: the browser is given nothing to run.
    expect(await runtime.turnsFor(CALL, ALICE)).toEqual([]);
  });

  it('a private read: the answer goes to the asker\'s notifications, never aloud', async () => {
    pick = { name: 'budget', args: {} };
    await boot();
    now += 5_000;
    await store.setVoice(CALL, true); runtime.setVoice(CALL, true);
    ask(BOB, 'Milo, how much of my budget is left?', 's1');
    await until(async () => (await runtime.turnsFor(CALL, BOB)).length === 1);
    const [turn] = await runtime.turnsFor(CALL, BOB);
    expect(turn!.kind).toBe('private-read');
    const claimed = await runtime.claimTurn(CALL, turn!.turnId, BOB);
    await runtime.submitResult(CALL, turn!.turnId, BOB, { ok: true, claimId: (claimed as { turn: { claimId: string } }).turn.claimId, output: { say: 'You have 40 dollars left this month.' } });
    await until(() => mockPosts.privates.length === 1);
    expect(mockPosts.privates).toEqual([{ userId: BOB, text: 'You have 40 dollars left this month.' }]);
    await flush();
    expect(mockPosts.replies).toEqual([{ text: 'Answered privately for Bob.', askedBy: BOB, askedByName: 'Bob' }]);
    expect(sent).toEqual([]);
  });

  it('two colleagues talking: silence, no turn, no line', async () => {
    pick = { name: 'stay_silent', args: {} };
    await boot();
    now += 5_000;
    ask(ALICE, 'Bob, I think Milo got the date wrong yesterday.', 's1');
    await new Promise<void>((r) => setTimeout(r, 200)); await flush();
    expect(await runtime.turnsFor(CALL, ALICE)).toEqual([]);
    expect(mockPosts.replies).toEqual([]);
    expect(await miloLines()).toEqual([]);
  });
});

describe('the turn owner\'s guards (ledger M-6: the request cap and the deaf watch)', () => {
  let decides = 0;
  const savedKey = process.env['OPENAI_API_KEY'];
  const savedMax = process.env['MEETING_ASSISTANT_MAX_REQUESTS'];
  beforeEach(() => {
    decides = 0;
    process.env['OPENAI_API_KEY'] = 'test-key';
    _setTextFetch(async () => { decides += 1; return { status: 200, text: async () => JSON.stringify({ output: [{ type: 'function_call', name: 'search', arguments: '{"query":"login"}' }] }) }; });
  });
  afterEach(() => {
    _setTextFetch(null);
    if (savedKey === undefined) delete process.env['OPENAI_API_KEY']; else process.env['OPENAI_API_KEY'] = savedKey;
    if (savedMax === undefined) delete process.env['MEETING_ASSISTANT_MAX_REQUESTS']; else process.env['MEETING_ASSISTANT_MAX_REQUESTS'] = savedMax;
  });

  it('past the request cap no sentence is decided (nothing paid for), and the cap is said once', async () => {
    process.env['MEETING_ASSISTANT_MAX_REQUESTS'] = '1';
    const asked = { askedBy: ALICE, text: 'Milo, earlier.', lines: [], startedAt: now, endedAt: now };
    await store.addRequest(CALL, { id: 'r1', ...asked }); await store.addRequest(CALL, { id: 'r2', ...asked });
    await boot();
    now += 5_000;
    listening!.emit('sentence', { userId: ALICE, sentenceId: 's1', text: 'Milo, find the work items about login.', startMs: 0, endMs: 1200, named: true });
    listening!.emit('sentence', { userId: BOB, sentenceId: 's2', text: 'Milo, what time is it?', startMs: 2000, endMs: 3000, named: true });
    for (let i = 0; i < 20; i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); }
    expect(decides).toBe(0);
    expect(await runtime.turnsFor(CALL, ALICE)).toEqual([]);
    expect(mockPosts.notices.filter((n) => /reached its limit of 1 requests/.test(n))).toHaveLength(1);
  });

  it('a minute of voices and no words from them: Milo says so once and opens a fresh turn owner', async () => {
    seats = [{ userId: ALICE, active: true }];
    await boot();
    const first = runtime.sessionOf(CALL);
    // A minute of Alice's voice reaches the listening side, and not one line comes back from it.
    audioTap.sink!.placed!(ALICE, Buffer.alloc(24_000 * 2 * 61, 0x40), 0);
    now += 61_000;
    await runtime.tick();
    expect(mockPosts.notices).toEqual([NO_WORDS_NOTICE]);
    expect(runtime.sessionOf(CALL)).toBeInstanceOf(OwnerSession);
    expect(runtime.sessionOf(CALL)).not.toBe(first);
  });
});

// Approved speech (interviews decision 9): words the server holds are said only as they are, or stay in the chat. Every call runs on
// the turn owner, which says held words through its own mouth (orchestrator.ts `sayHeldTextWhy` -> turn-owner.ts `sayLine`), so
// nothing a live model says on its own reaches the call. The words check itself (approved-speech.ts) is pure and tested first.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => ({ grants: { orgiq: ['member'] } })) }));
jest.mock('../../social-notify.js', () => ({ notify: jest.fn(async () => []) }));
const mockPosts = { replies: [] as string[], notices: [] as string[], approved: [] as string[] };
const mockTrace: Array<{ ev: string; f: Record<string, unknown> }> = [];
jest.mock('../trace.js', () => ({ trace: (ev: string, f: Record<string, unknown> = {}) => { mockTrace.push({ ev, f }); } }));
// The turn owner's voice: a tone that says the logged words, so nothing reaches a provider.
jest.mock('../../voice/speech.js', () => ({
  speechBackend: () => ({ id: 'tone', sampleRate: 24_000, speak: async (text: string, o: { onInput(t: string): void; onAudio(b: Buffer): void }) => { o.onInput(text); o.onAudio(Buffer.alloc(4800, 1)); return { firstAudioMs: 0, ms: 0, bytes: 4800 }; } }),
}));
jest.mock('../chat.js', () => ({
  nameOf: async (id: string) => id,
  postReply: async (_c: string, r: { text: string }) => { mockPosts.replies.push(r.text); return { id: 'm' }; },
  postApprovedAnswer: async (_c: string, text: string) => { mockPosts.approved.push(text); return { id: 'a' }; },
  postPrivately: async () => true,
  postNoticeQuietly: async (_c: string, text: string) => { mockPosts.notices.push(text); },
  noticeText: (jest.requireActual('../chat.js') as typeof import('../chat.js')).noticeText,
  postAction: async () => ({ message: { id: 'x' }, created: true }),
  moveAction: async () => null,
}));

import { LineIntake } from '../intake.js';
import { MemoryAssistantStore } from '../store.js';
import { MockTranscriptSource } from '../transcript-source.js';
import { AssistantRuntime, type RuntimeDeps, type StartContext } from '../orchestrator.js';
import { newAssistantSession } from '../types.js';
import { setAssistantStore } from '../store-select.js';
import { DEFAULT_POLICY, registerMeetingAssistantPolicy, type MeetingAssistantPolicy } from '../policy.js';
import type { HandsfreeClock } from '../turn/listening-types.js';
import { FakeListening, type FakeClock } from './handsfree-fakes.js';
import { NOT_SAID_ALOUD, numberWords, ordinalWords, speakableText, spokenWords } from '../approved-speech.js';

const CALL = 'call-say';
const ALICE = 'u-alice', GUEST = 'guest:inv-1';
const T0 = Date.parse('2026-11-17T12:00:00.000Z');
const QUESTION = 'Walk me through how you would design a rate limiter for a public API.';
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>((r) => setImmediate(r)); };

describe('speakable words (approved-speech.ts)', () => {
  it('normalises how a provider says the words: numbers, ordinals, case, punctuation and spacing', () => {
    expect(spokenWords('  What’s   your  approach? ')).toBe('whats your approach');
    expect(numberWords('59')).toBe('fifty-nine');
    expect(numberWords('999')).toBe('nine hundred ninety-nine');
    expect(numberWords('1200')).toBe('one thousand two hundred');
    expect(ordinalWords('21')).toBe('twenty-first');
    expect(speakableText('About 59 minutes are left.')).toBe('About fifty-nine minutes are left.');
    expect(NOT_SAID_ALOUD).toBe('Milo could not say it aloud. The question is in the call chat.');
  });
});

// A call whose policy relays nothing of a live model (an interview's shape); like every policy it has the turn contract.
const NO_RELAY: MeetingAssistantPolicy = { ...DEFAULT_POLICY, id: 'say-test', relaysLiveSpeech: () => false };
/** The runtime's deps for a call the turn owner runs: no session factory, since no speech-to-speech session is made (M-6). */
const turnOwnerDeps = (d: Partial<RuntimeDeps>): RuntimeDeps => d as RuntimeDeps;

describe('held words on the turn owner (orchestrator.ts sayHeldTextWhy)', () => {
  let unregister: (() => void) | null = null;
  let now: number;
  let store: MemoryAssistantStore;
  let intake: LineIntake;
  let runtime: AssistantRuntime | null;
  let sent: number[];
  beforeAll(() => { unregister = registerMeetingAssistantPolicy('orgiq:saytest', NO_RELAY); });
  afterAll(() => { unregister?.(); });
  beforeEach(async () => {
    now = T0; sent = []; mockTrace.length = 0; runtime = null;
    mockPosts.replies.length = 0; mockPosts.notices.length = 0; mockPosts.approved.length = 0;
    store = new MemoryAssistantStore(); setAssistantStore(store);
    const source = new MockTranscriptSource();
    intake = new LineIntake(store, { clock: () => now, tickMs: 0, source: () => source });
    intake.start(CALL);
    await store.create({
      callId: CALL, tenant: 'orgiq', lobby: 'orgiq:saytest:round-1', initiativeId: null, state: 'listening', invitedBy: ALICE, invitedAt: now,
      pausedBy: null, leftAt: null, leftBy: null, acked: [ALICE, GUEST], attendees: [ALICE, GUEST], presentAtInvite: [ALICE, GUEST],
      requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [], session: newAssistantSession(3600),
    });
    runtime = new AssistantRuntime(turnOwnerDeps({
      store: () => store, intake: () => intake, clock: () => now, rolesOf: async () => ['member'],
      handsfree: (_call: unknown, clock: HandsfreeClock) => ({ listening: new FakeListening(clock as unknown as FakeClock) as never }),
      voiceSink: (_ch, frame) => { sent.push(frame.data.seq); return true; },
    }), { tickMs: 0 });
    const ctx: StartContext = { callId: CALL, tenant: 'orgiq', inviterId: ALICE, roster: ['Alice'], recordName: 'Round' };
    await runtime.start(ctx);
    now += 5_000;
  });
  afterEach(async () => { await runtime?.dispose(); intake.dispose(); setAssistantStore(null); });
  const voiceOn = async (on: boolean) => { await store.setVoice(CALL, on); runtime!.setVoice(CALL, on); };

  it('with the voice on, the words are said through the turn owner\'s mouth and relayed', async () => {
    await voiceOn(true);
    expect(await runtime!.sayHeldTextWhy(CALL, QUESTION, ALICE)).toEqual({ outcome: 'spoken', why: null });
    await flush();
    expect(sent.length).toBeGreaterThan(0);
    // The caller logs and posts held words; the turn owner says them and posts nothing of its own.
    expect(mockPosts.replies).toEqual([]);
  });

  it('voice off, or paused: chat only, nothing relayed, and the trace says why in codes', async () => {
    expect(await runtime!.sayHeldTextWhy(CALL, QUESTION, ALICE)).toEqual({ outcome: 'posted', why: 'voice-off' });
    await voiceOn(true);
    await store.transition(CALL, { from: ['listening'], to: 'paused', by: ALICE, at: now });
    await runtime!.pause(CALL);
    // Paused, the turn owner is closed: the words stay in the chat (the reason code is the room mix's 'no-say' until that path goes).
    expect(await runtime!.sayHeldTextWhy(CALL, QUESTION, ALICE)).toMatchObject({ outcome: 'posted' });
    await flush();
    expect(sent).toEqual([]);
    expect(mockTrace.filter((t) => t.ev === 'voice.approved').map((t) => t.f)).toContainEqual({ decision: 'chat', why: 'voice-off' });
    expect(JSON.stringify(mockTrace.filter((t) => t.ev === 'voice.approved'))).not.toContain('rate limiter');
  });

  it('empty words are not said, and a call with no assistant running says so', async () => {
    await voiceOn(true);
    expect(await runtime!.sayHeldTextWhy(CALL, '   ', ALICE)).toEqual({ outcome: 'posted', why: 'empty' });
    expect(await runtime!.sayHeldTextWhy('call-none', QUESTION, ALICE)).toEqual({ outcome: 'no-call', why: null });
    await flush();
    expect(sent).toEqual([]);
  });
});

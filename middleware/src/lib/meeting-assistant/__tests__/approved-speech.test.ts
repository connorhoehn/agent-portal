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
import type { HandsfreeClock } from '../handsfree/types.js';
import { FakeListening, type FakeClock } from './handsfree-fakes.js';
import { heardPart, NOT_SAID_ALOUD, numberWords, ordinalWords, saidSoFar, saidVerbatim, sayBoundMs, speakableText, spokenWords } from '../approved-speech.js';

const CALL = 'call-say';
const ALICE = 'u-alice', GUEST = 'guest:inv-1';
const T0 = Date.parse('2026-11-17T12:00:00.000Z');
const QUESTION = 'Walk me through how you would design a rate limiter for a public API.';
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>((r) => setImmediate(r)); };

describe('the words check (approved-speech.ts)', () => {
  it('compares words only: case, punctuation, curly quotes and spacing aside; anything else differs', () => {
    expect(spokenWords('  What’s   your  approach? ')).toBe('whats your approach');
    expect(saidVerbatim(QUESTION, QUESTION.toUpperCase().replace(/\./, ''))).toBe(true);
    expect(saidVerbatim(QUESTION, `${QUESTION} Take your time.`)).toBe(false);
    expect(saidVerbatim(QUESTION, 'How would you design a rate limiter?')).toBe(false);
    expect(saidVerbatim('', '')).toBe(false);
    expect(saidVerbatim(QUESTION, null)).toBe(false);
  });

  it('normalises how a provider says the words: numbers, ordinals, percent, compounds, contractions', () => {
    expect(numberWords('59')).toBe('fifty-nine');
    expect(numberWords('999')).toBe('nine hundred ninety-nine');
    expect(numberWords('1200')).toBe('one thousand two hundred');
    expect(ordinalWords('21')).toBe('twenty-first');
    expect(speakableText('About 59 minutes are left.')).toBe('About fifty-nine minutes are left.');
    expect(saidVerbatim('About 59 minutes are left in this round.', 'About fifty-nine minutes are left in this round.')).toBe(true);
    expect(saidVerbatim('About 59 minutes are left in this round.', 'About fifty nine minutes are left in this round')).toBe(true);
    expect(saidVerbatim('We have 105 rows.', 'We have one hundred and five rows.')).toBe(true);
    expect(saidVerbatim('Take the 1st and 3rd cases.', 'Take the first and third cases.')).toBe(true);
    expect(saidVerbatim('Cut latency by 40%.', 'Cut latency by forty percent.')).toBe(true);
    expect(saidVerbatim('A 2.5 second budget.', 'A two point five second budget.')).toBe(true);
    expect(saidVerbatim('It handles 1,000 writes.', 'It handles one thousand writes.')).toBe(true);
    expect(saidVerbatim('survives a region failover', 'survives a region fail over')).toBe(true);
    expect(saidVerbatim('a double-entry ledger', 'a double entry ledger')).toBe(true);
    expect(saidVerbatim('a write-ahead log', 'a writeahead log')).toBe(true);
    expect(saidVerbatim("Don't skip the edge cases; you're fine.", 'Do not skip the edge cases; you are fine.')).toBe(true);
    expect(saidVerbatim('You cannot retry it.', "You can't retry it.")).toBe(true);
  });

  it('still withholds a paraphrase or any word added, dropped or changed', () => {
    expect(saidVerbatim('About 59 minutes are left in this round.', 'About sixty minutes are left in this round.')).toBe(false);
    expect(saidVerbatim('About 59 minutes are left in this round.', 'About fifty-nine minutes left in this round.')).toBe(false);
    expect(saidVerbatim('About 59 minutes are left in this round.', 'About fifty-nine minutes are left in this round. Good luck.')).toBe(false);
    expect(saidVerbatim('Cut latency by 40%.', 'Cut latency by forty.')).toBe(false);
    expect(saidVerbatim('survives a region failover', 'survives a regional failover')).toBe(false);
    expect(saidVerbatim("Don't skip the edge cases.", 'Do skip the edge cases.')).toBe(false);
    expect(saidVerbatim('Take the 1st case.', 'Take the third case.')).toBe(false);
    expect(saidVerbatim(QUESTION, 'Walk me through how you would build a rate limiter for a public API.')).toBe(false);
  });
  it('the words so far: a start of the text counts (a word cut part way too); a changed, added or run-on word does not', () => {
    const T = 'About 59 minutes are left in this round.';
    for (const ok of ['About', 'about fif', 'About fifty-nine minutes', 'About fifty nine minutes are left in this round.']) expect(saidSoFar(T, ok)).toBe(true);
    for (const no of ['', 'Around', 'About sixty', 'About fifty-nine minutes are left in this round. Good luck', 'About fifty-nine hours']) expect(saidSoFar(T, no)).toBe(false);
  });

  it('the bound grows with the words and is capped', () => {
    expect(sayBoundMs('x')).toBeGreaterThanOrEqual(8000);
    expect(sayBoundMs('x'.repeat(5000))).toBe(45_000);
    expect(NOT_SAID_ALOUD).toBe('Milo could not say it aloud. The question is in the call chat.');
  });

  it('heardPart: whole words only, as far as the audio can have carried', () => {
    expect(heardPart('Walk me through how you', 400)).toBe('Walk me');
    expect(heardPart('Walk me through how you', 10_000)).toBe('Walk me through how you');
    expect(heardPart('Walk', 100)).toBe('');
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

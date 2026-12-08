// The PCM sink's rules (docs/meeting-assistant-design.md decisions 1, 2, 8, 9), against the real runtime, store, intake and mixer
// on the turn owner, with a fake listening side (handsfree-fakes.ts) standing in for the per-person transcription: the token, the
// participant map, the acknowledgement gate, pause and leave, and whose audio the listening side is handed.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => null) }));
jest.mock('../chat.js', () => ({
  nameOf: async (id: string) => id, postReply: async () => ({ id: 'm' }), postPrivately: async () => true, postNoticeQuietly: async () => undefined,
  postAction: async () => ({ message: { id: 'm' }, created: true }), moveAction: async () => null,
}));

import { createHash } from 'node:crypto';
import { AudioIntake, hashToken } from '../audio-intake.js';
import { int16ToPcm, pcmToInt16 } from '../mixer.js';
import { LineIntake } from '../intake.js';
import { MemoryAssistantStore } from '../store.js';
import { MockTranscriptSource } from '../transcript-source.js';
import { AssistantRuntime, type RuntimeDeps, type StartContext } from '../orchestrator.js';
import type { HandsfreeClock } from '../turn/listening-types.js';
import { FakeListening, type FakeClock } from './handsfree-fakes.js';
import { newAssistantSession, sessionOf } from '../types.js';
import { setAssistantStore } from '../store-select.js';

const CALL = 'call-1', ARN = 'arn:aws:ivs:us-east-1:000000000000:channel/room-1';
const ANA = 'u-ana', BEN = 'u-ben', CY = 'u-cy', DEE = 'u-dee';
const PID = { ana: `${ANA}-lq1a2b`, ben: `${BEN}-lq1a2c`, cy: `${CY}-lq1a2d`, dee: `${DEE}-lq1a2e` };
const T0 = Date.parse('2026-11-13T12:00:00.000Z');

/** The runtime's deps for a call the turn owner runs: no session factory, since no speech-to-speech session is made (M-6). */
const turnOwnerDeps = (d: Partial<RuntimeDeps>): RuntimeDeps => d as RuntimeDeps;
/** Is there voice in a placed chunk (a tap sends nothing in silence, but the mixer may place a quiet tail)? */
const voiced = (pcm: Buffer): boolean => { const v = pcmToInt16(pcm); let sum = 0; for (const x of v) sum += x * x; return v.length > 0 && Math.sqrt(sum / v.length) > 400; };

const sine = (hz: number, ms: number, phase = 0): Buffer => int16ToPcm(Int16Array.from({ length: Math.round(ms * 16) }, (_, i) => Math.round(8000 * Math.sin(2 * Math.PI * hz * ((i + phase) / 16000)))));
const headers = (participantId: string, over: Partial<Record<string, string>> = {}) => ({ channelArn: ARN, participantId, sampleRate: '16000', encoding: 'pcm_s16le', channels: '1', ...over });

let now: number;
let store: MemoryAssistantStore;
let source: MockTranscriptSource;
let intake: LineIntake;
let audio: AudioIntake;
let runtime: AssistantRuntime;
let listening: FakeListening | null;
/** What the listening side was handed, person by person, on the session's clock. */
let placed: Array<{ userId: string; atMs: number; voiced: boolean }>;
let token: string;
const ctx: StartContext = { callId: CALL, tenant: 'orgiq', inviterId: ANA, roster: ['Ana', 'Ben', 'Cy'], recordName: null };
/** The people whose voice reached the listening side, in the order they were first heard. */
const heardWho = () => [...new Set(placed.filter((p) => p.voiced).map((p) => p.userId))];

async function setUp(acked: string[]): Promise<void> {
  now = T0; listening = null; placed = [];
  store = new MemoryAssistantStore(); setAssistantStore(store);
  source = new MockTranscriptSource();
  intake = new LineIntake(store, { clock: () => now, tickMs: 0, source: () => source });
  intake.start(CALL);
  audio = new AudioIntake(() => store, { clock: () => now, tickMs: 0 });
  // The call's policy (Work's) has the turn contract, so the turn owner hears it; no speech-to-speech session is ever made.
  runtime = new AssistantRuntime(turnOwnerDeps({ store: () => store, intake: () => intake, clock: () => now, rolesOf: async () => ['member'], audio,
    handsfree: (_call: unknown, clock: HandsfreeClock) => {
      listening = new FakeListening(clock as unknown as FakeClock);
      listening.on('frame', (e) => { placed.push({ userId: e.userId, atMs: e.atMs, voiced: voiced(e.pcm) }); });
      return { listening: listening as never };
    } }), { tickMs: 0 });
  await store.create({
    callId: CALL, tenant: 'orgiq', lobby: 'orgiq:dm:a:b:c', initiativeId: null, state: 'listening', invitedBy: ANA, invitedAt: now, pausedBy: null, leftAt: null, leftBy: null,
    acked, attendees: [ANA, BEN, CY], presentAtInvite: [ANA, BEN, CY], requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [], session: newAssistantSession(3600),
  });
  await runtime.start(ctx);
  token = await audio.arm(CALL, ARN);
  for (const [who, id] of [[ANA, PID.ana], [BEN, PID.ben], [CY, PID.cy]] as const) await audio.bindParticipant(CALL, id, who);
}
afterEach(async () => { await runtime.dispose(); audio.dispose(); intake.dispose(); setAssistantStore(null); });

/** One speaker talks for `ms`, 200 ms of audio at a time at real-time pace; everyone else's chunks are not sent (a tap sends nothing in silence). */
async function speak(who: keyof typeof PID, hz: number, ms: number, tok = token): Promise<string[]> {
  const results: string[] = [];
  for (let t = 0; t < ms; t += 200) {
    results.push(audio.accept(tok, headers(PID[who]), sine(hz, 200, t * 16)));
    now += 200; await audio.tick();
  }
  return results;
}
const quiet = async (ms: number) => { for (let t = 0; t < ms; t += 100) { now += 100; await audio.tick(); } };
const send = async (frames: Array<{ who: keyof typeof PID; hz: number }>) => { for (const f of frames) audio.accept(token, headers(PID[f.who]), sine(f.hz, 200)); };

describe('audio that arrives before the session is open', () => {
  beforeEach(() => setUp([ANA, BEN, CY]));

  it('is refused, and the time base starts when the session attaches, so what comes after sits where it would have with no early audio', async () => {
    audio.suspend(CALL); // armed, but the session is not open yet
    for (let i = 0; i < 5; i += 1) { expect(audio.accept(token, headers(PID.ana), sine(300, 200))).toBe('unknown'); now += 200; await audio.tick(); }
    const placed: number[] = []; const frames: Buffer[] = [];
    audio.attach(CALL, { append: (f) => frames.push(f), placed: (_u, _pcm, at) => placed.push(at) });
    now += 200; // the first chunk after the attach holds the 200 ms before it arrived
    expect(audio.accept(token, headers(PID.ana), sine(300, 200))).toBe('mixed');
    // session ms 0 is the attach: the chunk's audio began at 0, and it plays after the 300 ms playout delay
    expect(placed).toEqual([300]);
    await audio.tick();
    expect(frames).toHaveLength(2);
  });
});

describe('the sink token', () => {
  beforeEach(() => setUp([ANA, BEN, CY]));

  it('lets a chunk in only with the live token and the call\'s own channel; everything else looks the same', () => {
    expect(audio.admit(token, ARN)).toBe('ok');
    expect(audio.admit(token, `${ARN}x`)).toBe('unknown');
    expect(audio.admit(token, undefined)).toBe('unknown');
    expect(audio.admit(`${token.slice(0, 42)}${token.endsWith('A') ? 'B' : 'A'}`, ARN)).toBe('unknown');
    expect(audio.admit('short', ARN)).toBe('unknown');
    expect(audio.admit('A'.repeat(43), ARN)).toBe('unknown');
    expect(audio.accept(token, headers(PID.ana, {}), sine(300, 200))).toBe('mixed');
    expect(audio.accept('A'.repeat(43), headers(PID.ana), sine(300, 200))).toBe('unknown');
  });

  it('is 32 random bytes, and only its hash is kept on the record', async () => {
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    const rec = (await store.get(CALL))!;
    expect(sessionOf(rec).sinkTokenHash).toBe(createHash('sha256').update(token).digest('base64url'));
    expect(JSON.stringify(rec)).not.toContain(token);
    expect(hashToken(token)).toHaveLength(32);
  });

  it('dies the moment the assistant is paused, and a resumed call gets a new token (the old one stays dead)', async () => {
    expect(audio.admit(token, ARN)).toBe('ok');
    await store.transition(CALL, { from: ['listening'], to: 'paused', by: BEN, at: now });
    await runtime.pause(CALL);
    expect(audio.admit(token, ARN)).toBe('unknown');
    expect(audio.accept(token, headers(PID.ana), sine(300, 200))).toBe('unknown');
    expect((await store.get(CALL))!.session?.sinkTokenHash).toBeNull();
    await store.transition(CALL, { from: ['paused'], to: 'listening', by: BEN, at: now });
    await runtime.resume(CALL);
    expect(audio.admit(token, ARN)).toBe('unknown');
    const fresh = await audio.arm(CALL, ARN);
    expect(fresh).not.toBe(token);
    expect(audio.admit(fresh, ARN)).toBe('ok');
    expect(audio.admit(token, ARN)).toBe('unknown');
  });

  it('dies when the assistant leaves', async () => {
    await store.transition(CALL, { from: ['listening'], to: 'left', by: ANA, at: now });
    await runtime.stop(CALL);
    expect(audio.admit(token, ARN)).toBe('unknown');
    expect(audio.accept(token, headers(PID.ana), sine(300, 200))).toBe('unknown');
  });

  it('is rate limited per token, generously: a tap\'s five chunks a second for eight speakers never trips it', () => {
    let limited = 0;
    for (let i = 0; i < 400; i += 1) if (audio.admit(token, ARN) === 'limited') limited += 1;
    expect(limited).toBeGreaterThan(150);
    now += 1000;
    expect(audio.admit(token, ARN)).toBe('ok');
    // Forty chunks a second for ten seconds (8 speakers x 5) is fine.
    for (let t = 0; t < 10; t += 1) for (let i = 0; i < 40; i += 1) { now += 25; expect(audio.admit(token, ARN)).toBe('ok'); }
  });

  it('refuses a chunk in the wrong format and an oversize one', () => {
    expect(audio.accept(token, headers(PID.ana, { sampleRate: '48000' }), sine(300, 200))).toBe('bad-format');
    expect(audio.accept(token, headers(PID.ana, { channels: '2' }), sine(300, 200))).toBe('bad-format');
    expect(audio.accept(token, headers(PID.ana, { encoding: 'opus' }), sine(300, 200))).toBe('bad-format');
    expect(audio.accept(token, headers(PID.ana), Buffer.alloc(64 * 1024 + 2))).toBe('bad-format');
    expect(audio.accept(token, headers(PID.ana), Buffer.alloc(0))).toBe('bad-format');
  });
});

describe('who a participant is', () => {
  beforeEach(() => setUp([ANA, BEN, CY]));

  it('audio from a participant id nobody bound is dropped, never mixed, and counted on the record', async () => {
    expect(audio.accept(token, headers(PID.dee), sine(300, 200))).toBe('unmapped');
    expect(audio.accept(token, headers('stranger-1'), sine(300, 200))).toBe('unmapped');
    expect(audio.accept(token, headers(''), sine(300, 200))).toBe('unmapped');
    await quiet(1000);
    expect(placed).toEqual([]);
    await audio.flush(CALL);
    expect(sessionOf((await store.get(CALL))!).unmappedChunks).toBe(3);
  });

  it('an id is bound to one person: a second person cannot take it, the same person can repeat it, the count per person is capped', async () => {
    expect(await audio.bindParticipant(CALL, PID.dee, DEE)).toBe('bound');
    expect(await audio.bindParticipant(CALL, PID.dee, DEE)).toBe('bound');
    expect(await audio.bindParticipant(CALL, PID.dee, BEN)).toBe('taken');
    expect(audio.userOf(CALL, PID.dee)).toBe(DEE);
    for (let i = 0; i < 7; i += 1) expect(await audio.bindParticipant(CALL, `${DEE}-x${i}`, DEE)).toBe('bound');
    // The ninth id replaces the oldest binding of the SAME person (audit Low: a reconnect got a new id and the cap was never released).
    expect(await audio.bindParticipant(CALL, `${DEE}-x9`, DEE)).toBe('bound');
    expect(audio.userOf(CALL, PID.dee)).toBeNull();
    expect(audio.userOf(CALL, `${DEE}-x9`)).toBe(DEE);
    expect(audio.userOf(CALL, `${DEE}-x0`)).toBe(DEE);
    expect(audio.userOf(CALL, PID.ana)).toBe(ANA);              // nobody else's binding moved
    expect([...Array(9).keys()].filter((i) => audio.userOf(CALL, i === 8 ? `${DEE}-x9` : `${DEE}-x${i}`) === DEE).length).toBeLessThanOrEqual(8);
  });

  it('the rate limit grows with the people bound on the call: 150 chunks a second trips a three-person call, not a thirty-person one', async () => {
    const rate = (n: number) => { let limited = 0; for (let i = 0; i < n; i += 1) { now += Math.floor(1000 / 150); if (audio.admit(token, ARN) === 'limited') limited += 1; } return limited; };
    expect(rate(1500)).toBeGreaterThan(100);                    // ten seconds at 150 a second against a floor of 100
    now += 5000;
    for (let u = 0; u < 5; u += 1) for (let i = 0; i < 7; i += 1) await audio.bindParticipant(CALL, `u-many${u}-p${i}`, `u-many${u}`);
    now += 5000;
    expect(rate(1500)).toBe(0);                                 // 38 bound people: 8 each, 304 a second
  });

  it('the bindings are kept across a pause and dropped when the call ends without a dismiss', async () => {
    await store.transition(CALL, { from: ['listening'], to: 'paused', by: BEN, at: now });
    await runtime.pause(CALL);
    for (let i = 0; i < 4; i += 1) await new Promise<void>((r) => setImmediate(r));
    expect(audio.userOf(CALL, PID.ana)).toBe(ANA);
    await store.transition(CALL, { from: ['paused'], to: 'left', by: 'system', at: now });
    audio.detach(CALL); // what the stop path does; the dismiss route's `forget` is not called
    for (let i = 0; i < 4; i += 1) await new Promise<void>((r) => setImmediate(r));
    expect(audio.userOf(CALL, PID.ana)).toBeNull();
  });

  it('the bindings survive on the record (a resumed call keeps them)', async () => {
    expect(sessionOf((await store.get(CALL))!).participants).toMatchObject({ [PID.ana]: ANA, [PID.ben]: BEN });
  });
});

describe('the acknowledgement gate (decision 8)', () => {
  it('audio from someone who has not acknowledged is dropped before the mixer and the listening side', async () => {
    await setUp([ANA]); // the inviter only: Ben and Cy have not acknowledged
    expect(await speak('ben', 300, 1000)).toEqual(Array(5).fill('unacked'));
    await quiet(1500);
    expect(placed).toEqual([]);
    expect(listening!.opened).toEqual([]);
    await audio.flush(CALL);
    expect(sessionOf((await store.get(CALL))!).unackedChunks).toBe(5);
  });

  it('the inviter is admitted without an ack; an acknowledgement opens the gate at once', async () => {
    await setUp([ANA]);
    expect(await speak('ana', 300, 400)).toEqual(['mixed', 'mixed']);
    await store.ack(CALL, BEN);
    await audio.refresh(CALL);
    expect(await speak('ben', 300, 400)).toEqual(['mixed', 'mixed']);
    await quiet(1000);
    expect(heardWho()).toEqual([ANA, BEN]);
  });

  it('while paused every chunk is dropped even before the session is torn down, and after leaving the token is dead', async () => {
    await setUp([ANA, BEN, CY]);
    await store.transition(CALL, { from: ['listening'], to: 'paused', by: ANA, at: now });
    await audio.refresh(CALL);
    expect(await speak('ana', 300, 400)).toEqual(['not-listening', 'not-listening']);
    await runtime.pause(CALL);
    expect(audio.accept(token, headers(PID.ana), sine(300, 200))).toBe('unknown');
    expect(placed).toEqual([]);
  });
});

describe('each person\'s audio reaches the listening side as their own (decision 2)', () => {
  beforeEach(() => setUp([ANA, BEN, CY]));

  it('three speakers taking turns are handed over person by person, in order, on one time base', async () => {
    await speak('ana', 220, 1600); await quiet(1000);
    await speak('ben', 360, 1400); await quiet(1000);
    await speak('cy', 510, 1800); await quiet(1500);
    expect(heardWho()).toEqual([ANA, BEN, CY]);
    const first = (who: string) => placed.find((p) => p.userId === who && p.voiced)!.atMs;
    const last = (who: string) => [...placed].reverse().find((p) => p.userId === who && p.voiced)!.atMs;
    expect(last(ANA)).toBeLessThan(first(BEN));
    expect(last(BEN)).toBeLessThan(first(CY));
  });

  it('overlapping speech hands both people over, each on their own lane, at the same moments', async () => {
    // Ana starts, Ben joins in half way: 200 ms steps, both sending.
    for (let t = 0; t < 2400; t += 200) {
      audio.accept(token, headers(PID.ana), sine(220, 200, t * 16));
      if (t >= 800) audio.accept(token, headers(PID.ben), sine(360, 200, t * 16));
      now += 200; await audio.tick();
    }
    await quiet(1500);
    expect(heardWho()).toEqual([ANA, BEN]);
    const at = (who: string) => new Set(placed.filter((p) => p.userId === who && p.voiced).map((p) => p.atMs));
    const both = [...at(BEN)].filter((ms) => at(ANA).has(ms));
    expect(both.length).toBeGreaterThan(0);
  });

  it('the listening side is ticked once per 100 ms of wall time, silence included', async () => {
    const before = listening!.ticks;
    await quiet(2000);
    expect(listening!.ticks - before).toBe(20);
  });
});

describe('the audio is never kept', () => {
  it('nothing about the audio lands on the record: only counters and the hash', async () => {
    await setUp([ANA, BEN, CY]);
    await send([{ who: 'ana', hz: 300 }]); await quiet(500); await audio.flush(CALL);
    const json = JSON.stringify(await store.get(CALL));
    expect(json.length).toBeLessThan(4000);
  });
});

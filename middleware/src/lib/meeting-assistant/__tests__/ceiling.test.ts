// The listening ceiling, its warning, extension, the per-call request cap and the settlement (package 4a, decision 10).
// The call runs on the turn owner (its policy, Work's, has the turn contract) with a fake listening side (handsfree-fakes.ts).
// The clock is a variable; nothing sleeps. Spend is a recorder: the real holds and ledger are covered by
// routes/__tests__/meeting-assistant-spend.test.ts.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
// Alice is a member of the Work tenant (the default policy's roles are a person's grants).
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => ({ grants: { orgiq: ['member'] } })) }));
const mockPosts = { replies: [] as string[], notices: [] as string[] };
jest.mock('../chat.js', () => ({
  nameOf: async (id: string) => ({ 'u-alice': 'Alice', 'u-bob': 'Bob' } as Record<string, string>)[id] ?? id,
  postReply: async (_c: string, r: { text: string }) => { mockPosts.replies.push(r.text); return { id: 'm' }; },
  postPrivately: async () => true,
  postNoticeQuietly: async (_c: string, text: string) => { mockPosts.notices.push(text); },
  postAction: async () => ({ message: { id: 'm' }, created: true }),
  moveAction: async () => null,
}));
jest.mock('../../call-chat.js', () => ({ callChatRuntime: () => ({ seatedUsers: async () => [{ userId: 'u-alice', active: true }] }) }));

import { LineIntake } from '../intake.js';
import { MemoryAssistantStore } from '../store.js';
import { MockTranscriptSource } from '../transcript-source.js';
import { AssistantRuntime, type RuntimeDeps } from '../orchestrator.js';
import type { HandsfreeClock } from '../turn/listening-types.js';
import { FakeListening, type FakeClock } from './handsfree-fakes.js';
import { _setTextFetch } from '../../voice/openai-text.js';
import { setAssistantStore } from '../store-select.js';
import { assistantLimits } from '../limits.js';
import { listeningSecondsOf, setAssistantSpend, settleFinished, sourceIdFor, type AssistantSpend, type ReserveInput, type SettleInput } from '../spend.js';
import { newAssistantSession, periodRequests, sessionOf } from '../types.js';

const CALL = 'call-1'; const ALICE = 'u-alice';
const T0 = Date.parse('2026-11-13T12:00:00.000Z');
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise<void>((r) => setImmediate(r)); };
const ENV = ['MEETING_ASSISTANT_MAX_MINUTES', 'MEETING_ASSISTANT_HARD_MAX_MINUTES', 'MEETING_ASSISTANT_MAX_REQUESTS'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

let now: number; let store: MemoryAssistantStore; let intake: LineIntake; let runtime: AssistantRuntime; let listening: FakeListening | null;
/** The runtime's deps for a call the turn owner runs: no session factory, since no speech-to-speech session is made (M-6). */
const turnOwnerDeps = (d: Partial<RuntimeDeps>): RuntimeDeps => d as RuntimeDeps;
let reserved: ReserveInput[]; let released: string[][]; let settled: SettleInput[]; let reserveResult: 'ok' | 'refuse'; let settleFails: boolean;
const spend: AssistantSpend = {
  async reserve(i) { reserved.push(i); return reserveResult === 'ok' ? { ok: true, holdId: `hold-${i.part}` } : { ok: false, refusal: { status: 403, body: { error: 'over budget', reason: 'budget' } } }; },
  async release(ids) { released.push([...ids]); },
  async settle(i) { if (settleFails) throw new Error('ledger down'); settled.push(i); },
};

beforeEach(async () => {
  for (const k of ENV) delete process.env[k];
  process.env['MEETING_ASSISTANT_MAX_MINUTES'] = '10'; process.env['MEETING_ASSISTANT_HARD_MAX_MINUTES'] = '25';
  now = T0; mockPosts.replies.length = 0; mockPosts.notices.length = 0;
  reserved = []; released = []; settled = []; reserveResult = 'ok'; settleFails = false;
  setAssistantSpend(spend);
  store = new MemoryAssistantStore(); setAssistantStore(store);
  const source = new MockTranscriptSource();
  intake = new LineIntake(store, { clock: () => now, tickMs: 0, source: () => source });
  intake.start(CALL);
  listening = null;
  runtime = new AssistantRuntime(turnOwnerDeps({ store: () => store, intake: () => intake, clock: () => now,
    rolesOf: async () => ['member'], onFinished: (e) => settleFinished(e, now),
    handsfree: (_call: unknown, clock: HandsfreeClock) => { listening = new FakeListening(clock as unknown as FakeClock); return { listening: listening as never }; } }), { tickMs: 0 });
  await store.create({
    callId: CALL, tenant: 'orgiq', lobby: 'orgiq:initiative:p-auth', initiativeId: 'p-auth', state: 'listening', invitedBy: ALICE, invitedAt: now,
    pausedBy: null, leftAt: null, leftBy: null, acked: [ALICE], attendees: [ALICE], presentAtInvite: [ALICE], requests: 0, linesStored: 0, nextSeq: 1,
    pendingRequests: [], session: { ...newAssistantSession(assistantLimits().maxSeconds), holds: [] },
  });
  await runtime.start({ callId: CALL, tenant: 'orgiq', inviterId: ALICE, roster: ['Alice'], recordName: null });
});
afterEach(async () => {
  await runtime.dispose(); intake.dispose(); setAssistantStore(null); setAssistantSpend(null);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const advance = async (seconds: number) => { now += seconds * 1000; await runtime.tick(); await flush(); };
const rec = async () => (await store.get(CALL))!;

describe('the limits', () => {
  it('read the environment on every call, with the documented defaults and a hard maximum never below the first ceiling', () => {
    for (const k of ENV) delete process.env[k];
    expect(assistantLimits()).toEqual({ maxSeconds: 3600, hardMaxSeconds: 10_800, maxRequests: 60 });
    process.env['MEETING_ASSISTANT_MAX_MINUTES'] = '90'; process.env['MEETING_ASSISTANT_HARD_MAX_MINUTES'] = '30';
    expect(assistantLimits().hardMaxSeconds).toBe(5400);
    process.env['MEETING_ASSISTANT_MAX_MINUTES'] = 'nope';
    expect(assistantLimits().maxSeconds).toBe(3600);
  });
});

describe('the ceiling', () => {
  it('starts counting when Milo starts listening and exposes the seconds', async () => {
    expect(sessionOf(await rec()).listeningSince).toBe(T0);
    now += 42_000;
    expect(listeningSecondsOf(await rec(), now)).toBe(42);
  });

  it('warns once five minutes before the ceiling and leaves at the ceiling with a notice, settling the spend once', async () => {
    await advance(200);
    expect(mockPosts.notices).toEqual([]);
    await advance(101);                                  // 301 s of a 600 s ceiling: 299 s left
    expect(mockPosts.notices).toEqual(["Milo leaves in 5 minutes. Anyone who can invite Milo can extend its time; if you can't, ask Alice."]);
    await advance(100); await advance(100);              // still warned once
    expect(mockPosts.notices).toHaveLength(1);
    await advance(100);                                  // 601 s
    expect((await rec()).state).toBe('left');
    expect(mockPosts.notices[1]).toMatch(/Milo left because this call reached its 10-minute limit/);
    expect(mockPosts.notices[1]).not.toMatch(/again/);
    expect(runtime.isRunning(CALL)).toBe(false);
    expect(settled).toHaveLength(1);
    // The turn owner opens no speech-to-speech session, so no provider seconds are booked; the listening seconds are.
    expect(settled[0]).toMatchObject({ part: 0, record: { callId: CALL, invitedBy: ALICE, initiativeId: 'p-auth' } });
    await runtime.tick();
    expect(settled).toHaveLength(1);
  });

  it('does not count time while paused', async () => {
    await advance(100);
    await runtime.pause(CALL);
    expect(sessionOf(await rec()).listeningSeconds).toBe(100);
    await advance(3 * 3600);
    expect((await rec()).state).toBe('listening');       // the store's state is the route's; the ceiling only watches a listening record
    await runtime.resume(CALL);
    await advance(450);                                  // 550 s of 600 s: warning, not leaving
    expect(mockPosts.notices).toEqual(["Milo leaves in 5 minutes. Anyone who can invite Milo can extend its time; if you can't, ask Alice."]);
    expect(runtime.isRunning(CALL)).toBe(true);
  });

  it('at the longest a call can be extended to, the warning says it cannot be extended further', async () => {
    await store.patchSession(CALL, { ceilingSeconds: 25 * 60 });   // the hard maximum in these tests
    await advance(20 * 60 + 1);
    expect(mockPosts.notices).toEqual(['Milo leaves in 5 minutes; this call cannot be extended further.']);
  });

  it('a lone ceiling shorter than the warning warns at once', async () => {
    await store.patchSession(CALL, { ceilingSeconds: 120 });
    await advance(1);
    expect(mockPosts.notices).toHaveLength(1);
  });
});

describe('extension', () => {
  it('two extensions at once keep both hold ids', async () => {
    const slow = jest.spyOn(spend, 'reserve').mockImplementation(async (i) => { await new Promise<void>((r) => setImmediate(r)); reserved.push(i); return { ok: true, holdId: `hold-${i.part}` }; });
    const [a, b] = await Promise.all([runtime.extend(CALL, { sub: ALICE }), runtime.extend(CALL, { sub: ALICE })]);
    slow.mockRestore();
    expect(a).toMatchObject({ ok: true }); expect(b).toMatchObject({ ok: true });
    expect(sessionOf(await rec())).toMatchObject({ holds: ['hold-1', 'hold-2'], extensions: 2 });
  });

  it('adds the default minutes up to the hard maximum, holds the money each time, and re-arms the warning', async () => {
    await advance(400);
    expect(mockPosts.notices).toHaveLength(1);
    const first = await runtime.extend(CALL, { sub: ALICE });
    expect(first).toEqual({ ok: true, ceilingSeconds: 1200, addedSeconds: 600 });
    expect(reserved[0]).toMatchObject({ callId: CALL, inviterId: ALICE, initiativeId: 'p-auth', seconds: 600, part: 1 });
    expect(sourceIdFor(CALL, 1)).toBe('ma:call-1:x1');
    expect(sessionOf(await rec())).toMatchObject({ ceilingSeconds: 1200, warned: false, holds: ['hold-1'], extensions: 1 });
    expect(mockPosts.notices.at(-1)).toBe("Alice extended Milo's time by 10 minutes.");
    const second = await runtime.extend(CALL, { sub: ALICE });
    expect(second).toEqual({ ok: true, ceilingSeconds: 1500, addedSeconds: 300 });  // capped at 25 minutes
    expect(reserved[1]).toMatchObject({ seconds: 300, part: 2 });
    expect(await runtime.extend(CALL, { sub: ALICE })).toEqual({ ok: false, why: 'at-maximum' });
    expect(reserved).toHaveLength(2);
    await advance(300);                                  // 700 s of 1500: not leaving
    expect(runtime.isRunning(CALL)).toBe(true);
  });

  it('a refused hold changes nothing and hands back the refusal; a call that left or never was cannot be extended', async () => {
    reserveResult = 'refuse';
    const out = await runtime.extend(CALL, { sub: ALICE });
    expect(out).toMatchObject({ ok: false, why: 'refused', refusal: { status: 403, body: { reason: 'budget' } } });
    expect(sessionOf(await rec()).ceilingSeconds).toBe(600);
    expect(await runtime.extend('nope', { sub: ALICE })).toEqual({ ok: false, why: 'no-assistant' });
    await store.transition(CALL, { from: ['listening'], to: 'left', by: ALICE, at: now });
    expect(await runtime.extend(CALL, { sub: ALICE })).toEqual({ ok: false, why: 'left' });
  });
});

describe('the request cap', () => {
  // A request is counted when the turn owner admits it (audit C-2): each sentence below is said and let finish before the next.
  let tool = 'search';
  let n = 0;
  const ask = async (_text: string) => { now += 5000; said(`q${++n}`); for (let i = 0; i < 8; i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); } };
  const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 50 && !(await ok()); i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); } };
  const savedKey = process.env['OPENAI_API_KEY'];
  beforeEach(() => {
    process.env['OPENAI_API_KEY'] = 'test-key';
    // Decide picks a work-item search for any request it is handed (`tool`; the counting tests keep Milo silent so no read waits).
    tool = 'search';
    _setTextFetch(async () => ({ status: 200, text: async () => JSON.stringify({ output: [{ type: 'function_call', name: tool, arguments: JSON.stringify(tool === 'search' ? { query: 'login' } : {}) }] }) }));
  });
  afterEach(() => {
    _setTextFetch(null);
    if (savedKey === undefined) delete process.env['OPENAI_API_KEY']; else process.env['OPENAI_API_KEY'] = savedKey;
  });
  const said = (id: string) => listening!.emit('sentence', { userId: ALICE, sentenceId: id, text: 'Milo, find the work items about login.', startMs: 0, endMs: 1200, named: true });

  it('under the cap a request runs: the turn is handed to the asker\'s browser', async () => {
    process.env['MEETING_ASSISTANT_MAX_REQUESTS'] = '2';
    await ask('Milo, find the work items about login.');
    said('s1');
    await until(async () => (await runtime.turnsFor(CALL, ALICE)).length === 1);
    expect(await runtime.turnsFor(CALL, ALICE)).toHaveLength(1);
  });

  it('past the cap Milo says so once and runs nothing more', async () => {
    process.env['MEETING_ASSISTANT_MAX_REQUESTS'] = '2';
    tool = 'stay_silent';
    for (let i = 0; i < 4; i += 1) await ask('Milo, find the work items about login.');
    expect(mockPosts.notices.filter((n) => /reached its limit of 2 requests/.test(n))).toHaveLength(1);
    expect(sessionOf(await rec()).limitNoticed).toBe(true);
    tool = 'search';
    said('s1');
    await new Promise<void>((r) => setTimeout(r, 200)); await flush();
    expect(await runtime.turnsFor(CALL, ALICE)).toEqual([]);
    expect(mockPosts.notices.filter((n) => /reached its limit/.test(n))).toHaveLength(1);
  });

  it('the cap counts each listening period on its own: after an invitation back the limit is said once more', async () => {
    process.env['MEETING_ASSISTANT_MAX_REQUESTS'] = '2';
    tool = 'stay_silent';
    for (let i = 0; i < 3; i += 1) await ask('Milo, what is two plus two?');
    expect(mockPosts.notices.filter((n) => /reached its limit/.test(n))).toEqual(['Milo has reached its limit of 2 requests for this call and will not answer more.']);
    // What an invitation back writes (routes/meeting-assistant.ts rejoin): the call's count so far, the notice cleared, a period closed.
    const before = await rec();
    await store.patchSession(CALL, { requestsBefore: before.requests, limitNoticed: false, periodFrom: now, periods: [{ invitedBy: ALICE, from: before.invitedAt, leftAt: now - 1, leftBy: ALICE }] });
    expect(periodRequests(await rec())).toBe(0);
    for (let i = 0; i < 3; i += 1) await ask('Milo, what is two plus two?');
    expect(mockPosts.notices.filter((n) => /reached its limit/.test(n)).at(-1)).toBe('Milo has reached its limit of 2 requests since it was invited back and will not answer more.');
    // The whole call's total of admitted requests stays on the record for the meeting page (the refused ones were never decided).
    expect((await rec()).requests).toBe(4);
  });

  it('a few requests before the cap the call is told once how many are left', async () => {
    process.env['MEETING_ASSISTANT_MAX_REQUESTS'] = '7';
    tool = 'stay_silent';
    await ask('Milo, what is two plus two?');
    expect(mockPosts.notices).toEqual([]);
    await ask('Milo, what is two plus two?');
    expect(mockPosts.notices).toEqual(['Milo can answer 5 more requests in this call, then it stops answering.']);
    await ask('Milo, what is two plus two?');
    expect(mockPosts.notices).toHaveLength(1);
  });
});

describe('settlement', () => {
  it('settles once when Milo leaves: the listening holds released, the extension\'s by id', async () => {
    await advance(30);
    await runtime.extend(CALL, { sub: ALICE });
    await advance(30);
    await runtime.stop(CALL); await runtime.stop(CALL);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({ part: 0 });
    expect(released).toEqual([['hold-1']]);
    expect(sessionOf(await rec()).settled).toBe(true);
    await settleFinished({ callId: CALL }, now);
    expect(settled).toHaveLength(1);
  });

  it('a failed ledger write is not marked settled, so the next stop may try again', async () => {
    settleFails = true;
    await runtime.stop(CALL);
    expect(sessionOf(await rec()).settled).toBe(false);
    settleFails = false;
    await settleFinished({ callId: CALL }, now);
    expect(settled).toHaveLength(1);
  });
});

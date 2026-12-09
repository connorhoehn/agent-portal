// Milo's money on an interview call (review 2, M1), through the REAL interviews policy, the real runtime and the real interviews
// money door on the mock world, at the opening's real cap per interview. The seeded round iv-n5z9f2cq (op-em): lead u-wen, panel
// u-hugo; the candidate joins after the invite.
jest.mock('../../../config.js', () => ({
  config: {
    region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true },
    meetingAssistant: { enabled: true, transcriptRetentionDays: 30 },
  },
}));
const mockNotices: Array<{ text: string; leaving: boolean }> = [];
jest.mock('../../meeting-assistant/chat.js', () => ({
  ...(jest.requireActual('../../meeting-assistant/chat.js') as object),
  nameOf: async (id: string) => id, postReply: async () => ({ id: 'm' }), postPrivately: async () => true,
  postNoticeQuietly: async (_c: string, text: string, o?: { leaving?: boolean }) => { mockNotices.push({ text, leaving: o?.leaving === true }); },
  postApprovedAnswer: async () => ({ id: 'm' }), postAction: async () => ({ message: { id: 'm' }, created: true }), moveAction: async () => null,
}));

import { fixtureRegistry } from '../../../mock/core/index.js';
import { interviewsFixture } from '../../../mock/interviews.js';
import { spendHolds } from '../../../mock/spend-holds.js';
import { spendEntries } from '../../../mock/spend-ledger.js';
import { mockHolds } from '../../../providers/spend-holds.js';
import { LineIntake } from '../../meeting-assistant/intake.js';
import { AssistantRuntime, type RuntimeDeps } from '../../meeting-assistant/orchestrator.js';
import { payerFields } from '../../meeting-assistant/policy.js';
import type { HandsfreeClock } from '../../meeting-assistant/turn/listening-types.js';
import { FakeListening, type FakeClock } from '../../meeting-assistant/__tests__/handsfree-fakes.js';
import { realSpend, settleFinished, sourceIdFor } from '../../meeting-assistant/spend.js';
import { ledgerSink } from '../../meeting-assistant/usage-meter.js';
import { MemoryAssistantStore } from '../../meeting-assistant/store.js';
import { setAssistantStore } from '../../meeting-assistant/store-select.js';
import { MockTranscriptSource } from '../../meeting-assistant/transcript-source.js';
import { BUDGET_RETRY_MS } from '../../meeting-assistant/call-run.js';
import { newAssistantSession, sessionOf, type AssistantRecord } from '../../meeting-assistant/types.js';
import { _setTextFetch } from '../../voice/openai-text.js';
import { registerInterviewsMiloPolicy, setInterviewConsentSource, unregisterInterviewsMiloPolicy } from '../milo-policy.js';
import { interviewOfSpend, interviewSpendState } from '../spend.js';

const IV = 'iv-n5z9f2cq';
const REF = { openingId: 'op-em', interviewId: IV };
const LOBBY = `interviews:interview:${IV}`;
const CALL_ID = 'call-nadia';
const LEAD = 'u-wen'; const PANEL = 'u-hugo'; const CANDIDATE = 'u-candidate';
const T0 = Date.parse('2026-11-17T10:00:00.000Z');
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise<void>((r) => setImmediate(r)); };
const settle = async () => { for (let i = 0; i < 15; i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); } };

let seated: string[] = [];
let now: number; let store: MemoryAssistantStore; let intake: LineIntake; let runtime: AssistantRuntime; let listening: FakeListening | null; let decides: number;
const savedKey = process.env['OPENAI_API_KEY'];

beforeEach(async () => {
  fixtureRegistry.resetAll('default');
  spendHolds.reset(); spendEntries.reset();
  // Count from nothing: take out the seed's settled spend for the finished rounds (mock/interviews-money.ts).
  { const rows = spendEntries.rows(); for (let k = rows.length - 1; k >= 0; k -= 1) if (rows[k]!.source === 'interviews') rows.splice(k, 1); }
  mockNotices.length = 0; decides = 0; listening = null; seated = [LEAD, PANEL];
  registerInterviewsMiloPolicy({ INTERVIEWS_ENABLED: 'true' });
  interviewsFixture.rows().find((i) => i.id === IV)!.state = 'live'; // the round is under way: Milo answers its lead
  setInterviewConsentSource(null);
  process.env['OPENAI_API_KEY'] = 'test-key';
  _setTextFetch(async () => { decides += 1; return { status: 200, text: async () => JSON.stringify({ output: [{ type: 'function_call', name: 'stay_silent', arguments: '{}' }] }) }; });
  now = T0;
  store = new MemoryAssistantStore(); setAssistantStore(store);
  intake = new LineIntake(store, { clock: () => now, tickMs: 0, source: () => new MockTranscriptSource() });
  intake.start(CALL_ID);
  await store.create({
    callId: CALL_ID, tenant: 'interviews', lobby: LOBBY, initiativeId: null, state: 'listening', invitedBy: LEAD, invitedAt: now, pausedBy: null, leftAt: null, leftBy: null,
    acked: [LEAD, PANEL], attendees: [LEAD, PANEL], presentAtInvite: [LEAD, PANEL], requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [], session: newAssistantSession(3600),
  } as AssistantRecord);
  const handsfree = (_call: unknown, clock: HandsfreeClock) => { listening = new FakeListening(clock as unknown as FakeClock); return { listening: listening as never }; };
  runtime = new AssistantRuntime({ store: () => store, intake: () => intake, clock: () => now, handsfree, rolesOf: async () => ['interviewer'], onFinished: async (e: { callId: string; period?: number }) => { await settleFinished(e); }, seats: async () => seated.map((userId) => ({ userId, active: true })) } as unknown as RuntimeDeps, { tickMs: 0 });
});
afterEach(async () => {
  await runtime.dispose(); intake.dispose(); setAssistantStore(null);
  _setTextFetch(null);
  if (savedKey === undefined) delete process.env['OPENAI_API_KEY']; else process.env['OPENAI_API_KEY'] = savedKey;
});
afterAll(() => { unregisterInterviewsMiloPolicy(); setInterviewConsentSource(null); });

/** The invite's hold, as the invite route takes it: the call's payer (the opening, under `interviews`), the two seated, to the ceiling. */
async function invite(): Promise<void> {
  const record = (await store.get(CALL_ID))!;
  const held = await realSpend.reserve({ callId: CALL_ID, tenant: 'interviews', ...payerFields(record), seconds: 3600, part: 0, people: 2, requests: 20 });
  expect(held.ok).toBe(true);
  await store.patchSession(CALL_ID, { holds: held.ok && held.holdId ? [held.holdId] : [] });
  await runtime.start({ callId: CALL_ID, tenant: 'interviews', inviterId: LEAD, roster: ['Wen', 'Hugo'], recordName: null, lobby: LOBBY });
}
/** The candidate takes a seat after the invite: the watch's attendance snapshot makes them an attendee on its next tick. */
const candidateJoins = async () => { seated = [...seated, CANDIDATE]; };
const callHolds = () => mockHolds().filter((h) => h.sourceId?.startsWith(sourceIdFor(CALL_ID)));

describe('an interview call: the late joiner\'s hold and the cap (review 2, M1)', () => {
  it('the envelope\'s late-joiner id is this interview\'s, on the door that judges it', async () => {
    for (const sid of [sourceIdFor(CALL_ID), `${sourceIdFor(CALL_ID)}:x1`, `${sourceIdFor(CALL_ID)}:join1`]) expect(await interviewOfSpend(sid)).toEqual(REF);
  });

  it('the candidate joins after the invite: their hold is taken on the next tick, Milo stays and answers', async () => {
    await invite();
    await candidateJoins();
    now += BUDGET_RETRY_MS; await runtime.tick();
    const join = callHolds().find((h) => h.sourceId === `${sourceIdFor(CALL_ID)}:join1`);
    expect(join).toMatchObject({ source: 'interviews', status: 'held' });
    const r = (await store.get(CALL_ID))!;
    expect([r.state, sessionOf(r).budgetPaused === true, sessionOf(r).heldPeople]).toEqual(['listening', false, 3]);
    now += 5_000;
    listening!.emit('sentence', { userId: LEAD, sentenceId: 's1', text: 'Milo, what is the next question?', startMs: 0, endMs: 1200, named: true });
    await settle();
    expect(decides).toBe(1);
    expect(mockNotices.map((n) => n.text).filter((t) => /paused|left/.test(t))).toEqual([]);
  });

  it('at the interview\'s cap Milo leaves as at its time limit, everyone is told why, and nothing is left held', async () => {
    await invite();
    const state = await interviewSpendState(REF);
    // Spend booked on the call up to a cent under the opening's real cap per interview (drawn from the envelope first).
    const toCap = Math.round((state.interviewCapUsd - 0.01) * 10_000) / 10_000;
    await ledgerSink.book({ callId: CALL_ID, kind: 'transcribe', key: 'upto', model: 'transcribe', costUsd: toCap });
    await candidateJoins();
    now += BUDGET_RETRY_MS; await runtime.tick(); await settle();
    const r = (await store.get(CALL_ID))!;
    expect([r.state, sessionOf(r).budgetPaused === true]).toEqual(['left', false]);
    expect(mockNotices).toContainEqual({ text: 'Milo left because this call reached its spending limit.', leaving: true });
    expect(mockNotices.filter((n) => /paused/.test(n.text))).toEqual([]);
    expect(callHolds().filter((h) => h.status === 'held')).toEqual([]);
    expect((await interviewSpendState(REF)).interview.heldUsd).toBe(0);
  });

  it('a refusal that is not the cap (the money door broken) pauses Milo, and he does not leave', async () => {
    await invite();
    await candidateJoins();
    // The interviews door cannot read the interview's spend for one tick: the chokepoint answers 503 (not the cap).
    const door = await import('../spend.js');
    const broken = jest.spyOn(door, 'interviewSpendState').mockRejectedValue(new Error('the interviews store is unreachable'));
    try { now += BUDGET_RETRY_MS; await runtime.tick(); await settle(); } finally { broken.mockRestore(); }
    const r = (await store.get(CALL_ID))!;
    expect([r.state, sessionOf(r).budgetPaused]).toEqual(['listening', true]);
    expect(mockNotices.map((n) => n.text)).toEqual(['Milo is paused: this call\'s spending could not be checked. Nothing is being heard or stored; Milo tries again every minute.']);
    // The door works again: the retry takes the same late-joiner hold and Milo listens again.
    now += BUDGET_RETRY_MS; await runtime.tick(); await settle();
    expect(sessionOf((await store.get(CALL_ID))!).budgetPaused).toBe(false);
    expect(callHolds().find((h) => h.sourceId === `${sourceIdFor(CALL_ID)}:join1`)?.status).toBe('held');
  });
});

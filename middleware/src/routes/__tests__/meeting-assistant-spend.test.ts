// What Milo costs, through the real holds, ledger and user budgets on their offline (MOCK_AURORA) stores (package 4a, decision 10).
// "The hold is held" and "one ledger row" are read back from the tables. The harness is meeting-assistant-turns.test.ts.
const mockConfig = { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true }, aurora: {},
  meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } };
jest.mock('../../config.js', () => ({ config: mockConfig }));
// The directory answers for the three people of the call; everything else in the module stays real (the budget reads use it).
jest.mock('../../providers/identity.js', () => ({ ...jest.requireActual('../../providers/identity.js'), getUser: jest.fn() }));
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
import { errorHandler } from '../../lib/async-handler.js';
import { CallChatRuntime, callChatChannel, setCallChatRuntime } from '../../lib/call-chat.js';
import { MemoryCallChatStateStore } from '../../lib/call-chat-state.js';
import { observeCallPageLifecycle } from '../../lib/call-pages.js';
import { assistantStore, assistantIntake, setAssistantStore, setAssistantIntake, LineIntake, MemoryAssistantStore, setTranscriptSource, MockTranscriptSource } from '../../lib/meeting-assistant/index.js';
import { AssistantRuntime, setAssistantRuntime, defaultRolesOf } from '../../lib/meeting-assistant/orchestrator.js';
import type { RuntimeDeps } from '../../lib/meeting-assistant/orchestrator.js';
import type { HandsfreeClock } from '../../lib/meeting-assistant/turn/listening-types.js';
import { FakeListening, type FakeClock } from '../../lib/meeting-assistant/__tests__/handsfree-fakes.js';
import { settleFinished, setAssistantSpend, realSpend } from '../../lib/meeting-assistant/spend.js';
import { transcriptionMeter, meterSettled, ledgerSink } from '../../lib/meeting-assistant/usage-meter.js';
import { userBudgets } from '../../mock/user-budgets.js';
import { spendHolds } from '../../mock/spend-holds.js';
import { spendEntries } from '../../mock/spend-ledger.js';
import { getUser } from '../../providers/identity.js';
import type { Session } from '../../lib/session.js';

const CALL = 'call-1'; const LOBBY = 'orgiq:dm:alice:bob:carol';
const mk = (sub: string): Session => ({ sub, name: sub, tenant: 'orgiq', role: 'member', epoch: 0, grants: { orgiq: ['member'], social: ['participant'] }, iat: 100 });
let sessions: Map<string, Session>; let contexts: Map<string, Record<string, unknown>>;
let calls: InMemoryCallStateStore; let rt: CallChatRuntime; let clock: number; let runtime: AssistantRuntime;
let observed: ReturnType<typeof observeCallPageLifecycle>;
const ENV = ['MEETING_ASSISTANT_MAX_MINUTES', 'MEETING_ASSISTANT_HARD_MAX_MINUTES', 'VOICE_USD_PER_MINUTE'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const app = express(); app.use(express.json());
app.use((req, _res, next) => { req.session = sessions.get(String(req.headers['x-user'])); next(); });
app.use('/api/calls/:callId/assistant', meetingAssistantRouter); app.use(errorHandler);
const ctx = (s: Session) => ({ userId: s.sub, org: s.tenant, role: s.role, displayName: s.sub, epoch: s.epoch ?? 0, sessionIat: s.iat });
const url = (path: string) => `/api/calls/${CALL}/assistant/${path}`;
const post = (path: string, user = 'alice', body: object = {}) => request(app).post(url(path)).set('x-user', user).send(body);
const get = (path: string, user = 'alice') => request(app).get(url(path)).set('x-user', user);
const holds = () => spendHolds.rows().filter((h) => h.source === 'meeting_assistant');
const entries = () => spendEntries.rows().filter((r) => r.source === 'meeting_assistant');
const budget = (userId: string, allocatedUsd = 1000, hardCapUsd: number | null = null) => userBudgets.rows().push({ userId, allocatedUsd, hardCapUsd, note: null, setBy: 'u-release' });
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise<void>((r) => setImmediate(r)); };
// The invite's hold is the call's envelope: the ceiling's transcription for every person seated at the invite, plus one turn hold for
// each request the cap allows. Three people seated, 60 minutes at $0.017 a minute each, 60 requests at $0.01: $3.06 + $0.60.
const INVITE_HOLD = 3.66;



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
  for (const f of [spendHolds, spendEntries, userBudgets]) f.reset();
  for (const k of ENV) delete process.env[k];
  mockInviters.clear(); mockInviters.add('alice'); mockInviters.add('bob');
  sessions = new Map(['alice', 'bob', 'carol'].map((u) => [u, mk(u)]));
  contexts = new Map([['a', ctx(mk('alice'))], ['b', ctx(mk('bob'))], ['c', ctx(mk('carol'))]]);
  jest.mocked(getUser).mockImplementation(async (id: string) => ({ id, displayName: id, email: null, personId: null, epoch: 0, grants: mk(id).grants }) as never);
  calls = new InMemoryCallStateStore();
  const router = { sendToClient: jest.fn(), sendToChannel: jest.fn(), isClientLive: (id: string) => contexts.has(id), getClientData: (id: string) => ({ userContext: contexts.get(id) }), unsubscribeFromChannel: jest.fn() } as unknown as RealtimeRouter;
  rt = new CallChatRuntime({ calls, state: new MemoryCallChatStateStore(), messages: new InMemoryChatStore(), router, maintenanceIntervalMs: 0, now: () => clock, lobbyAllowed: (_a, lobby) => lobby.startsWith('orgiq:') });
  setCallChatRuntime(rt);
  observed = observeCallPageLifecycle(calls, () => null, () => rt);
  for (const [cid, u] of [['a', 'alice'], ['b', 'bob'], ['c', 'carol']] as const) await observed.registerParticipant(CALL, cid, u, LOBBY, ['alice', 'bob', 'carol']);
  setAssistantStore(new MemoryAssistantStore());
  const source = new MockTranscriptSource(); setTranscriptSource(source);
  setAssistantIntake(new LineIntake(assistantStore(), { clock: () => clock, tickMs: 0, source: () => source }));
  runtime = new AssistantRuntime({ store: assistantStore, intake: assistantIntake, clock: () => clock, ...turnOwnerSides(), rolesOf: defaultRolesOf,
    onFinished: (e) => settleFinished(e, clock) }, { tickMs: 0 });
  setAssistantRuntime(runtime);
});
afterEach(() => {
  setAssistantRuntime(null); setAssistantIntake(null); setAssistantStore(null); setTranscriptSource(null); rt.dispose(); setCallChatRuntime(null);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe('the invite reserves, the dismissal settles', () => {
  it('holds the envelope against the inviter; real costs are booked as meter rows that draw it down, and leaving books no listening row and releases what is left', async () => {
    budget('alice');
    expect((await post('invite')).status).toBe(201);
    expect(holds()).toEqual([expect.objectContaining({ source: 'meeting_assistant', sourceId: 'ma:call-1', actorId: 'alice', amountUsd: INVITE_HOLD, status: 'held' })]);
    expect(entries()).toEqual([]);
    clock += 90_000;
    expect((await get('state')).body).toMatchObject({ state: 'listening', listeningSeconds: 90, ceilingSeconds: 3600, refusedCalls: 0 });
    // 90 s of one person's speech transcribed: one row at the meter's rate, against the payer, drawn down from the envelope.
    transcriptionMeter(CALL).streamed(90_000); await meterSettled();
    expect(entries()).toEqual([expect.objectContaining({ source: 'meeting_assistant', sourceId: expect.stringMatching(/^ma:call-1:transcribe:/), actorId: 'alice', costUsd: 0.0255, costBasis: 'estimated', provider: 'openai', trigger: 'meeting-assistant-transcription' })]);
    expect(holds()[0]!.amountUsd).toBe(3.6345);
    expect((await post('dismiss', 'bob')).status).toBe(200);
    await flush();
    expect(entries()).toHaveLength(1);                   // no listening row: the transcription row is the call's whole bill
    expect(holds().map((h) => h.status)).toEqual(['released']);
    await post('dismiss', 'alice');
    expect(entries()).toHaveLength(1);
    expect(holds().map((h) => h.status)).toEqual(['released']);
  });

  it('a pause is not billed: time open or paused books nothing, and the ceiling counts only the seconds the session was open', async () => {
    budget('alice');
    await post('invite');
    clock += 60_000; await post('pause', 'bob');
    clock += 3 * 3600_000; await post('resume', 'bob');
    clock += 30_000;
    expect((await get('state')).body).toMatchObject({ state: 'listening', listeningSeconds: 90 }); // 60 s + 30 s; the three paused hours are not counted
    await post('dismiss', 'alice');
    await flush();
    expect(entries()).toEqual([]);                       // nothing is booked for time itself, open or paused
    expect(holds().filter((h) => h.status === 'held')).toEqual([]);
  });

  it('a budget that cannot hold the minutes refuses the invite with voice\'s refusal shape: no record, no join notice, no hold left', async () => {
    budget('alice', 1000, 0.5);                         // a hard cap of fifty cents against a $3.66 envelope
    const res = await post('invite');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ reason: 'budget', gate: 'user-cap', capUsd: 0.5 }); // the machine-readable fields are unchanged
    expect(res.body.error).toBe("Milo can't join because the budget for this has reached its limit. Trying again won't help; ask an admin to raise it.");
    expect((await get('state')).body.state).toBe('none');
    expect(holds().filter((h) => h.status === 'held')).toEqual([]);
    expect(assistantIntake().isListening(CALL)).toBe(false);
    expect(runtime.isRunning(CALL)).toBe(false);
  });

  it('a soft brake asks to confirm; confirming goes through', async () => {
    budget('alice', 1, 100);                         // $1 allocated against a $3.66 envelope, a high hard cap: the user budget asks first
    const refused = await post('invite');
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ reason: 'budget', confirmFlag: 'confirmOverUserBudget' });
    expect(refused.body.error).toBe("This would put Milo's time over your budget.");
    expect((await get('state')).body.state).toBe('none');
    const ok = await post('invite', 'alice', { confirmOverUserBudget: true });
    expect(ok.status).toBe(201);
    expect(holds().filter((h) => h.status === 'held')).toHaveLength(1);
  });

  it('releases the envelope at the ceiling too, when the clock passes it, and books no listening row', async () => {
    process.env['MEETING_ASSISTANT_MAX_MINUTES'] = '5';
    budget('alice');
    await post('invite');
    expect(holds()[0]!.amountUsd).toBe(0.86);           // 5 min × $0.017 × 3 people + 60 × $0.01 = $0.855, rounded up to the cent
    clock += 301_000; await runtime.tick(); await flush();
    expect((await get('state')).body.state).toBe('left');
    expect(entries()).toEqual([]);
    expect(holds().map((h) => [h.sourceId, h.status])).toEqual([['ma:call-1', 'released']]);
  });
});

describe('extension', () => {
  it('adds the default minutes, holds them, shows them in the state, stops at the hard maximum, and releases the extension holds at the end', async () => {
    process.env['MEETING_ASSISTANT_MAX_MINUTES'] = '60'; process.env['MEETING_ASSISTANT_HARD_MAX_MINUTES'] = '120';
    budget('alice');
    await post('invite');
    const extended = await post('extend', 'bob');
    expect(extended.status).toBe(200);
    expect(extended.body).toMatchObject({ ceilingSeconds: 7200 });
    // The extension holds the added hour's transcription for the three seated ($3.06); the request turns are the invite's, since the
    // cap is per call, not per hour.
    expect(holds().map((h) => [h.sourceId, h.status, h.amountUsd])).toEqual([['ma:call-1', 'held', INVITE_HOLD], ['ma:call-1:x1', 'held', 3.06]]);
    expect(holds().every((h) => h.actorId === 'alice')).toBe(true);          // the inviter pays, whoever extended
    const again = await post('extend', 'alice');
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/longest/);
    expect((await post('extend', 'carol')).status).toBe(403);               // a seat is not enough: InviteMeetingAssistant
    clock += 10_000; await post('dismiss', 'alice'); await flush();
    expect(holds().map((h) => [h.sourceId, h.status])).toEqual([['ma:call-1', 'released'], ['ma:call-1:x1', 'released']]);
    expect(entries()).toEqual([]);                       // leaving books nothing for the hold
  });

  it('an extension the budget refuses is refused in the same shape and the ceiling stays', async () => {
    budget('alice', 1000, 4);                           // room for one $3.66 hold, not two
    await post('invite');
    const res = await post('extend', 'alice');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ reason: 'budget' });
    expect((await get('state')).body.ceilingSeconds).toBe(3600);
  });

  it('confirming past the inviter\'s budget is honoured only from the inviter (M6)', async () => {
    budget('alice', 1, 100);
    expect((await post('invite', 'alice', { confirmOverUserBudget: true })).status).toBe(201);
    const byBob = await post('extend', 'bob', { confirmOverUserBudget: true });
    expect(byBob.status).toBe(409);                      // the ordinary refusal, as if no confirmation had been sent
    expect(byBob.body).toMatchObject({ reason: 'budget' });
    expect((await get('state')).body.ceilingSeconds).toBe(3600);
    expect(holds().filter((h) => h.status === 'held')).toHaveLength(1);
    const byAlice = await post('extend', 'alice', { confirmOverUserBudget: true });
    expect(byAlice.status).toBe(200);
    expect((await get('state')).body.ceilingSeconds).toBe(7200);
  });

  it('a call whose assistant left cannot be extended, and one without an assistant is a 404', async () => {
    expect((await post('extend', 'alice')).status).toBe(404);
    budget('alice');
    await post('invite'); await post('dismiss', 'alice');
    expect((await post('extend', 'alice')).status).toBe(409);
  });
});

describe('resuming after a budget pause (POST budget-resume)', () => {
  // A payer out of budget mid-call: the next request's turn hold is refused before Decide, and Milo pauses for budget.
  async function pausedForBudget(allocatedUsd: number, hardCapUsd: number): Promise<void> {
    budget('alice');
    expect((await post('invite')).status).toBe(201);
    const row = userBudgets.rows().find((r) => r.userId === 'alice')!;
    row.allocatedUsd = allocatedUsd; row.hardCapUsd = hardCapUsd;
    // The call has spent its whole envelope (one transcription row of its full amount), so the next turn needs a hold of its own.
    await ledgerSink.book({ callId: CALL, kind: 'transcribe', key: 'whole-envelope', model: 'transcribe', costUsd: INVITE_HOLD });
    expect(holds().find((h) => h.sourceId === 'ma:call-1')!.amountUsd).toBe(0);
    clock += 5_000;
    listening!.emit('sentence', { userId: 'bob', sentenceId: 's1', text: 'Milo, what is on the agenda?', startMs: 0, endMs: 1200, named: true });
    for (let i = 0; i < 40 && !(await get('state')).body.budgetPaused; i += 1) { await new Promise<void>((r) => setTimeout(r, 20)); await flush(); }
    expect((await get('state')).body).toMatchObject({ state: 'listening', budgetPaused: true, youPay: true });
  }

  it('only the payer may resume; their resume asks for the same over-budget confirmation as invite and extend, and confirming lifts the pause', async () => {
    await pausedForBudget(0, 100);                       // nothing left of the allocation, room under the hard cap: the confirm band
    const byBob = await post('budget-resume', 'bob', { confirmOverUserBudget: true });
    expect(byBob.status).toBe(403);
    expect(byBob.body.error).toBe('Only alice can resume Milo: it is their budget.');
    expect((await get('state', 'bob')).body).toMatchObject({ budgetPaused: true, youPay: false });
    const asked = await post('budget-resume', 'alice');
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ reason: 'budget', confirmFlag: 'confirmOverUserBudget' });
    expect(asked.body.error).toBe("This would put Milo's time over your budget.");
    expect((await get('state')).body.budgetPaused).toBe(true);
    const ok = await post('budget-resume', 'alice', { confirmOverUserBudget: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ state: 'listening', budgetPaused: false });
    expect(holds().filter((h) => h.sourceId?.includes(':turn:') && h.status === 'held')).toEqual([]); // the trial hold was given back
  });

  it('a payer with no budget at all stays paused, even with their confirmation', async () => {
    await pausedForBudget(0, 0);                         // the hard cap is reached: nothing can go past it
    const res = await post('budget-resume', 'alice', { confirmOverUserBudget: true });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ reason: 'budget' });
    expect((await get('state')).body.budgetPaused).toBe(true);
  });

  it('a late joiner the budget cannot hold pauses Milo once; the watch retries that hold, not a turn; only the payer resumes it, confirming that amount (review 2, M2)', async () => {
    budget('alice', 4, 100);                             // $3.66 invite fits; another person's hour ($1.02) needs the payer's go-ahead
    expect((await post('invite')).status).toBe(201);
    contexts.set('d', ctx(mk('dave'))); sessions.set('dave', mk('dave'));
    await observed.registerParticipant(CALL, 'd', 'dave', LOBBY, ['alice', 'bob', 'carol', 'dave']);
    const notices = async () => (await rt.messages.listMessages(callChatChannel(CALL), 200)).map((m) => String(m.message)).filter((t) => /Milo is (paused|listening again)/.test(t));
    const joinHolds = () => holds().filter((h) => h.sourceId?.startsWith(`ma:${CALL}:join`));
    clock += 60_000; await runtime.tick(); await flush();
    expect((await get('state')).body).toMatchObject({ state: 'listening', budgetPaused: true });
    for (let i = 0; i < 6; i += 1) { clock += 60_000; await runtime.tick(); await flush(); }
    expect((await get('state')).body.budgetPaused).toBe(true);
    expect(await notices()).toEqual(["Milo is paused: alice's budget can't cover another answer. Nothing is being heard or stored until alice resumes Milo or the budget returns."]);
    expect(joinHolds()).toEqual([]);
    expect(holds().filter((h) => h.sourceId?.includes(':turn:'))).toEqual([]); // the retry never tried a turn the envelope covers
    // Bob cannot resume it; Alice is asked about the late joiner's own hold (one person, the rest of the ceiling).
    expect((await post('budget-resume', 'bob', { confirmOverUserBudget: true })).status).toBe(403);
    const asked = await post('budget-resume', 'alice');
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ reason: 'budget', confirmFlag: 'confirmOverUserBudget', listeningSeconds: 3600 - 7 * 60 });
    expect(asked.body.estimateUsd).toBeCloseTo(Math.ceil((53 * 0.017) * 100) / 100, 2);
    const ok = await post('budget-resume', 'alice', { confirmOverUserBudget: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ state: 'listening', budgetPaused: false });
    expect(joinHolds()).toMatchObject([{ status: 'held', basis: 'confirmed_over' }]);
    clock += 60_000; await runtime.tick(); await flush();
    expect((await get('state')).body.budgetPaused).toBe(false);
    expect(await notices()).toHaveLength(2);
  });

  it('a call that is not paused for budget is answered with its state, and nothing is held', async () => {
    budget('alice');
    await post('invite');
    const before = holds().length;
    const res = await post('budget-resume', 'bob');
    expect(res.status).toBe(200);
    expect(res.body.budgetPaused).toBe(false);
    expect(holds()).toHaveLength(before);
  });
});

describe('two invites at once', () => {
  it('leave one record, one hold, one join notice; the second request gets the record that exists', async () => {
    budget('alice'); budget('bob');
    // A barrier in the reservation: both requests have read "no record" before either writes one, which is the race.
    let arrived = 0; let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
    setAssistantSpend({ ...realSpend, reserve: async (i) => { arrived += 1; if (arrived >= 2) open(); await gate; return realSpend.reserve(i); } });
    const [a, b] = await Promise.all([post('invite', 'alice'), post('invite', 'bob')]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.state).toBe('listening'); expect(b.body.state).toBe('listening');
    expect(holds().filter((h) => h.status === 'held')).toHaveLength(1);
    const joined = (await rt.messages.listMessages(callChatChannel(CALL), 50)).filter((m) => String(m.message).includes('joined at'));
    expect(joined).toHaveLength(1);
    setAssistantSpend(null);
  });
});

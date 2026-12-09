// Work and Social turns hold their money first (ledger M-6, 2C; audit C-3, C-16): each turn holds TURN_HOLD_USD against the call's
// payer before Decide, keyed by the call and the sentence, released when it ends. These run the real hold (lib/spend-holds.ts
// reserveSpend) against the mock spend store and its user budgets, so a refusal here is the budget rules' own.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => null), displayNameForSubject: jest.fn(async () => null) }));

import { mockHolds } from '../../../providers/spend-holds.js';
import { spendHolds } from '../../../mock/spend-holds.js';
import { userBudgets } from '../../../mock/user-budgets.js';
import { SOCIAL_MILO_POLICY } from '../../social/milo-policy.js';
import { TURN_HOLD_USD } from '../spend.js';
import { MemoryAssistantStore } from '../store.js';
import { assistantStore, setAssistantStore } from '../store-select.js';
import { speakLine } from '../turn/speak.js';
import type { SpokenLine, TurnPolicy } from '../turn/types.js';
import { newAssistantSession } from '../types.js';
import { WORK_TURN_POLICY } from '../work-turn.js';

const line: SpokenLine = { text: 'Two items are open.', askedBy: 'u-bob', tool: 'answer', sentenceId: 'call-1/s:4' };

async function record(callId: string, lobby: string, initiativeId: string | null): Promise<void> {
  await assistantStore().create({
    callId, tenant: lobby.split(':')[0]!, lobby, initiativeId, state: 'listening', invitedBy: 'u-alice', invitedAt: 1_000,
    pausedBy: null, leftAt: null, leftBy: null, acked: ['u-alice'], attendees: ['u-alice', 'u-bob'], presentAtInvite: ['u-alice', 'u-bob'],
    requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [], session: newAssistantSession(600),
  } as never);
}

function setUserBudget(userId: string, allocatedUsd: number, hardCapUsd: number | null = null): void {
  userBudgets.rows().push({ userId, allocatedUsd, hardCapUsd, note: null, setBy: 'u-release' });
}
const turnHolds = () => mockHolds().filter((h) => h.sourceId?.startsWith('ma:call-1:turn:'));

beforeEach(() => { setAssistantStore(new MemoryAssistantStore()); spendHolds.reset(); userBudgets.reset(); });
afterEach(() => setAssistantStore(null));

describe.each([
  ['Work', WORK_TURN_POLICY as TurnPolicy, 'orgiq:initiative:p-auth', 'p-auth'],
  ['Social', SOCIAL_MILO_POLICY as TurnPolicy, 'social:room:r-1', null],
])('%s holds each turn against the call payer', (_name, policy, lobby, initiativeId) => {
  const call = { callId: 'call-1', lobby, tenant: lobby.split(':')[0]! };

  it('holds TURN_HOLD_USD against the inviter, on the call\'s initiative, keyed by the call and sentence; releasing frees it', async () => {
    await record('call-1', lobby, initiativeId);
    setUserBudget('u-alice', 50); // a payer with a budget: the hold is a row against it (with neither an initiative nor a budget nothing is held)
    const hold = await policy.holdTurn!(call, { sentenceId: line.sentenceId, askedBy: 'u-bob' });
    expect(hold).toHaveProperty('release');
    expect(turnHolds()).toHaveLength(1);
    const [held] = turnHolds();
    expect(held).toMatchObject({ actorId: 'u-alice', initiativeId, source: 'meeting_assistant', amountUsd: TURN_HOLD_USD, status: 'held' });
    expect(held!.sourceId).toMatch(/^ma:call-1:turn:call-1_s_4-[a-z0-9]+$/);
    await (hold as { release: () => Promise<void> }).release();
    expect(turnHolds()[0]!.status).toBe('released');
  });

  it('a payer with no budget left is refused; their own go-ahead (the confirm band) holds past it, up to the hard cap', async () => {
    await record('call-1', lobby, initiativeId);
    setUserBudget('u-alice', 0.001, 5);
    // Refused as the payer's budget (the confirm band), with the chokepoint's answer the payer's resume shows them.
    expect(await policy.holdTurn!(call, { sentenceId: line.sentenceId, askedBy: 'u-bob' })).toMatchObject({ refused: 'budget', refusal: { status: 409 } });
    expect(turnHolds()).toEqual([]);
    const confirmed = await policy.holdTurn!(call, { sentenceId: line.sentenceId, askedBy: 'u-bob' }, { confirmed: true });
    expect(confirmed).toHaveProperty('release');
    expect(turnHolds()[0]).toMatchObject({ basis: 'confirmed_over', status: 'held' });
  });

  it('a refused line hold leaves the line in the chat, and nothing is synthesized or sent', async () => {
    await record('call-1', lobby, initiativeId);
    setUserBudget('u-alice', 0, 0);
    expect(await policy.holdSpeech!(call, line)).toBeNull();
    const posted: string[] = []; const push = jest.fn(); const speak = jest.fn();
    const { done } = speakLine({ call, policy, line }, {
      push, clear: () => {}, post: async (l: SpokenLine) => { posted.push(l.text); }, voice: { id: 'tone', sampleRate: 24_000, speak } as never,
    });
    expect(await done).toMatchObject({ outcome: 'unspoken', why: 'no-hold' });
    expect(posted).toEqual([line.text]);
    expect(speak).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('no record for the call names no payer: nothing is held and nothing is said', async () => {
    expect(await policy.holdSpeech!(call, line)).toBeNull();
    // Refused, as an error (no payer to ask), never as a budget or a cap.
    expect(await policy.holdTurn!(call, { sentenceId: line.sentenceId, askedBy: 'u-bob' })).toEqual({ refused: 'error', refusal: null });
    expect(turnHolds()).toEqual([]);
  });
});

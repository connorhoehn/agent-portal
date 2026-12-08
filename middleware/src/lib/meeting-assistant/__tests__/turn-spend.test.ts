// Work and Social turns hold their money first (ledger M-6, 2C): each line Milo is about to say holds TURN_HOLD_USD against the
// call's payer, keyed by the call and the sentence, released when it ends; a refused hold leaves the line in the chat unsaid.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../spend-holds.js', () => ({ HOLD_GRACE_MS: 300_000, reserveSpend: jest.fn() }));
jest.mock('../../../providers/spend-holds.js', () => ({ releaseHold: jest.fn(async () => undefined) }));

import { reserveSpend } from '../../spend-holds.js';
import { releaseHold } from '../../../providers/spend-holds.js';
import { SOCIAL_MILO_POLICY } from '../../social/milo-policy.js';
import { TURN_HOLD_USD } from '../spend.js';
import { MemoryAssistantStore } from '../store.js';
import { assistantStore, setAssistantStore } from '../store-select.js';
import { speakLine } from '../turn/speak.js';
import type { SpokenLine, TurnPolicy } from '../turn/types.js';
import { newAssistantSession } from '../types.js';
import { WORK_TURN_POLICY } from '../work-turn.js';

const reserve = jest.mocked(reserveSpend);
const line: SpokenLine = { text: 'Two items are open.', askedBy: 'u-bob', tool: 'answer', sentenceId: 'call-1/s:4' };

async function record(callId: string, lobby: string, initiativeId: string | null): Promise<void> {
  await assistantStore().create({
    callId, tenant: lobby.split(':')[0]!, lobby, initiativeId, state: 'listening', invitedBy: 'u-alice', invitedAt: 1_000,
    pausedBy: null, leftAt: null, leftBy: null, acked: ['u-alice'], attendees: ['u-alice', 'u-bob'], presentAtInvite: ['u-alice', 'u-bob'],
    requests: 0, linesStored: 0, nextSeq: 1, pendingRequests: [], session: newAssistantSession(600),
  } as never);
}

beforeEach(() => { setAssistantStore(new MemoryAssistantStore()); reserve.mockReset(); jest.mocked(releaseHold).mockClear(); });
afterEach(() => setAssistantStore(null));

describe.each([
  ['Work', WORK_TURN_POLICY as TurnPolicy, 'orgiq:initiative:p-auth', 'p-auth'],
  ['Social', SOCIAL_MILO_POLICY as TurnPolicy, 'social:room:r-1', null],
])('%s holds each turn against the call payer', (_name, policy, lobby, initiativeId) => {
  const call = { callId: 'call-1', lobby, tenant: lobby.split(':')[0]! };

  it('holds TURN_HOLD_USD against the inviter, on the call\'s initiative, keyed by the call and sentence; releasing frees it', async () => {
    await record('call-1', lobby, initiativeId);
    reserve.mockResolvedValue({ kind: 'held', holdId: 'h-1', initiativeId, grantId: null, amountUsd: TURN_HOLD_USD });
    const hold = await policy.holdSpeech!(call, line);
    expect(hold).not.toBeNull();
    const input = reserve.mock.calls[0]![0];
    expect(input).toMatchObject({ actorId: 'u-alice', initiativeId, source: 'meeting_assistant', forecast: { costUsdP75: TURN_HOLD_USD } });
    expect(input.sourceId).toMatch(/^ma:call-1:turn:call-1_s_4-[a-z0-9]+$/);
    await hold!.release();
    expect(releaseHold).toHaveBeenCalledWith('h-1');
  });

  it('a refused hold (over budget) is null: the line goes to the chat and is not said', async () => {
    await record('call-1', lobby, initiativeId);
    reserve.mockResolvedValue({ kind: 'refused', reason: 'user-budget' } as never);
    expect(await policy.holdSpeech!(call, line)).toBeNull();
    const posted: string[] = []; const push = jest.fn(); const synth = jest.fn();
    const { done } = speakLine({ call, policy, line }, {
      push, clear: () => {}, post: async (l: SpokenLine) => { posted.push(l.text); }, meter: () => {}, voice: { synthesize: synth } as never,
    });
    expect(await done).toMatchObject({ outcome: 'unspoken', why: 'no-hold' });
    expect(posted).toEqual([line.text]);
    expect(push).not.toHaveBeenCalled();
    expect(synth).not.toHaveBeenCalled();
  });

  it('no record for the call names no payer: nothing is held and nothing is said', async () => {
    expect(await policy.holdSpeech!(call, line)).toBeNull();
    expect(reserve).not.toHaveBeenCalled();
  });
});

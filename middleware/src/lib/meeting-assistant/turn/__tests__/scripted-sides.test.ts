// The mock world's turn-owner sides (ledger M-7): the scripted Decide answers Decide's own request from the rule table, and the
// scripted listening side turns injected lines into sentences for people the record lets be heard, storing nothing itself.
jest.mock('../../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true } } }));

import { MockTranscriptSource } from '../../transcript-source.js';
import { decideInput } from '../decide.js';
import { createScriptedListeningSide } from '../scripted-listening.js';
import { SCRIPT_FALLBACK, forgetScriptedDecisions, scriptDecision, scriptedDecideRequest } from '../scripted-decide.js';
import type { TextToolRequest } from '../../../voice/openai-text.js';
import type { HandsfreeClock, ListeningEvents } from '../listening-types.js';
import type { TurnSentence } from '../types.js';

const tool = (name: string) => ({ type: 'function' as const, name, description: name, parameters: { type: 'object' as const, properties: {}, required: [], additionalProperties: false as const } });
function req(text: string, opts: { via?: TurnSentence['via']; tools?: string[]; free?: boolean } = {}): TextToolRequest {
  const sentence: TurnSentence = { id: 's1', who: 'u-vera', text, atMs: 0, via: opts.via ?? 'name' };
  return {
    model: 'm', instructions: 'i', input: decideInput({ role: 'member', sentence, lines: [], lastAction: null, state: '' }),
    tools: (opts.tools ?? ['search', 'create', 'budget', 'stay_silent', 'cannot_help', 'keep_listening', 'pause_listening', 'leave_call', 'cancel']).map(tool),
    toolChoice: opts.free === false ? 'required' : 'auto',
  };
}
const picked = async (r: TextToolRequest) => { const out = await scriptedDecideRequest(r); return out.call ? { tool: out.call.name, args: JSON.parse(out.call.arguments) } : { say: out.text }; };

beforeEach(() => forgetScriptedDecisions());

describe('scripted Decide', () => {
  it('answers the table: a free answer, a read, a write, and the budget', async () => {
    expect(await picked(req('Milo, what is two plus two?'))).toEqual({ say: 'Four.' });
    expect(await picked(req('Milo, search for login'))).toEqual({ tool: 'search', args: { query: 'login' } });
    expect(await picked(req('Milo, create a work item for the login cookie bug.'))).toEqual({ tool: 'create', args: { kind: 'work-item', fields: { title: 'the login cookie bug' } } });
    expect(await picked(req('Milo, how much budget do I have?'))).toEqual({ tool: 'budget', args: { scope: 'me' } });
  });

  it('picks the core tools the words ask for', async () => {
    expect((await picked(req('Milo, stop listening.'))).tool).toBe('pause_listening');
    expect((await picked(req('Milo, you can leave now.'))).tool).toBe('leave_call');
    expect((await picked(req('Milo, never mind.'))).tool).toBe('cancel');
    expect((await picked(req('Milo, can you'))).tool).toBe('keep_listening');
  });

  it('a tool the asker was not offered is cannot_help; a forced role never answers in words', async () => {
    expect((await picked(req('Milo, search for login', { tools: ['stay_silent', 'cannot_help'] }))).tool).toBe('cannot_help');
    expect((await picked(req('Milo, what is two plus two?', { free: false }))).tool).toBe('cannot_help');
  });

  it('with no rule: named gets the fallback, a follow-up stays silent', async () => {
    expect(await picked(req('Milo, sing me a song'))).toEqual({ say: SCRIPT_FALLBACK });
    expect((await picked(req('I think that is fine', { via: 'follow-up' }))).tool).toBe('stay_silent');
  });

  it('the name only mentioned is not asking: the stand-in stays silent, as the instructions tell the model (E-8)', async () => {
    for (const t of ['I asked Milo about it yesterday and the answer was a bit long.', 'Milo grain prices are up again this season.', 'We talked about Milo yesterday but nobody wrote it down.', 'Last week Milo helped Vera with the plan for the launch.']) {
      expect((await picked(req(t))).tool).toBe('stay_silent');
    }
    for (const t of ['What is the capital of Portugal, Milo?', 'Hey Milo, sing me a song.']) expect(await picked(req(t))).toEqual({ say: SCRIPT_FALLBACK });
    // The name alone waits for the request (keep_listening), as "Milo, can you" does.
    expect((await picked(req('Milo?'))).tool).toBe('keep_listening');
    // ...and the request that follows, merged with it, is decided as scripted for its own line.
    scriptDecision('What is the capital of Spain?', { say: 'The capital of Spain is Madrid.' });
    expect(await picked(req('Milo? What is the capital of Spain?'))).toEqual({ say: 'The capital of Spain is Madrid.' });
    forgetScriptedDecisions();
  });

  it('a scripted decision for the exact sentence wins over the table', async () => {
    scriptDecision('Milo, what is in my unread messages?', { call: { name: 'search', args: { query: 'unread' } } });
    expect(await picked(req('Milo, what is in my unread messages?'))).toEqual({ tool: 'search', args: { query: 'unread' } });
  });
});

describe('scripted listening side', () => {
  const clock: HandsfreeClock = { nowMs: () => 1234, setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

  it('an injected line from a heard person is words, the name, and one sentence; nobody else is heard; nothing is stored', async () => {
    const source = new MockTranscriptSource();
    const side = createScriptedListeningSide({ callId: 'c1', clock, source, consented: async (u) => u === 'u-vera' });
    const got: Array<[keyof ListeningEvents, unknown]> = [];
    for (const k of ['words', 'name', 'sentence', 'line'] as const) side.on(k, (e) => got.push([k, e]));
    await source.inject('c1', { userId: 'u-vera', text: 'Milo,  search for login' });
    await source.inject('c1', { userId: 'u-nora', text: 'Milo, search for login' });
    await source.inject('c1', { userId: 'u-vera', text: 'I had lunch' });
    expect(got.map(([k]) => k)).toEqual(['words', 'name', 'sentence', 'words', 'sentence']);
    expect(got[2]![1]).toEqual({ userId: 'u-vera', sentenceId: '1', text: 'Milo, search for login', startMs: 1234, endMs: 1234, named: true });
    expect(got[4]![1]).toMatchObject({ sentenceId: '2', named: false });
    await side.close();
    expect(await source.inject('c1', { userId: 'u-vera', text: 'Milo, hello' })).toBe(0);
  });
});

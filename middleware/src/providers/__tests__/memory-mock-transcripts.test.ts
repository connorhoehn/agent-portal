// CO-4 (AG-4): offline, an agent's answer is kept by the mock transcript store
// behind the memory provider, so a reloaded pane finds it. Pinned: the turn
// reads back with its run id; a page's subject finds the asker's newest session
// about it; another person reads nothing, by session id or by subject.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', agentcore: { memoryId: '' }, mock: { agentcore: true } },
}));
jest.mock('@aws-sdk/client-bedrock-agentcore', () => ({
  BedrockAgentCoreClient: class { send() { throw new Error('AgentCore must not be called offline'); } },
  CreateEventCommand: class {}, ListEventsCommand: class {}, ListSessionsCommand: class {},
}));

import { listEvents, listSessions, memoryConfigured, recordTurn } from '../memory.js';
import { agentTranscriptsFixture } from '../../mock/agent-transcripts.js';

const vera = 'orgiq_u-vera';
const simone = 'orgiq_u-simone';

beforeEach(() => agentTranscriptsFixture.reset());

describe('mock transcript store (CO-4)', () => {
  it('says a transcript is kept offline', () => {
    expect(memoryConfigured()).toBe(true);
  });

  it('keeps a turn with its run id and reads it back for the asker', async () => {
    await recordTurn({ sessionId: 's-1', actorId: vera, userMessage: 'Who owns auth?', assistantMessage: 'Nora does.', subject: 'initiative:p-auth', runId: 'run-9' });
    const events = await listEvents('s-1', vera);
    expect(events.map(e => [e.role, e.text])).toEqual([['USER', 'Who owns auth?'], ['ASSISTANT', 'Nora does.']]);
    expect(events[1]).toMatchObject({ runId: 'run-9', subject: 'initiative:p-auth' });
  });

  it('finds the newest session about a subject, and only the asker\'s', async () => {
    await recordTurn({ sessionId: 's-old', actorId: vera, userMessage: 'a', assistantMessage: 'b', subject: 'initiative:p-auth' });
    await recordTurn({ sessionId: 's-other-page', actorId: vera, userMessage: 'c', assistantMessage: 'd', subject: 'initiative:p-rag' });
    await new Promise(r => setTimeout(r, 5));
    await recordTurn({ sessionId: 's-new', actorId: vera, userMessage: 'e', assistantMessage: 'f', subject: 'initiative:p-auth' });
    expect((await listSessions(vera, { subject: 'initiative:p-auth' })).map(s => s.sessionId)).toEqual(['s-new', 's-old']);
    expect(await listSessions(simone, { subject: 'initiative:p-auth' })).toEqual([]);
    expect(await listEvents('s-new', simone)).toEqual([]);
  });

  it('does not store an empty turn', async () => {
    await recordTurn({ sessionId: 's-2', actorId: vera, userMessage: 'q', assistantMessage: '  ' });
    expect(await listEvents('s-2', vera)).toEqual([]);
  });
});

// CO-9: restoring a conversation from the real memory store. The mock
// transcript store has its own test (memory-mock-transcripts.test.ts); this one
// runs the AgentCore Memory branch against a fake of the service that answers
// in its own shapes: CreateEvent's payload and metadata come back from
// ListEvents as written, with an eventId and a Date eventTimestamp, and
// ListSessions answers sessionSummaries with a Date createdAt. A turn written
// by recordTurn must read back as the pane restores it: the two messages in
// order, the tool calls on the answer, its run id, and the page's subject.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', agentcore: { memoryId: 'mem-test' }, mock: { agentcore: false } },
}));

interface StoredEvent {
  eventId: string; actorId: string; sessionId: string; eventTimestamp: Date;
  payload: Array<{ conversational: { role: string; content: { text: string } } }>;
  metadata?: Record<string, { stringValue: string }>;
}

const store: StoredEvent[] = [];
let clockMs = Date.parse('2026-12-01T09:00:00Z');

jest.mock('@aws-sdk/client-bedrock-agentcore', () => {
  class Command { constructor(public input: Record<string, unknown>) {} }
  class CreateEventCommand extends Command {}
  class ListEventsCommand extends Command {}
  class ListSessionsCommand extends Command {}
  class BedrockAgentCoreClient {
    async send(cmd: Command) {
      const i = cmd.input as Record<string, any>;
      if (cmd instanceof CreateEventCommand) {
        clockMs += 60_000;
        store.push({ eventId: `ev-${store.length + 1}`, actorId: i.actorId, sessionId: i.sessionId,
          eventTimestamp: new Date(clockMs), payload: i.payload, ...(i.metadata ? { metadata: i.metadata } : {}) });
        return { event: { eventId: `ev-${store.length}` } };
      }
      if (cmd instanceof ListEventsCommand) {
        return { events: store.filter(e => e.sessionId === i.sessionId && e.actorId === i.actorId)
          .map(({ actorId: _actor, ...e }) => e) };
      }
      if (cmd instanceof ListSessionsCommand) {
        const first = new Map<string, Date>();
        for (const e of store) if (e.actorId === i.actorId && !first.has(e.sessionId)) first.set(e.sessionId, e.eventTimestamp);
        return { sessionSummaries: [...first].map(([sessionId, createdAt]) => ({ sessionId, actorId: i.actorId, createdAt })) };
      }
      throw new Error('unexpected command');
    }
  }
  return { BedrockAgentCoreClient, CreateEventCommand, ListEventsCommand, ListSessionsCommand };
});

import { listEvents, listSessions, recordProposalEvent, recordTurn } from '../memory.js';

const vera = 'orgiq_u-vera';
const nora = 'orgiq_u-nora';

beforeEach(() => { store.length = 0; });

describe('restoring from AgentCore Memory (CO-9)', () => {
  it('reads a turn back as the pane restores it: messages, tool calls, run id and subject', async () => {
    await recordTurn({
      sessionId: 's-list', actorId: vera, subject: 'initiatives:list', runId: 'run-42',
      userMessage: 'Which initiatives are over budget?',
      assistantMessage: 'Cost Optimization is 12% over its month envelope.',
      toolCalls: [{ id: 't1', name: 'local_answer', args: '{"q":"over budget"}', result: 'Cost Optimization' }],
    });
    const events = await listEvents('s-list', vera);
    expect(events.map(e => [e.role, e.text])).toEqual([
      ['USER', 'Which initiatives are over budget?'],
      ['ASSISTANT', 'Cost Optimization is 12% over its month envelope.'],
    ]);
    expect(events[1]).toMatchObject({ runId: 'run-42', subject: 'initiatives:list' });
    expect(events[1]!.toolCalls?.map(t => t.name)).toEqual(['local_answer']);
    expect(events[0]!.toolCalls).toBeUndefined();
    expect(events[0]!.runId).toBeUndefined();
    expect(events.every(e => !Number.isNaN(Date.parse(e.timestamp)))).toBe(true);
  });

  it('finds the asker\'s session by the page subject, and nobody else\'s', async () => {
    await recordTurn({ sessionId: 's-a', actorId: vera, subject: 'initiative:p-auth', userMessage: 'a', assistantMessage: 'b' });
    await recordTurn({ sessionId: 's-list', actorId: vera, subject: 'initiatives:list', userMessage: 'c', assistantMessage: 'd' });
    expect((await listSessions(vera, { subject: 'initiatives:list' })).map(s => s.sessionId)).toEqual(['s-list']);
    expect(await listSessions(nora, { subject: 'initiatives:list' })).toEqual([]);
    expect(await listEvents('s-list', nora)).toEqual([]);
  });

  it('keeps several turns in order and leaves proposal bookkeeping out of the messages', async () => {
    await recordTurn({ sessionId: 's-1', actorId: vera, subject: 'initiatives:list', userMessage: 'first', assistantMessage: 'one' });
    await recordProposalEvent({ sessionId: 's-1', actorId: vera, subject: 'initiatives:list', userText: 'close it', assistantText: 'proposed', data: { ops: [] } });
    await recordTurn({ sessionId: 's-1', actorId: vera, subject: 'initiatives:list', userMessage: 'second', assistantMessage: 'two' });
    expect((await listEvents('s-1', vera)).map(e => e.text)).toEqual(['first', 'one', 'second', 'two']);
  });
});

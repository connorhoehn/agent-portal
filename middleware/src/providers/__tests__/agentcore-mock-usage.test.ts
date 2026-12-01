// P-15 (AU-9): the mock agent stream behaves like the real runtime where money is concerned. Its final
// event carries a usage block, so a chat books a priced ledger row and settles its hold; an agent id the
// fleet does not have, or a turn with no message, is refused before any event.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, agentcore: true, cloudwatch: true }, agentcore: {}, aurora: {} },
}));

import { mockAgentCore, mockTurnUsage } from '../agentcore.js';
import { usageFromEvent } from '../../lib/agent-invoke-spend.js';

async function drain(agentId: string, payload: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  for await (const ev of mockAgentCore.invokeAgentStreaming(agentId, payload as never)) out.push(ev as Record<string, unknown>);
  return out;
}

it('the final event carries the usage the ledger prices', async () => {
  const events = await drain('orgiq-supervisor', { message: 'who owns the auth migration?', sessionId: 's'.repeat(40) });
  const finished = events.find((e) => e['type'] === 'RUN_FINISHED');
  const usage = usageFromEvent(finished);
  expect(usage?.usage.inputTokens).toBeGreaterThan(1_200);
  expect(usage?.usage.outputTokens).toBeGreaterThan(0);
});

it('refuses an agent id that does not exist, and a turn with no message', async () => {
  await expect(drain('orgiq-nope', { message: 'hello' })).rejects.toThrow(/not found/);
  await expect(drain('orgiq-supervisor', { message: '   ' })).rejects.toThrow(/no message/);
});

it('counts about four characters a token over a fixed prompt', () => {
  expect(mockTurnUsage('abcd', 'abcdefgh')).toEqual({ inputTokens: 1_201, outputTokens: 2 });
});

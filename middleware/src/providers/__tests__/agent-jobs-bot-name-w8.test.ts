// W-8 (WB-33): a bot's queued run carries the bot's name on the mock, as the
// Postgres SELECT's join gives it, so Runs titles it with the bot — even after
// the bot is deleted.
jest.mock('../aurora.js', () => ({ exec: jest.fn() }));
jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));

import { enqueueJob } from '../agent-jobs.js';
import { MOCK_BOTS } from '../bots.js';
import { fixtureRegistry } from '../../mock/core/fixture.js';

afterEach(() => fixtureRegistry.resetAll());

describe("a bot's queued run on the mock", () => {
  it('carries the bot name and trigger', async () => {
    const bot = MOCK_BOTS[0]!;
    const job = await enqueueJob({ kind: 'bot', title: 'Run', botId: bot.id });
    expect(job?.botName).toBe(bot.name);
    expect(job?.botTrigger).toBe(bot.trigger);
  });

  it('keeps the name of a deleted bot', async () => {
    const bot = MOCK_BOTS[0]!;
    bot.deletedAt = '2026-12-01T00:00:00.000Z';
    const job = await enqueueJob({ kind: 'bot', title: 'Run', botId: bot.id });
    expect(job?.botName).toBe(bot.name);
  });
});

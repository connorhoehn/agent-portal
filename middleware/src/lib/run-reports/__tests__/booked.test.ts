// P-15 (WB-6, AG-31): a run names whom the ledger charged and what it booked; the figure follows
// the budget read tier, as the spend report's does.

jest.mock('../../../providers/aurora.js', () => ({ exec: jest.fn() }));
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));
jest.mock('../../../providers/identity.js', () => ({
  listUsers: jest.fn(async () => [{ id: 'u-vera', displayName: 'Vera Green' }]),
}));

// The tier rule itself is lib/budget-read-tier.ts's (tested there); here, by role.
jest.mock('../../budget-read-tier.js', () => ({
  canReadBudgets: jest.fn(async (s: { role: string } | null) => s != null && ['org-leader', 'hr-admin', 'program-owner', 'admin'].includes(s.role)),
}));

import { recordSpend } from '../../../providers/spend-ledger.js';
import { spendEntries } from '../../../mock/spend-ledger.js';
import { liveBotRuns } from '../../../mock/bots.js';
import { bookedViews, withBooked } from '../booked.js';
import type { BotRun } from '../../../providers/bots.js';

const leader = { sub: 'u-other', tenant: 'orgiq', role: 'org-leader' };
const member = { sub: 'u-member', tenant: 'orgiq', role: 'member' };

beforeEach(() => {
  spendEntries.reset();
  spendEntries.rows().length = 0;
  liveBotRuns.reset();
});

it("names the dispatcher of a marketplace run and books its cost to the run's job", async () => {
  liveBotRuns.rows().push({
    id: 'br-1', botId: null, trigger: 'marketplace', jobId: 'job-1', workItemId: 'w-1', status: 'done',
    costUsd: 0.0341, dispatchedBy: 'u-vera', startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z',
  } as unknown as BotRun);
  const views = await bookedViews(['job-1'], leader);
  expect(views.get('job-1')).toEqual({
    usd: 0.0341, withheld: false, dispatchedBy: { id: 'u-vera', name: 'Vera Green' }, botId: null, trigger: 'marketplace',
  });
});

it('finds a marketplace dispatch by the codebase run it reported under (bot_runs.run_id)', async () => {
  liveBotRuns.rows().push({
    id: 'br-4', botId: null, trigger: 'marketplace', jobId: null, runId: 'apr-4', workItemId: 'w-1', status: 'done',
    costUsd: 0.07, dispatchedBy: 'u-vera', startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z',
  } as unknown as BotRun);
  expect((await bookedViews(['apr-4'], leader)).get('apr-4')).toMatchObject({ usd: 0.07, dispatchedBy: { name: 'Vera Green' } });
});

it('sums a queue job across attempts and withholds the figure from a member who was not charged', async () => {
  await recordSpend({ source: 'job', sourceId: 'job-2:1', initiativeId: null, boxId: null, actorId: 'u-vera', model: null, costUsd: 0.1 });
  await recordSpend({ source: 'job', sourceId: 'job-2:2', initiativeId: null, boxId: null, actorId: 'u-vera', model: null, costUsd: 0.05 });
  expect((await bookedViews(['job-2'], leader)).get('job-2')?.usd).toBeCloseTo(0.15);
  const below = (await bookedViews(['job-2'], member)).get('job-2');
  expect(below).toMatchObject({ usd: null, withheld: true, dispatchedBy: { name: 'Vera Green' } });
  // The person charged always sees their own figure.
  expect((await bookedViews(['job-2'], { ...member, sub: 'u-vera' })).get('job-2')?.usd).toBeCloseTo(0.15);
});

it('names the bot when a bot fired the run on a schedule, and leaves a run with no row alone', async () => {
  liveBotRuns.rows().push({
    id: 'br-3', botId: 'bot-9', trigger: 'cron', jobId: 'job-3', workItemId: null, status: 'done',
    costUsd: 0.2, dispatchedBy: null, startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z',
  } as unknown as BotRun);
  const out = await withBooked([{ runRef: 'job-3' }, { runRef: 'job-none' }], leader);
  expect(out[0]).toMatchObject({ booked: { dispatchedBy: null, botId: 'bot-9', trigger: 'cron', usd: 0.2 } });
  expect(out[1]).toEqual({ runRef: 'job-none' });
});

// W-8 (WB-33): a bot's run names its bot on Runs, whether or not the ledger booked it, and a
// deleted bot's runs still name it, marked deleted.
describe("a bot's run names its bot", () => {
  const { MOCK_BOTS } = jest.requireActual('../../../mock/bots.js') as typeof import('../../../mock/bots.js');
  afterEach(() => { for (const b of MOCK_BOTS) b.deletedAt = null; });

  it('by its job, with no ledger row', async () => {
    const bot = MOCK_BOTS[0]!;
    liveBotRuns.rows().push({
      id: 'br-2', botId: bot.id, trigger: 'manual', jobId: 'job-w8-a', runId: null, workItemId: null, status: 'done',
      costUsd: null, startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z',
    } as unknown as BotRun);
    const [row] = await withBooked([{ runRef: 'job-w8-a' }], leader);
    expect(row!.bot).toEqual({ id: bot.id, name: bot.name, deleted: false });
  });

  it('by its run id when it has no job, and marked deleted once the bot is', async () => {
    const bot = MOCK_BOTS[1]!;
    bot.deletedAt = '2026-12-01T11:00:00Z';
    liveBotRuns.rows().push({
      id: 'br-3', botId: bot.id, trigger: 'cron', jobId: null, runId: 'run-w8-b', workItemId: null, status: 'done',
      costUsd: null, startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z',
    } as unknown as BotRun);
    const [row] = await withBooked([{ runRef: 'run-w8-b' }], leader);
    expect(row!.bot).toEqual({ id: bot.id, name: bot.name, deleted: true });
  });

  it('leaves a run no bot made without one', async () => {
    const [row] = await withBooked([{ runRef: 'sess-nobody' }], leader);
    expect(row!.bot).toBeUndefined();
  });
});

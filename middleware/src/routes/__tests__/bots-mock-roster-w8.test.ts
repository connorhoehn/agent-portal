// W-8 on the mock: a bot can be deleted (and keeps its past runs), its run cap
// and daily budget trip from its recorded runs, and its roster figures move
// after a run without a reload.
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } },
}));
jest.mock('../../lib/authz.js', () => ({
  readForRolesElseAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireSession: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../lib/bot-scheduler.js', () => ({ registerBot: jest.fn(), unregisterBot: jest.fn() }));
jest.mock('../../providers/agent-jobs.js', () => ({ enqueueJob: jest.fn() }));
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn() }));
jest.mock('../../lib/sdlc-pipeline.js', () => ({ dispatchGovernedRun: jest.fn() }));
jest.mock('../../lib/project-runner.js', () => ({ runDevboxShell: jest.fn() }));
jest.mock('../../lib/devbox-arn.js', () => ({ resolveDevboxArn: jest.fn(async () => null), devboxDataClient: jest.fn() }));
jest.mock('../../lib/devbox-fleet.js', () => ({ registerBox: jest.fn(), getBoxBySession: jest.fn() }));
jest.mock('../../lib/ingest-scheduler.js', () => ({ validateCronExpr: jest.fn(() => true) }));

import express from 'express';
import request from '../../test-support/http.js';
import { botsRouter } from '../bots.js';
import { errorHandler } from '../../lib/async-handler.js';
import { MOCK_BOTS, createBotRun, getBot, listBotRuns } from '../../providers/bots.js';
import { clock } from '../../mock/core/index.js';
import { fixtureRegistry } from '../../mock/core/fixture.js';
import { liveBotRuns } from '../../mock/bots.js';
import { recentAuthzEvents } from '../../lib/audit.js';

/** A finished run this process recorded, as the settle path leaves it. */
function recordDoneRun(costUsd: number): void {
  liveBotRuns.rows().push({
    id: `w8-${liveBotRuns.rows().length}`, botId: BOT_ID, trigger: 'manual', runId: null, jobId: null,
    workItemId: null, status: 'done', costUsd, modelProvider: 'simulated',
    startedAt: clock.nowIso(), finishedAt: clock.nowIso(), outcome: {}, dispatchedBy: 'u-rachel',
  });
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { sub: 'u-rachel', role: 'hr-admin', tenant: 'orgiq' };
    next();
  });
  app.use('/api/bots', botsRouter);
  app.use(errorHandler);
  return app;
}

const BOT_ID = '32970d0a-e28e-5100-8fb0-a5cbb87dac99';

afterEach(() => fixtureRegistry.resetAll());

describe('W-8 — deleting a bot on the mock (WB-26)', () => {
  it('removes it from the roster, and its past runs stay on record under its name', async () => {
    const app = buildApp();
    const before = (await listBotRuns(BOT_ID)).length;
    const name = MOCK_BOTS.find((b) => b.id === BOT_ID)!.name;
    const res = await request(app).delete(`/api/bots/${BOT_ID}`);
    expect(res.status).toBe(200);
    expect((await request(app).get(`/api/bots/${BOT_ID}`)).status).toBe(404);
    const list = await request(app).get('/api/bots');
    expect(list.body.bots.map((b: { id: string }) => b.id)).not.toContain(BOT_ID);
    // The history is kept, and the bot's name is still readable for it.
    expect((await listBotRuns(BOT_ID)).length).toBe(before);
    expect((await getBot(BOT_ID, { includeDeleted: true }))?.name).toBe(name);
  });

  it('refuses while the bot has a run in flight, in words', async () => {
    await createBotRun({ botId: BOT_ID, trigger: 'manual', status: 'running', outcome: {} });
    const res = await request(buildApp()).delete(`/api/bots/${BOT_ID}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/still running/i);
    expect((await request(buildApp()).get(`/api/bots/${BOT_ID}`)).status).toBe(200);
  });
});

describe('W-8 — the run cap and the daily budget on the mock (WB-27)', () => {
  it('derives runs-today, spend-today and the last run at read time', async () => {
    const app = buildApp();
    const was = (await request(app).get(`/api/bots/${BOT_ID}`)).body.bot;
    recordDoneRun(0.25);
    const now = (await request(app).get(`/api/bots/${BOT_ID}`)).body.bot;
    expect(now.todayRunCount).toBe(was.todayRunCount + 1);
    expect(now.todaySpendUsd).toBeCloseTo(was.todaySpendUsd + 0.25, 2);
    expect(Date.parse(now.lastRunAt)).toBeGreaterThanOrEqual(clock.now().getTime() - 60_000);
    const row = (await request(app).get('/api/bots')).body.bots.find((b: { id: string }) => b.id === BOT_ID);
    expect(row.todayRunCount).toBe(now.todayRunCount);
  });

  it('a bot at its run cap refuses Run now with a plain sentence', async () => {
    const bot = MOCK_BOTS.find((b) => b.id === BOT_ID)!;
    bot.budgetPerRunUsd = null;
    bot.maxRunsPerDay = 1;
    recordDoneRun(0.01);
    const res = await request(buildApp()).post(`/api/bots/${BOT_ID}/run`).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/has used its 1 run for today/);
  });

  it('a bot over its daily budget refuses Run now and pauses itself', async () => {
    const bot = MOCK_BOTS.find((b) => b.id === BOT_ID)!;
    bot.budgetPerRunUsd = null;
    bot.maxRunsPerDay = 50;
    bot.budgetPerDayUsd = 0.5;
    recordDoneRun(0.6);
    const res = await request(buildApp()).post(`/api/bots/${BOT_ID}/run`).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/spent its \$0\.50 daily budget/);
    expect((await getBot(BOT_ID))?.pausedReason).toBe('daily budget reached');
  });
});

describe('W-8 — editing a bot on the mock (WB-30)', () => {
  it('applies a schedule change, and the bot reads back with it', async () => {
    const app = buildApp();
    const res = await request(app).patch(`/api/bots/${BOT_ID}`).send({ trigger: 'cron', cronExpr: '30 6 * * 2,4' });
    expect(res.status).toBe(200);
    expect(res.body.bot.cronExpr).toBe('30 6 * * 2,4');
    expect((await request(app).get(`/api/bots/${BOT_ID}`)).body.bot.cronExpr).toBe('30 6 * * 2,4');
    const manual = await request(app).patch(`/api/bots/${BOT_ID}`).send({ trigger: 'manual', cronExpr: null });
    expect(manual.body.bot.trigger).toBe('manual');
    expect(manual.body.bot.cronExpr).toBeNull();
  });
});

describe('W-15 — renaming and retargeting a bot on the mock', () => {
  it('applies a new name and initiative, reads back with them, and records who changed what', async () => {
    const app = buildApp();
    const was = (await request(app).get(`/api/bots/${BOT_ID}`)).body.bot;
    const other = MOCK_BOTS.find((b) => b.orgProjectId && b.orgProjectId !== was.orgProjectId)!.orgProjectId!;
    const res = await request(app).patch(`/api/bots/${BOT_ID}`).send({ name: 'Weekly digest, renamed', orgProjectId: other, agentProjectId: null });
    expect(res.status).toBe(200);
    const now = (await request(app).get(`/api/bots/${BOT_ID}`)).body.bot;
    expect(now.name).toBe('Weekly digest, renamed');
    expect(now.orgProjectId).toBe(other);
    const said = recentAuthzEvents({}).find((e) => e.action === 'ManageBots' && e.sub === 'u-rachel' && (e.reason ?? '').includes('Weekly digest, renamed'));
    expect(said?.reason).toContain(`renamed "${was.name}" to "Weekly digest, renamed"`);
    expect(said?.reason).toMatch(/moved from .+ to .+/);
  });
});

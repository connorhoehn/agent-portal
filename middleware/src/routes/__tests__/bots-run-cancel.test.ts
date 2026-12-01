// POST /api/bots/runs/:id/cancel (ledger W-6): a run dispatched from a work
// item is cancelled by the person who dispatched it or a dispatcher on its
// initiative; it ends failed with who and when, its hold is released, and the
// settle step does not overwrite it. Real providers in dev:mock, inside a scoped
// mock world so the simulated dispatch stays running (no computer is minted).

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } },
}));
// Capabilities by role: the org leader dispatches, a member does not.
jest.mock('../../lib/authz.js', () => ({
  readForRolesElseAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireSession: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  isAllowed: jest.fn(async (session: { role: string }) => session.role === 'org-leader'),
}));
jest.mock('../../lib/initiative-scope.js', () => ({
  requireInitiativeScope: jest.fn(async () => true),
  stewardsInitiative: jest.fn(async (session: { role: string }) => session.role === 'org-leader'),
}));
jest.mock('../../lib/devbox-arn.js', () => ({ resolveDevboxArn: jest.fn(async () => null), devboxDataClient: jest.fn() }));
jest.mock('../../lib/sdlc-pipeline.js', () => ({ dispatchGovernedRun: jest.fn() }));
jest.mock('../../lib/project-runner.js', () => ({ runDevboxShell: jest.fn() }));
jest.mock('../../lib/devbox-fleet.js', () => ({
  registerBox: jest.fn((opts: { sessionId: string }) => ({ id: 'box-test', sessionId: opts.sessionId })),
  getBoxBySession: jest.fn(() => null),
  appendEvent: jest.fn(),
}));
jest.mock('../../lib/bot-scheduler.js', () => ({ registerBot: jest.fn(), unregisterBot: jest.fn() }));
jest.mock('../../lib/ingest-scheduler.js', () => ({ validateCronExpr: jest.fn(() => true) }));

import express from 'express';
import request from '../../test-support/http.js';
import { botsRouter } from '../bots.js';
import { errorHandler } from '../../lib/async-handler.js';
import { __resetMockRuns, finalizeBotRun, getBotRunById } from '../../providers/bots.js';
import { getHold } from '../../providers/spend-holds.js';
import { getJob } from '../../providers/agent-jobs.js';
import { createMockScope, deleteMockScope, runInMockScope } from '../../mock/core/scope.js';

const PEOPLE: Record<string, { sub: string; role: string; tenant: string }> = {
  vera: { sub: 'u-vera', role: 'org-leader', tenant: 'orgiq' },
  theo: { sub: 'u-theo', role: 'member', tenant: 'orgiq' },
};

function buildApp(scope: ReturnType<typeof createMockScope>) {
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => { runInMockScope(scope, next); });
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = PEOPLE[String(req.headers['x-as'] ?? 'vera')];
    next();
  });
  app.use('/api/bots', botsRouter);
  app.use(errorHandler);
  return app;
}

const BODY = { workItemId: 'wi-obs-e2-s3', model: 'us.amazon.nova-lite-v1:0' };

describe('POST /api/bots/runs/:id/cancel', () => {
  let scope: ReturnType<typeof createMockScope>;
  beforeEach(() => { __resetMockRuns(); scope = createMockScope({ base: 'default' } as never); });
  afterEach(() => deleteMockScope(scope.id));

  it('lets the dispatcher cancel, records who and when, releases the hold and survives the settle', async () => {
    const app = buildApp(scope);
    const dispatched = await request(app).post('/api/bots/dispatch-work').send(BODY);
    expect(dispatched.status).toBe(202);
    const runId = dispatched.body.run.id as string;
    const holdId = dispatched.body.run.outcome.holdId as string;
    expect(holdId).toBeTruthy();

    const active = await request(app).get('/api/bots/active-runs');
    expect(active.body.runs.find((r: { id: string }) => r.id === runId)).toMatchObject({ mayCancel: true });
    const theoSees = await request(app).get('/api/bots/active-runs').set('x-as', 'theo');
    expect(theoSees.body.runs.find((r: { id: string }) => r.id === runId)).toMatchObject({ mayCancel: false });

    const refused = await request(app).post(`/api/bots/runs/${runId}/cancel`).set('x-as', 'theo');
    expect(refused.status).toBe(403);

    const res = await runInMockScope(scope, async () => {
      const r = await request(app).post(`/api/bots/runs/${runId}/cancel`);
      expect(r.status).toBe(200);
      expect(r.body.run).toMatchObject({ status: 'failed', outcome: { cancelledBy: 'u-vera' } });
      expect(typeof r.body.run.outcome.cancelledAt).toBe('string');
      expect((await getHold(holdId))?.status).not.toBe('held');
      if (r.body.run.jobId) expect((await getJob(r.body.run.jobId))?.status).toBe('cancelled');
      // The run that was still going settles late: the cancel stands.
      await finalizeBotRun(runId, { status: 'done', costUsd: 0.5 });
      return getBotRunById(runId);
    });
    expect(res).toMatchObject({ status: 'failed', outcome: { cancelledBy: 'u-vera' } });

    const again = await request(app).post(`/api/bots/runs/${runId}/cancel`);
    expect(again.status).toBe(409);
  });

  it('answers 404 for a run that does not exist', async () => {
    const res = await request(buildApp(scope)).post('/api/bots/runs/nope/cancel');
    expect(res.status).toBe(404);
  });
});

// The run report on the mock (docs/learning-loop-design.md §1, acceptance item 1):
// a marketplace dispatch with no devbox runtime ends with a stored report built
// from the fixture its work item's labels pick (mock/run-report-fixtures.ts),
// readable at GET /api/runs/:ref/report and listed for its work item and its
// initiative. A run that loaded a runbook it was given writes an application
// row, so the runbook's health moves.
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } },
}));
jest.mock('../../lib/authz.js', () => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { readForRolesElseAction: pass, requireAction: pass, requireSession: pass, requireTenant: pass, resolveSession: () => null };
});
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
import { createSessionBriefsRouter } from '../session-briefs.js';
import { errorHandler } from '../../lib/async-handler.js';
import { __setMockDispatchStepMs } from '../../lib/bot-runner.js';
import { __resetMockRuns } from '../../providers/bots.js';
import { getJob } from '../../providers/agent-jobs.js';
import { runbookStore } from '../../lib/runbooks/store-select.js';
import { runbookHealth } from '../../lib/runbooks/health.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { clock } from '../../mock/core/clock.js';
import type { RunReport } from '../../lib/run-reports/types.js';

beforeAll(() => __setMockDispatchStepMs(0));
afterAll(() => __setMockDispatchStepMs(2_000));
beforeEach(() => { fixtureRegistry.resetAll(); __resetMockRuns(); });

function app() {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { sub: 'u-vera', role: 'org-leader', tenant: 'orgiq' };
    next();
  });
  a.use('/api/bots', botsRouter);
  a.use('/api', createSessionBriefsRouter({ store: () => runbookStore(), runTextFor: async () => async () => true /* S-13 is not under test here; session-briefs.test.ts proves it */ }));
  a.use(errorHandler);
  return a;
}

async function dispatch(workItemId: string): Promise<{ jobId: string; report: RunReport }> {
  const res = await request(app()).post('/api/bots/dispatch-work').send({ workItemId, model: 'us.amazon.nova-lite-v1:0' });
  expect(res.status).toBe(202);
  const jobId = res.body.run.jobId as string;
  const got = await request(app()).get(`/api/runs/${jobId}/report`);
  expect(got.status).toBe(200);
  return { jobId, report: got.body.report as RunReport };
}

describe('the simulated run ends with a stored report', () => {
  it('a run that used a runbook it was given: observed use, an application row, health proven', async () => {
    const { jobId, report } = await dispatch('wi-auth-e2-s2');
    expect(report).toMatchObject({
      runRef: jobId, executor: 'mock', outcome: 'done', workItemId: 'wi-auth-e2-s2', initiativeId: 'p-auth-migration',
      selfReport: 'ok', cost: { basis: 'simulated' }, failureCode: null,
    });
    expect(report.summary).toMatch(/tenant cutover runbook/);
    expect(report.verification).toEqual([{ command: 'npm test', passed: true }, { command: 'npm run lint', passed: true }]);
    expect(report.obstacles).toHaveLength(1);
    expect(report.briefId).toBe(`brief-${jobId}`);
    const use = report.runbooksUsed.find((u) => u.id === 'rb-tenant-cutover');
    expect(use).toMatchObject({ source: 'observed' });
    expect(use!.version).toEqual(expect.any(Number));
    const apps = await runbookStore().listApplications('rb-tenant-cutover');
    const mine = apps.filter((a) => a.run_ref === jobId);
    expect(mine).toEqual([expect.objectContaining({ outcome: 'followed', brief_id: `brief-${jobId}`, version: use!.version })]);
    expect(runbookHealth(apps, use!.version!, Date.parse(clock.nowIso())).status).toBe('proven');
  });

  it('a run that teaches something: obstacles carry the lesson, nothing was used', async () => {
    const { report } = await dispatch('wi-auth-e2-b3');
    expect(report.outcome).toBe('done');
    expect(report.runbooksUsed).toEqual([]);
    expect(report.obstacles.join(' ')).toMatch(/Domain and Path/);
  });

  it('a run that needed nothing', async () => {
    const { report } = await dispatch('wi-obs-e2-s3');
    expect(report).toMatchObject({ outcome: 'done', obstacles: [], runbooksUsed: [], selfReport: 'ok' });
    expect(report.summary).toMatch(/Error-budget dashboard per team/);
  });

  it('a failed run: the job, the report and the code all say so', async () => {
    const { jobId, report } = await dispatch('wi-inf-e1-b3');
    expect(report).toMatchObject({ outcome: 'failed', failureCode: 'needs_gpu_pool' });
    expect((await getJob(jobId))!.status).toBe('failed');
  });

  it('lane C: the logout run learned something, was debriefed, and its hand-written runbook is an open proposal marked demo data', async () => {
    const { jobId, report } = await dispatch('wi-auth-e2-b3');
    expect(report.learned).toMatch(/Domain and Path/);
    expect(report.debrief).toMatchObject({ state: 'filed', simulated: true, proposalKind: 'new', reason: null });
    const p = await runbookStore().getProposal(report.debrief!.proposalId!);
    expect(p).toMatchObject({
      kind: 'new', status: 'open', proposed_id: 'rb-logout-shim-cookie',
      source: { kind: 'run', run_ref: jobId, work_item_id: 'wi-auth-e2-b3' },
      // The run's repository (its frozen brief's), never the organisation.
      proposed_scope: { kind: 'repo', ref: 'connorhoehn/orgiq-auth-service' },
      debrief: { run_ref: jobId, answer_kind: 'new', simulated: true },
      proposed_frontmatter_keys: ['name', 'description', 'metadata'],
    });
    expect(p!.lint.filter((f) => f.severity === 'error')).toEqual([]);
    expect(p!.rationale).toContain(report.learned);
  });

  it('lane C: the cutover run followed its runbook and learned nothing; the dashboard run says why there was no debrief; the cold start failed', async () => {
    const used = (await dispatch('wi-auth-e2-s2')).report;
    expect(used.runbookAccounts?.[0]).toEqual({ id: 'rb-tenant-cutover', followed: 'yes', wrongStep: null, note: null });
    // W-10: every other runbook it was given is said to be not applicable, so none is left unsaid.
    for (const a of used.runbookAccounts?.slice(1) ?? []) expect(a).toEqual(expect.objectContaining({ followed: 'no', note: expect.stringMatching(/^Not applicable/) }));
    expect(used.debrief).toMatchObject({ state: 'skipped', reason: 'nothing-learned' });
    const dash = (await dispatch('wi-obs-e2-s3')).report;
    expect(dash.debrief).toMatchObject({ state: 'skipped', reason: 'nothing-learned' });
    expect(dash.debrief!.reasonText).toMatch(/nothing cost it time/);
    const cold = (await dispatch('wi-inf-e1-b3')).report;
    expect(cold.debrief).toMatchObject({ state: 'skipped', reason: 'not-successful' });
  });

  it('reports are listed for the work item and for the initiative; a run with no report is a 404', async () => {
    const { jobId } = await dispatch('wi-obs-e2-s3');
    const byItem = await request(app()).get('/api/work-items/wi-obs-e2-s3/run-reports');
    expect(byItem.body.reports.map((r: RunReport) => r.runRef)).toContain(jobId);
    const byInit = await request(app()).get('/api/initiatives/p-observability/run-reports');
    expect(byInit.body.reports.map((r: RunReport) => r.runRef)).toContain(jobId);
    // Another initiative lists only its own runs (its older queue runs, ledger A-9), never this one.
    const other = (await request(app()).get('/api/initiatives/p-zero-trust/run-reports')).body.reports as RunReport[];
    expect(other.map((r) => r.runRef)).not.toContain(jobId);
    expect(other.every((r) => r.initiativeId === 'p-zero-trust')).toBe(true);
    const none = await request(app()).get('/api/runs/job-nope/report');
    expect(none.status).toBe(404);
    expect(none.body.code).toBe('NO_REPORT');
  });
});

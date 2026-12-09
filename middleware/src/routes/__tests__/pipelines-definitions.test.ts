// The pipelines tenant's P2 routes:
// definitions, the runbook dry-run, runbooks, approvals, cancel and the
// configuration — each behind its Cedar action, over the registered fixtures
// dev:mock serves. The dry-run is followed end to end: enqueued on the
// EXISTING queue, closed by the queue's own completion path, and then the
// promotion to SKILL it unlocks.

jest.mock('../../lib/live-principal.js', () => ({
  ...jest.requireActual('../../lib/live-principal.js'),
  currentLiveSession: async (session: unknown) => session,
}));
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { policyStoreId: undefined, cognito: null }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] },
    { id: 'author', tenant: 'pipelines', label: 'Author', summary: '', capabilities: ['ViewPipelines', 'AuthorDefinition', 'RunPipeline'] },
    { id: 'operator', tenant: 'pipelines', label: 'Operator', summary: '', capabilities: ['ViewPipelines', 'RunPipeline', 'ApproveStep', 'CancelRun'] },
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: ['RunAssessmentAgent'] },
    { id: 'observer', tenant: 'assessment', label: 'Observer', summary: '', capabilities: [] },
    { id: 'pipeline-admin', tenant: 'pipelines', label: 'Pipeline Admin', summary: '', capabilities: ['ViewPipelines', 'RunPipeline', 'ApproveStep', 'CancelRun', 'ManagePipelineConfig', 'ManageUsers'] },
  ],
}));
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));

import express from 'express';
import request from '../../test-support/http.js';
import { pipelinesRouter } from '../pipelines.js';
import { requireTenant } from '../../lib/authz.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Role, type Session, type Tenant } from '../../lib/session.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { mockJobs } from '../../mock/agent-jobs.js';
import { claimJob, completeJob } from '../../providers/agent-jobs.js';
import { pipelineRunRecords } from '../../mock/pipeline-definitions.js';
import { setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';

// PL-1: Pipelines shows the tenants a viewer holds a grant in; these personas hold Work and Assessment.
// Work's org-leader stands in for a named decider, so the seeded question stays answerable here
// (the decider rule itself is pipelines-tenant-scope.test.ts).
const ALL_CONTEXT_GRANTS = { orgiq: ['org-leader'], assessment: ['assessor'] };

function appAs(session: Partial<Session>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { sub: 'u-test', iat: 0, grants: ALL_CONTEXT_GRANTS, ...session } as Session;
    next();
  });
  app.use('/api/pipelines', requireTenant('pipelines'), pipelinesRouter);
  app.use(errorHandler);
  return app;
}

const as = (role: Role, sub: string) => appAs({ role, tenant: 'pipelines' as Tenant, sub });
const ines = () => as('author', 'u-ines');
const kofi = () => as('operator', 'u-kofi');
const dara = () => as('pipeline-admin', 'u-dara');
const RUNBOOK = 'runbook:promo-aurora-cold-start';
const enc = encodeURIComponent;

afterEach(() => fixtureRegistry.resetAll('default'));

describe('GET /api/pipelines/definitions', () => {
  it('lists every producer as a definition, with run facts selected from the projection', async () => {
    const res = await request(kofi()).get('/api/pipelines/definitions');
    expect(res.status).toBe(200);
    const kinds = new Set((res.body.definitions as Array<{ kind: string }>).map((d) => d.kind));
    expect([...kinds].sort()).toEqual(['agent', 'assessment-command', 'bot', 'runbook']);
    expect(res.body.total).toBe(res.body.definitions.length);
    expect(res.body.defaultApproverRole).toBe('operator');
    const bot = (res.body.definitions as Array<{ kind: string; runCount: number; effectiveApproverRoles: string[] }>).find((d) => d.kind === 'bot' && d.runCount > 0);
    expect(bot).toBeDefined();
    expect(bot!.effectiveApproverRoles).toEqual(['operator']);
  });

  it('filters by kind', async () => {
    const res = await request(ines()).get('/api/pipelines/definitions?kind=assessment-command');
    expect(res.body.definitions).toHaveLength(11);
  });

  it('an outside tenant is refused at the mount', async () => {
    const res = await request(appAs({ role: 'sme', tenant: 'orgiq', sub: 'u-nora' })).get('/api/pipelines/definitions');
    expect(res.status).toBe(403);
  });

  it('the empty scenario empties the recorded versions without breaking the catalog', async () => {
    fixtureRegistry.resetAll('empty');
    const res = await request(kofi()).get('/api/pipelines/definitions');
    expect(res.status).toBe(200);
    expect((res.body.definitions as Array<{ recorded: boolean }>).some((d) => d.recorded)).toBe(false);
  });
});

describe('GET /api/pipelines/definitions/:id', () => {
  it('opens a bot definition with its triggers and recent runs', async () => {
    const list = await request(kofi()).get('/api/pipelines/definitions?kind=bot');
    const withRuns = (list.body.definitions as Array<{ id: string; runCount: number }>).find((d) => d.runCount > 0)!;
    const res = await request(kofi()).get(`/api/pipelines/definitions/${enc(withRuns.id)}`);
    expect(res.status).toBe(200);
    expect(res.body.definition.id).toBe(withRuns.id);
    expect(res.body.runs.length).toBeGreaterThan(0);
    for (const r of res.body.runs) expect(r.definitionId).toBe(withRuns.id);
    expect(res.body.runbook).toBeUndefined();
  });

  it('opens a runbook with its ordered steps and the rule-1 verdict', async () => {
    const res = await request(ines()).get(`/api/pipelines/definitions/${enc(RUNBOOK)}`);
    expect(res.status).toBe(200);
    expect(res.body.definition.steps.map((s: { id: string }) => s.id)).toEqual(['obs-aurora-1', 'obs-aurora-2', 'obs-aurora-3']);
    expect(res.body.runbook.promotionToSkill).toMatchObject({ ok: false });
    expect(res.body.runbook.promotionToSkill.reason).toMatch(/completed dry-run/);
  });

  it('404s an unknown definition', async () => {
    const res = await request(kofi()).get('/api/pipelines/definitions/bot%3Anope');
    expect(res.status).toBe(404);
  });
});

describe('PUT /api/pipelines/definitions/:id/approvers — AuthorDefinition', () => {
  it('an author records the approvers, one version up', async () => {
    const res = await request(ines()).put(`/api/pipelines/definitions/${enc(RUNBOOK)}/approvers`).send({ roles: ['pipeline-admin'] });
    expect(res.status).toBe(200);
    expect(res.body.definition).toMatchObject({ approverRoles: ['pipeline-admin'], version: 2, recorded: true });
    const again = await request(ines()).put(`/api/pipelines/definitions/${enc(RUNBOOK)}/approvers`).send({ roles: [] });
    expect(again.body.definition.version).toBe(3);
  });

  it('an operator cannot author (separation of duties)', async () => {
    const res = await request(kofi()).put(`/api/pipelines/definitions/${enc(RUNBOOK)}/approvers`).send({ roles: ['operator'] });
    expect(res.status).toBe(403);
  });

  it('400s a role that cannot approve', async () => {
    const res = await request(ines()).put(`/api/pipelines/definitions/${enc(RUNBOOK)}/approvers`).send({ roles: ['author'] });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/pipelines/definitions/:id/dry-run — RunPipeline, the existing queue', () => {
  it('enqueues a runbook:dry-run job, records a pending run, and the job completion marks it completed', async () => {
    const res = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    expect(res.status).toBe(202);
    const job = mockJobs.find((j) => j.id === res.body.jobId)!;
    expect(job).toMatchObject({ kind: 'runbook:dry-run', status: 'queued', createdBy: 'u-ines' });
    expect(job.payload).toMatchObject({ definitionId: RUNBOOK, definitionKind: 'runbook', requiresReview: false, pipelineRunId: `job:${job.id}` });
    expect(String(job.payload['prompt'])).toMatch(/DRY RUN/);
    expect(res.body.run).toMatchObject({ id: `job:${job.id}`, definitionId: RUNBOOK, status: 'pending', jobId: job.id });
    // The checks read as sentences a person can act on, not "run budget: none requested" (PL-3, PA-11).
    expect(res.body.brakes).toEqual(['No per-run budget was asked for', 'The runbook names no initiative, so no allocation or envelope applies']);

    // The projection files the job under the runbook's definition.
    const runs = await request(kofi()).get(`/api/pipelines/runs?definitionId=${enc(RUNBOOK)}`);
    expect(runs.body.runs.map((r: { id: string }) => r.id)).toContain(`job:${job.id}`);
    expect(runs.body.runs[0].context.kind).toBe('runbook');

    // A second dry-run while one is in flight is refused.
    const dup = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    expect(dup.status).toBe(409);

    // The queue's own completion path closes it.
    const claim = await claimJob(job.id, 'test-box', 'test-session');
    await completeJob(job.id, { claimToken: claim!.claimToken, status: 'done', result: { costUsd: 0.0341 } });
    await new Promise((r) => setImmediate(r));
    expect(pipelineRunRecords.rows().find((r) => r.id === `job:${job.id}`)?.status).toBe('completed');
    // The run's cost is read off the job it ran as, once the job reports one.
    const detail = await request(kofi()).get(`/api/pipelines/definitions/${enc(RUNBOOK)}`);
    expect(detail.body.dryRuns[0]).toMatchObject({ status: 'completed', costUsd: 0.0341 });

    const rb = await request(kofi()).get('/api/pipelines/runbooks');
    const mine = (rb.body.runbooks as Array<{ id: string; runbook: { lastDryRun: { id: string }; promotionToSkill: { ok: boolean } } }>).find((r) => r.id === RUNBOOK)!;
    expect(mine.runbook.lastDryRun.id).toBe(`job:${job.id}`);
    expect(mine.runbook.promotionToSkill.ok).toBe(true);
  });

  it('applies the per-run budget brake with its own confirm flag', async () => {
    const res = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({ budgetPerRunUsd: 0 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ gate: 'run-budget', confirmFlag: 'confirmOverRunBudget' });
    const ok = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({ budgetPerRunUsd: 0, confirmOverRunBudget: true });
    expect(ok.status).toBe(202);
  });

  it('refuses a definition that is not a runbook', async () => {
    const res = await request(ines()).post(`/api/pipelines/definitions/${enc('assessment:score-dimensions')}/dry-run`).send({});
    expect(res.status).toBe(409);
  });

  it('refuses a session without RunPipeline, and a bad budget', async () => {
    const outsider = await request(appAs({ role: 'member', tenant: 'orgiq', sub: 'u-theo' })).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    expect(outsider.status).toBe(403);
    const bad = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({ budgetPerRunUsd: -1 });
    expect(bad.status).toBe(400);
  });
});

describe('row 9 — a run record entering completed notifies its trigger and its approvers', () => {
  afterEach(() => setNotificationSink(null));
  it('completing the dry-run job sends one "finished" item each to u-ines (trigger) and the operator/pipeline-admin', async () => {
    const sent: Array<{ userId: string; input: NotificationInputLike }> = [];
    setNotificationSink({ notifyUser: async (userId, input) => { sent.push({ userId, input }); return {}; } });
    const res = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    const job = mockJobs.find((j) => j.id === res.body.jobId)!;
    const claim = await claimJob(job.id, 'test-box', 'test-session');
    await completeJob(job.id, { claimToken: claim!.claimToken, status: 'done', result: { costUsd: 0.01 } });
    for (let i = 0; i < 50 && sent.length < 2; i += 1) await new Promise((r) => setTimeout(r, 10));
    // The approvers told are those who may see the run (PL-1): Noor holds Work, the runbook's tenant; Kofi and
    // Dara hold a Pipelines role only and would open a run they cannot see. The trigger is told either way.
    expect(sent.map((x) => x.userId).sort()).toEqual(['u-ines', 'u-noor']);
    expect(sent[0]!.input).toMatchObject({
      type: 'system', payload: { tenant: 'pipelines', runId: `job:${job.id}`, status: 'completed' },
      action: { href: `/pipelines/runs/${enc(`job:${job.id}`)}` },
    });
    // A replayed event for the same status moves nothing and notifies nobody again.
    await completeJob(job.id, { claimToken: claim!.claimToken, status: 'done', result: { costUsd: 0.01 } }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toHaveLength(2);
  });
});

describe('GET /api/pipelines/runbooks', () => {
  it('names an unreadable pipeline_runs instead of reading it as "no dry-run"', async () => {
    const target = pipelineRunRecords as unknown as { rows: () => unknown[] };
    const original = target.rows;
    target.rows = () => { throw new Error('pipeline_runs unavailable: relation does not exist'); };
    try {
      const res = await request(kofi()).get('/api/pipelines/runbooks');
      expect(res.status).toBe(200);
      expect(res.body.unavailable).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'pipeline_runs' })]));
      const one = await request(kofi()).get(`/api/pipelines/definitions/${enc(RUNBOOK)}`);
      expect(one.body.unavailable[0].source).toBe('pipeline_runs');
    } finally {
      target.rows = original;
    }
  });

  it('lists the seeded rehearsal and leaves untested runbooks without a dry-run', async () => {
    const res = await request(ines()).get('/api/pipelines/runbooks');
    expect(res.status).toBe(200);
    expect(res.body.runbooks.length).toBeGreaterThan(0);
    expect(res.body.runbooks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'runbook:promo-arm64-fargate' }),
      expect.objectContaining({ id: RUNBOOK }),
    ]));
    for (const r of res.body.runbooks) {
      expect(r.kind).toBe('runbook');
      if (r.id === 'runbook:promo-arm64-fargate') {
        expect(r.runbook.lastDryRun).toMatchObject({ id: 'job:dry-quarantine-batch', definitionId: r.id,
          runKind: 'runbook:dry-run', status: 'completed', triggeredBy: 'u-ines' });
      } else expect(r.runbook.lastDryRun).toBeNull();
    }
  });
});

describe('approvals — ApproveStep, routed to the existing decision paths', () => {
  it('lists pending steps as pipeline.approval.requested, defaulting to operator', async () => {
    const res = await request(ines()).get('/api/pipelines/approvals');
    expect(res.status).toBe(200);
    const consult = (res.body.approvals as Array<{ id: string; type: string; requiredRoles: string[] }>).find((a) => a.id === 'consult:con-mock-1');
    expect(consult).toMatchObject({ type: 'pipeline.approval.requested', requiredRoles: ['operator'] });
  });

  it('a note past the consult\'s answer cap is a 400 and the consult still waits (sweep 12, U1)', async () => {
    const { CONSULT_ANSWER_MAX, getConsult } = await import('../../providers/lab.js');
    const res = await request(kofi()).post('/api/pipelines/approvals/consult%3Acon-mock-1/decide').send({ decision: 'approve', note: 'n'.repeat(CONSULT_ANSWER_MAX) });
    expect(res.status).toBe(400);
    expect((await getConsult('con-mock-1'))?.status).toBe('pending');
  });

  it('an operator approves a lab consult through the consult answer path', async () => {
    const res = await request(kofi()).post('/api/pipelines/approvals/consult%3Acon-mock-1/decide').send({ decision: 'approve', note: 'smallest first' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ decision: 'approve', outcome: 'answered' });
    const { getConsult } = await import('../../providers/lab.js');
    expect((await getConsult('con-mock-1'))?.answer).toBe('Approved — smallest first');
    // Decided once: it no longer waits.
    const again = await request(kofi()).post('/api/pipelines/approvals/consult%3Acon-mock-1/decide').send({ decision: 'reject' });
    expect(again.status).toBe(404);
  });

  it('an author cannot decide, and a bad decision is a 400', async () => {
    const author = await request(ines()).post('/api/pipelines/approvals/consult%3Acon-mock-1/decide').send({ decision: 'approve' });
    expect(author.status).toBe(403);
    const bad = await request(dara()).post('/api/pipelines/approvals/consult%3Acon-mock-1/decide').send({ decision: 'maybe' });
    expect(bad.status).toBe(400);
  });
});

describe('POST /api/pipelines/runs/:id/cancel — CancelRun', () => {
  it("an operator cancels a queued dry-run through the queue's cancel", async () => {
    const started = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    const runId = started.body.run.id as string;
    const byAuthor = await request(ines()).post(`/api/pipelines/runs/${enc(runId)}/cancel`).send({});
    expect(byAuthor.status).toBe(403);
    const res = await request(kofi()).post(`/api/pipelines/runs/${enc(runId)}/cancel`).send({});
    expect(res.status).toBe(200);
    expect(mockJobs.find((j) => j.id === started.body.jobId)?.status).toBe('cancelled');
    expect(pipelineRunRecords.rows().find((r) => r.id === runId)?.status).toBe('cancelled');
    const twice = await request(kofi()).post(`/api/pipelines/runs/${enc(runId)}/cancel`).send({});
    expect(twice.status).toBe(409);
  });

  it('404s an unknown run', async () => {
    const res = await request(kofi()).post('/api/pipelines/runs/job%3Anope/cancel').send({});
    expect(res.status).toBe(404);
  });
});

describe('PL-2 — re-run a failed or cancelled dry-run (RunPipeline)', () => {
  it('a cancelled dry-run starts again as a new run of the same workflow; a live one is refused', async () => {
    const started = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    const runId = started.body.run.id as string;
    const early = await request(ines()).post(`/api/pipelines/runs/${enc(runId)}/rerun`).send({});
    expect(early.status).toBe(409);
    expect(early.body.error).toMatch(/Only a failed or cancelled run/);
    await request(kofi()).post(`/api/pipelines/runs/${enc(runId)}/cancel`).send({});
    const again = await request(ines()).post(`/api/pipelines/runs/${enc(runId)}/rerun`).send({});
    expect(again.status).toBe(202);
    expect(again.body.rerunOf).toBe(runId);
    expect(again.body.run).toMatchObject({ definitionId: RUNBOOK, status: 'pending', triggeredBy: 'u-ines' });
    expect(again.body.run.id).not.toBe(runId);
  });

  it('a run of another kind answers where it is restarted', async () => {
    const runs = await request(kofi()).get('/api/pipelines/runs?status=failed');
    // An agent run that is not a queued job: Pipelines does not start it again.
    const other = (runs.body.runs as Array<{ id: string; context: { kind: string; table: string } }>).find((r) => r.context.kind === 'agent' && r.context.table !== 'agent_jobs');
    expect(other).toBeDefined();
    const res = await request(kofi()).post(`/api/pipelines/runs/${enc(other!.id)}/rerun`).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/started again|run again/);
  });
});

describe('PA-26, PL-2 — a cancelled assessment command, and its re-run through the launch', () => {
  async function runningCommand(): Promise<{ id: string; sourceId: string }> {
    const { launchRun } = await import('../../providers/assessment.js');
    const out = await launchRun('score-dimensions', {}, 'TEAM-PL2-RERUN', 'u-kofi');
    if (!out.ok) throw new Error(out.reason);
    return { id: `assessment-run:${out.run_id}`, sourceId: out.run_id };
  }

  it('cancelling a running command records it as cancelled, by name, never as failed', async () => {
    const { id } = await runningCommand();
    const res = await request(appAs({ role: 'operator', tenant: 'pipelines' as Tenant, sub: 'u-kofi', name: 'Kofi Mensah' })).post(`/api/pipelines/runs/${enc(id)}/cancel`).send({});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    const run = await request(kofi()).get(`/api/pipelines/runs/${enc(id)}`);
    expect(run.body.run ?? run.body).toMatchObject({ status: 'cancelled', context: { cancelledBy: 'Kofi Mensah', error: null } });
    const twice = await request(kofi()).post(`/api/pipelines/runs/${enc(id)}/cancel`).send({});
    expect(twice.status).toBe(409);
    expect(twice.body.error).toMatch(/Only a running command can be cancelled/);
  });

  it('a cancelled command is launched again as the person, in Assessment; no Assessment role that runs commands is a 403', async () => {
    const { id } = await runningCommand();
    await request(kofi()).post(`/api/pipelines/runs/${enc(id)}/cancel`).send({});
    const noGrant = await request(appAs({ role: 'operator', tenant: 'pipelines' as Tenant, sub: 'u-kofi', grants: { orgiq: ['org-leader'] } })).post(`/api/pipelines/runs/${enc(id)}/rerun`).send({});
    expect(noGrant.status).toBe(404);
    const noAction = await request(appAs({ role: 'operator', tenant: 'pipelines' as Tenant, sub: 'u-kofi', grants: { assessment: ['observer'] } })).post(`/api/pipelines/runs/${enc(id)}/rerun`).send({});
    expect(noAction.status).toBe(403);
    expect(noAction.body.code).toBe('NO_SOURCE_AUTHORITY');
    const res = await request(kofi()).post(`/api/pipelines/runs/${enc(id)}/rerun`).send({});
    expect(res.status).toBe(202);
    expect(res.body.rerunOf).toBe(id);
    expect(res.body.run.id).toMatch(/^assessment-run:/);
    const fresh = await request(kofi()).get(`/api/pipelines/runs/${enc(res.body.run.id)}`);
    expect((fresh.body.run ?? fresh.body).status).toBe('running');
  });
});

describe('PA-27 — a rejection needs a reason, and every decision is listed', () => {
  it('reject with no note is a 400 and the step still waits; with one it is listed as decided', async () => {
    const bare = await request(kofi()).post('/api/pipelines/approvals/consult%3Acon-mock-1/decide').send({ decision: 'reject', note: '  ' });
    expect(bare.status).toBe(400);
    expect(bare.body.error).toMatch(/needs a reason/);
    const res = await request(kofi()).post('/api/pipelines/approvals/consult%3Acon-mock-1/decide').send({ decision: 'reject', note: 'split it into two changes' });
    expect(res.status).toBe(200);
    const listed = await request(ines()).get('/api/pipelines/decisions');
    expect(listed.status).toBe(200);
    expect(listed.body.decisions[0]).toMatchObject({ approvalId: 'consult:con-mock-1', decision: 'reject', note: 'split it into two changes', decidedBy: 'u-kofi' });
    const scoped = await request(appAs({ role: 'operator', tenant: 'pipelines' as Tenant, sub: 'u-kofi', grants: { assessment: ['assessor'] } })).get('/api/pipelines/decisions');
    expect(scoped.body.decisions).toEqual([]);
  });
});

describe('PL-2 — promote a workflow on its passed dry-run (ApproveStep)', () => {
  it('refuses with no completed dry-run, refuses the author, and an operator promotes after one passes', async () => {
    const before = await request(kofi()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/promote`).send({});
    expect(before.status).toBe(409);
    const started = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    const claim = await claimJob(started.body.jobId, 'test-box', 'test-session');
    await completeJob(started.body.jobId, { claimToken: claim!.claimToken, status: 'done', result: {} });
    await new Promise((r) => setImmediate(r));
    const byAuthor = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/promote`).send({});
    expect(byAuthor.status).toBe(403);
    const res = await request(kofi()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/promote`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ definitionId: RUNBOOK, runId: started.body.run.id, promotedBy: 'u-kofi' });
    const detail = await request(kofi()).get(`/api/pipelines/definitions/${enc(RUNBOOK)}`);
    expect(detail.body.runbook).toMatchObject({ candidateStatus: 'promoted' });
    expect(detail.body.runbook.promotedAt).toBeTruthy();
    const twice = await request(kofi()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/promote`).send({});
    expect(twice.status).toBe(409);
  });

  it('whoever recorded the workflow\'s version is refused even when their role may approve (audit B-5)', async () => {
    const admin = () => appAs({ role: 'admin' as Role, tenant: 'pipelines' as Tenant, sub: 'u-admin' });
    const recorded = await request(admin()).put(`/api/pipelines/definitions/${enc(RUNBOOK)}/approvers`).send({ roles: ['operator'] });
    expect(recorded.status).toBe(200);
    const started = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    const claim = await claimJob(started.body.jobId, 'test-box', 'test-session');
    await completeJob(started.body.jobId, { claimToken: claim!.claimToken, status: 'done', result: {} });
    await new Promise((r) => setImmediate(r));
    const own = await request(admin()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/promote`).send({});
    expect(own.status).toBe(403);
    expect(own.body.error).toMatch(/someone else promotes it/);
    expect((await request(kofi()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/promote`).send({})).status).toBe(200);
  });
});

describe('cancel notifications never reach the canceller', () => {
  const tick = () => new Promise((r) => setTimeout(r, 25));
  let got: Array<{ userId: string; title: string }>;
  beforeEach(() => {
    got = [];
    setNotificationSink({ notifyUser: async (userId, input) => { got.push({ userId, title: input.title }); return {}; } });
  });
  afterEach(() => setNotificationSink(null));

  it('the cancel route (job-event path) tells the trigger, not the canceller', async () => {
    const started = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    const runId = started.body.run.id as string;
    got.length = 0;
    expect((await request(kofi()).post(`/api/pipelines/runs/${enc(runId)}/cancel`).send({})).status).toBe(200);
    await tick();
    const who = got.filter((n) => /cancelled/.test(n.title)).map((n) => n.userId);
    expect(who).toContain('u-ines');
    expect(who).not.toContain('u-kofi');
  });

  it('the canceller is excluded when they triggered the run themselves', async () => {
    const started = await request(kofi()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    const runId = started.body.run.id as string;
    got.length = 0;
    await request(kofi()).post(`/api/pipelines/runs/${enc(runId)}/cancel`).send({});
    await tick();
    expect(got.filter((n) => /cancelled/.test(n.title)).map((n) => n.userId)).not.toContain('u-kofi');
  });

  it('a cancel with no known actor (a bare job event) still notifies the trigger', async () => {
    const started = await request(ines()).post(`/api/pipelines/definitions/${enc(RUNBOOK)}/dry-run`).send({});
    got.length = 0;
    const { cancelJob } = await import('../../providers/agent-jobs.js');
    await cancelJob(started.body.jobId as string);
    await tick();
    expect(got.filter((n) => /cancelled/.test(n.title)).map((n) => n.userId)).toContain('u-ines');
  });
});

describe('configuration — ManagePipelineConfig', () => {
  it('every role reads it; only a pipeline admin changes the default approver', async () => {
    const read = await request(ines()).get('/api/pipelines/configuration');
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ defaultApproverRole: 'operator', approverRoleOptions: ['operator', 'pipeline-admin'] });
    const byOperator = await request(kofi()).put('/api/pipelines/configuration').send({ defaultApproverRole: 'pipeline-admin' });
    expect(byOperator.status).toBe(403);
    const bad = await request(dara()).put('/api/pipelines/configuration').send({ defaultApproverRole: 'author' });
    expect(bad.status).toBe(400);
    const ok = await request(dara()).put('/api/pipelines/configuration').send({ defaultApproverRole: 'pipeline-admin' });
    expect(ok.status).toBe(200);
    const approvals = await request(kofi()).get('/api/pipelines/approvals');
    for (const a of approvals.body.approvals) if (a.rolesDefaulted) expect(a.requiredRoles).toEqual(['pipeline-admin']);
  });
});

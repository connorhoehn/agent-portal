// /api/pipelines — the pipelines tenant's API
//
// Mounted in index.ts as `app.use('/api/pipelines', requireTenant('pipelines'), …)`
// — at the mount, since the tenant has no machine callback of its own. Reads
// are gated on `ViewPipelines`, which every pipelines role holds.
//
// `GET /summary` makes the mount real. The run projection's routes (`/runs`,
// `/runs/:id`, `/runs/:id/steps`, `/runs/:id/events`, `/artifacts`) read
// lib/pipeline-runs.ts over providers/pipeline-runs.ts — every tenant's runs,
// filterable by `contextTenant`. The same handlers serve the context-filtered
// façades (`/api/runs` for orgiq in routes/runs.ts, `/api/assessment/pipeline-runs`
// in routes/assessment.ts) through `runReadHandlers`.
//
// P2 — definitions, runbooks, approvals (rule 1 of design §5.2). The catalog
// is DERIVED from what exists (lib/pipeline-definitions.ts over
// providers/pipeline-definitions.ts): every bot, assessment command, runbook
// candidate and agent is one definition. Gates, per the goal doc's Cedar
// table: reads `ViewPipelines`; recording a definition's approvers
// `AuthorDefinition`; a runbook dry-run `RunPipeline` (it rides the existing
// queue behind dispatch-work's money brakes); an approval decision
// `ApproveStep` (routed to the gate's own decision path — no second approval
// store); cancelling a run `CancelRun`; the tenant configuration
// `ManagePipelineConfig`. PL-2: re-running a failed or cancelled workflow
// dry-run `RunPipeline` (`POST /runs/:id/rerun`; other kinds answer where they
// restart), and promoting a workflow on its passed dry-run `ApproveStep`
// (`POST /definitions/:id/promote`).

import { Router, type Request, type Response } from 'express';
import { asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { initSSE, writeSSE, endSSE } from '../lib/sse.js';
import { dispatcherEvents } from '../lib/job-dispatcher.js';
import { subscribe as subscribeBox } from '../lib/devbox-fleet.js';
import {
  filterRuns, runEvents, type ContextTenant, type PipelineEvent, type PipelineEventName, type Run,
} from '../lib/pipeline-runs.js';
import { loadProjection } from '../providers/pipeline-runs.js';
import { userNameFor } from '../lib/user-names.js';
import { pipelineDecksRouter } from './pipeline-decks.js';
import { pipelinesWorkGraphRouter } from './pipelines-work-graph.js';
import { notifyPipelinesWorkGraphChanged } from '../lib/work-graph/live.js';
import { requireAction } from '../lib/authz.js';
import { inPipelinesScope, livePipelinesSession, pipelinesScope, pipelinesScopeFor, pipelinesScopeNames, type PipelinesScope } from '../lib/pipelines-scope.js';
import { ROLES_BY_TENANT } from '../lib/session.js';
import { tenantMembers, type TenantSummary } from '../lib/tenant-summary.js';
import { pipelinesSurfaceCounts, pipelinesSurfaces } from '../mock/pipelines.js';
import {
  APPROVER_ROLE_OPTIONS, effectiveApproverRoles, validApproverRoles, candidateIdOf,
  type Definition, type PipelineRunRecord,
} from '../lib/pipeline-definitions.js';
import {
  loadDefinitions, listRunRecords, recordApproverRoles, startDryRun, listApprovals, decideApproval,
  cancelRun, getPipelinesConfig, setDefaultApproverRole, watchPipelineRuns, rerunRun, promoteRunbook, listDecisions,
} from '../providers/pipeline-definitions.js';
import { decideDryRunGate } from '../providers/promotions.js';
import { checkWorkflowOperation, currentDryRuns, mapWorkflowInstruction, pickContextTenant, workflowLine } from '../lib/pipelines-authoring.js';
import { createWorkflow, editWorkflow } from '../providers/pipeline-workflows.js';

import { readPipelineQueues } from '../lib/pipeline-queues.js';
import { agentJobRerunRefusal, rerunAtSource, rerunsAtSource } from '../lib/pipelines-rerun.js';
import { noteSearchWrite } from '../lib/search-index/writes.js';
import { agentWorkQueueRow } from '../lib/pipeline-queue-defs.js';

export const pipelinesRouter = Router();

pipelinesRouter.get('/queues', requireAction('ViewPipelines'), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const inView = await pipelinesScope(req);
  const read = await readPipelineQueues();
  // The agent work queue is the job rows, counted: it sits beside the transport queues.
  // Agent jobs are Work's, so they are counted only for a viewer with Work in view (PL-1).
  let jobs: Array<{ status: string }> = [];
  if (inPipelinesScope(inView, 'orgiq')) {
    try { jobs = await (await import('../providers/agent-jobs.js')).listJobs({ limit: 200 }); } catch { /* the transport queues still answer */ }
  }
  res.json({ ...read, queues: [agentWorkQueueRow(jobs), ...read.queues] });
}));

pipelinesRouter.get('/summary', requireAction('ViewPipelines'), asyncHandler(async (req, res) => {
  const body: TenantSummary = {
    tenant: 'pipelines',
    members: await tenantMembers('pipelines', ROLES_BY_TENANT.pipelines),
    surfaces: pipelinesSurfaceCounts(pipelinesSurfaces.rows()),
  };
  res.json({ ...body, inView: inViewBody(await pipelinesScope(req)) });
}));

// ─── Runs (the projection) ──────────────────────────────────────────────────

/**
 * A live `/api/work/events` frame, renamed into event-catalog. The dispatcher
 * emits `claimed | running | awaiting_review | done | failed` per job; each is
 * the step or run transition below. Nothing else is invented.
 */
const LIVE_JOB_EVENT: Record<string, { type: PipelineEventName; stepId?: string }> = {
  claimed: { type: 'pipeline:step:completed', stepId: 'claim' },
  running: { type: 'pipeline:step:started', stepId: 'execute' },
  awaiting_review: { type: 'pipeline.approval.requested', stepId: 'review' },
  done: { type: 'pipeline:run:completed' },
  failed: { type: 'pipeline:run:failed' },
};

const intParam = (v: unknown, fallback: number, max: number): number => {
  const n = typeof v === 'string' ? parseInt(v, 10) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : fallback;
};
const strParam = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** What the page names as in view: "Showing Work and Assessment, where you hold a role". */
export function inViewBody(scope: PipelinesScope): { all: boolean; tenants: string[]; names: string[] } {
  return { all: scope.all, tenants: [...scope.tenants], names: pipelinesScopeNames(scope) };
}

/**
 * The read handlers, scoped. `contextTenant` set = a façade: only runs whose
 * `context.tenant` matches exist for it (a foreign id is a 404, not a 403 —
 * the façade does not confirm another tenant's ids). Unset = the pipelines
 * tenant's own view, which records every tenant's runs.
 */
/**
 * A bare run reference (what a run report and /iq/runs/:id carry) names one run whatever its source: a queue
 * job is `job:<ref>`, a governed project run `project-run:<ref>`. Ledger W-2: the portal guessed `job:` and every
 * governed run's page read 404. The queue job wins when two sources share a ref, since that is the one Retry acts on.
 */
const BARE_REF_ORDER = ['job', 'project-run'];
function byBareRef(runs: readonly Run[], ref: string): Run | undefined {
  if (!ref) return undefined;
  const hits = runs.filter((r) => r.id.slice(r.id.indexOf(':') + 1) === ref && r.id.includes(':'));
  const rank = (r: Run): number => { const i = BARE_REF_ORDER.indexOf(r.id.slice(0, r.id.indexOf(':'))); return i < 0 ? BARE_REF_ORDER.length : i; };
  return hits.sort((a, b) => rank(a) - rank(b))[0];
}

export function runReadHandlers(scope: { contextTenant?: ContextTenant; viewer?: boolean } = {}) {
  /**
   * `viewer`: the Pipelines tenant's own view, narrowed to the tenants the
   * viewer holds a grant in (lib/pipelines-scope.ts, ledger PL-1). A run
   * outside it answers 404 like an unknown id.
   */
  async function visibility(req: Request): Promise<{ visible: (r: Run) => boolean; inView: PipelinesScope | null }> {
    const inView = scope.viewer ? await pipelinesScope(req) : null;
    const visible = (r: Run): boolean => (!scope.contextTenant || r.context.tenant === scope.contextTenant)
      && (!inView || inPipelinesScope(inView, r.context.tenant));
    return { visible, inView };
  }

  async function findRun(req: Request) {
    const id = String(req.params['id'] ?? '');
    const { visible } = await visibility(req);
    const p = await loadProjection();
    const run = p.runs.find((r) => r.id === id && visible(r)) ?? (id.includes(':') ? undefined : byBareRef(p.runs.filter(visible), id));
    if (!run) throw new NotFoundError('No run ' + id);
    return { p, run };
  }

  return {
    list: asyncHandler(async (req: Request, res: Response) => {
      const { visible, inView } = await visibility(req);
      const p = await loadProjection();
      const filtered = filterRuns(p.runs.filter(visible), {
        status: strParam(req.query['status']),
        kind: strParam(req.query['kind']),
        contextTenant: scope.contextTenant ?? strParam(req.query['contextTenant']),
        botId: strParam(req.query['botId']),
        definitionId: strParam(req.query['definitionId']),
      });
      const limit = intParam(req.query['limit'], 50, 200) || 50;
      const offset = intParam(req.query['offset'], 0, Number.MAX_SAFE_INTEGER);
      // total is the filtered set before paging — a count, not a page length.
      // `unlinked`: agent traces with no AG-UI run id (P1) — counted, not dropped.
      // A tenant façade counts only its own tenant's unlinked traces (lane E).
      const unlinked = scope.contextTenant ? { invocation_traces: p.unlinkedByTenant?.[scope.contextTenant] ?? 0 }
        : inView && !inView.all ? { invocation_traces: inView.tenants.reduce((n, t) => n + (p.unlinkedByTenant?.[t] ?? 0), 0) }
          : p.unlinked;
      res.json({
        runs: filtered.slice(offset, offset + limit), total: filtered.length, limit, offset, unavailable: p.unavailable, unlinked,
        ...(inView ? { inView: inViewBody(inView) } : {}),
      });
    }),
    one: asyncHandler(async (req: Request, res: Response) => {
      const { p, run } = await findRun(req);
      // AU-1: a failed agent job's Re-run is offered only to those the Retry would accept; the rest read why.
      const rerunRefusal = await agentJobRerunRefusal(run, await livePipelinesSession(req).catch(() => null));
      res.json({ run, artifacts: p.artifacts.filter((a) => a.runId === run.id), rerunRefusal });
    }),
    steps: asyncHandler(async (req: Request, res: Response) => {
      const { p, run } = await findRun(req);
      res.json({ runId: run.id, steps: p.steps.get(run.id) ?? [] });
    }),
    artifacts: asyncHandler(async (req: Request, res: Response) => {
      const { visible, inView } = await visibility(req);
      const p = await loadProjection();
      const runsById = new Map(p.runs.filter(visible).map((r) => [r.id, r]));
      const kind = strParam(req.query['kind']);
      const rows = p.artifacts
        // An artifact no run owns has no tenant context; only an unscoped view (the cross-tenant admin's) shows it.
        .filter((a) => (a.runId ? runsById.has(a.runId) : !scope.contextTenant && (!inView || inView.all)))
        .filter((a) => !kind || a.kind === kind)
        .map((a) => ({ ...a, runTitle: a.runId ? runsById.get(a.runId)?.context.title ?? null : null, runStatus: a.runId ? runsById.get(a.runId)?.status ?? null : null, contextTenant: a.runId ? runsById.get(a.runId)?.context.tenant ?? null : null }));
      const limit = intParam(req.query['limit'], 100, 500) || 100;
      const offset = intParam(req.query['offset'], 0, Number.MAX_SAFE_INTEGER);
      res.json({ artifacts: rows.slice(offset, offset + limit), total: rows.length, limit, offset, unavailable: p.unavailable });
    }),
    /**
     * text/event-stream. Replays the run's recorded history as event-catalog
     * frames (pipeline:run:*, pipeline:step:*, pipeline.approval.*), then
     * folds in live frames: the dispatcher's /api/work/events feed for this
     * run's job, and the box tail (lib/devbox-fleet.ts) of the computer it
     * ran on, as pipeline:step:heartbeat on the execute step.
     */
    events: asyncHandler(async (req: Request, res: Response) => {
      const { p, run } = await findRun(req);
      initSSE(res);
      let seq = 0;
      const send = (frame: PipelineEvent & Record<string, unknown>) => writeSSE(res, frame, ++seq);
      for (const ev of runEvents(run, p.steps.get(run.id) ?? [])) send({ ...ev, replay: true });

      const jobId = run.context.table === 'agent_jobs' ? run.context.id : null;
      const onJob = (raw: unknown) => {
        const ev = raw as { kind?: string; jobId?: string; ts?: string };
        if (!jobId || ev.jobId !== jobId || !ev.kind) return;
        const mapped = LIVE_JOB_EVENT[ev.kind];
        if (mapped) send({ type: mapped.type, runId: run.id, ...(mapped.stepId ? { stepId: mapped.stepId } : {}), at: ev.ts ?? null, status: ev.kind });
      };
      dispatcherEvents.on('job', onJob);
      const boxId = run.context.boxId;
      const unsubscribeBox = boxId
        ? subscribeBox(boxId, (ev) => send({ type: 'pipeline:step:heartbeat', runId: run.id, stepId: 'execute', at: new Date().toISOString(), detail: String(ev['type'] ?? 'event') }))
        : null;
      req.on('close', () => {
        dispatcherEvents.off('job', onJob);
        unsubscribeBox?.();
        endSSE(res);
      });
    }),
  };
}

const view = requireAction('ViewPipelines');
const runs = runReadHandlers({ viewer: true });

pipelinesRouter.get('/runs', view, runs.list);
pipelinesRouter.get('/runs/:id', view, runs.one);
pipelinesRouter.get('/runs/:id/steps', view, runs.steps);
pipelinesRouter.get('/runs/:id/events', view, runs.events);
pipelinesRouter.get('/artifacts', view, runs.artifacts);
// The activity graph: same assembly and stream as orgiq's.
pipelinesRouter.use('/work-graph', pipelinesWorkGraphRouter);
// Run report decks (slice 3 of).
pipelinesRouter.use(pipelineDecksRouter);

// ─── Definitions (P2) ───────────────────────────────────────────────────────

// A dry-run's record moves when its job does (the queue's completion path).
watchPipelineRuns();

interface RunDigest { id: string; status: string; startedAt: string | null }

/** Per-definition run facts, SELECTED from the projection per read — never stored. */
function runFacts(runs: readonly Run[]): Map<string, { runCount: number; lastRun: RunDigest | null }> {
  const out = new Map<string, { runCount: number; lastRun: RunDigest | null }>();
  for (const r of runs) {
    const f = out.get(r.definitionId) ?? { runCount: 0, lastRun: null };
    f.runCount += 1;
    if (!f.lastRun || (r.startedAt ?? '') > (f.lastRun.startedAt ?? '')) f.lastRun = { id: r.id, status: r.status, startedAt: r.startedAt };
    out.set(r.definitionId, f);
  }
  return out;
}

function withFacts(d: Definition, facts: ReturnType<typeof runFacts>, defaultRole: string) {
  const f = facts.get(d.id) ?? { runCount: 0, lastRun: null };
  const approvers = effectiveApproverRoles(d, defaultRole);
  return { ...d, runCount: f.runCount, lastRun: f.lastRun, effectiveApproverRoles: approvers.roles, approversDefaulted: approvers.defaulted };
}

/** A runbook definition's candidate status and what its dry-runs say. */
function runbookState(d: Definition, records: readonly PipelineRunRecord[]) {
  const mine = records.filter((r) => r.definitionId === d.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const lastDryRun = mine[0] ?? null;
  // PL-2: a dry-run started before the workflow's last edit judged the old steps.
  const current = currentDryRuns(mine, d.meta['editedAt']);
  const completed = current.find((r) => r.status === 'completed') ?? null;
  const judged = completed ?? current[0] ?? null;
  const candidateId = candidateIdOf(d.id) ?? d.source.id;
  const gate = decideDryRunGate({ id: candidateId }, judged ? { runId: judged.id, definitionId: judged.definitionId, status: judged.status } : null);
  return {
    candidateId,
    proposedKind: d.meta['proposedKind'] ?? null,
    candidateStatus: d.meta['candidateStatus'] ?? null,
    dryRunRunId: d.meta['dryRunRunId'] ?? null,
    lastDryRun,
    dryRunCount: mine.length,
    // What rule 1 says right now about RUNBOOK → SKILL, human approval aside.
    promotionToSkill: gate.ok ? { ok: true as const, runId: judged!.id }
      : { ok: false as const, reason: !judged && mine.length > 0 ? `it changed after its last dry-run, so version ${d.version} needs a dry-run of its own` : gate.reason },
    // Who promoted it in Pipelines, and when (PL-2): null for a seeded promotion or none yet.
    promotedByName: typeof d.meta['promotedBy'] === 'string' ? userNameFor(String(d.meta['promotedBy'])) ?? null : null,
    promotedAt: typeof d.meta['promotedAt'] === 'string' ? String(d.meta['promotedAt']) : null,
    // PL-2: a workflow written in Pipelines — who wrote it, and who last changed it.
    authored: d.meta['authored'] === true,
    authoredByName: d.meta['authored'] === true && d.owner ? userNameFor(d.owner) ?? null : null,
    editedByName: typeof d.meta['editedBy'] === 'string' ? userNameFor(String(d.meta['editedBy'])) ?? null : null,
    editedAt: typeof d.meta['editedAt'] === 'string' ? String(d.meta['editedAt']) : null,
    dryRunsBeforeEdit: mine.length - current.length,
  };
}

// The definitions the signed-in author owns or last edited are GET /api/me/groups?kind=pipeline (lib/mine.ts), not a ?scope here.
/** The definitions and runs of the tenants in the viewer's view (PL-1). */
async function scopedCatalog(req: Request) {
  const inView = await pipelinesScope(req);
  const [{ definitions, unavailable }, projection, cfg] = await Promise.all([loadDefinitions(), loadProjection(), getPipelinesConfig()]);
  return {
    inView, unavailable, cfg,
    definitions: definitions.filter((d) => inPipelinesScope(inView, d.contextTenant)),
    runs: projection.runs.filter((r) => inPipelinesScope(inView, r.context.tenant)),
  };
}

/** A definition the viewer may see, or the 404 an unknown id gets. */
async function scopedDefinition(req: Request, id: string): Promise<Definition> {
  const inView = await pipelinesScope(req);
  const def = (await loadDefinitions()).definitions.find((d) => d.id === id);
  if (!def || !inPipelinesScope(inView, def.contextTenant)) throw new NotFoundError('No definition ' + id);
  return def;
}

pipelinesRouter.get('/definitions', view, asyncHandler(async (req, res) => {
  const { definitions, unavailable, cfg, runs: visibleRuns } = await scopedCatalog(req);
  const kind = strParam(req.query['kind']);
  const facts = runFacts(visibleRuns);
  const rows = definitions.filter((d) => !kind || d.kind === kind).map((d) => withFacts(d, facts, cfg.defaultApproverRole));
  res.json({ definitions: rows, total: rows.length, unavailable, defaultApproverRole: cfg.defaultApproverRole });
}));

pipelinesRouter.get('/definitions/:id', view, asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const { definitions, cfg, runs: visibleRuns } = await scopedCatalog(req);
  const def = definitions.find((d) => d.id === id);
  if (!def) throw new NotFoundError('No definition ' + id);
  const runs = filterRuns(visibleRuns, { definitionId: id })
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
  const unavailable: Array<{ source: string; error: string }> = [];
  const records = def.kind === 'runbook' ? await readRecords(unavailable, id) : [];
  res.json({
    unavailable,
    definition: withFacts(def, runFacts(runs), cfg.defaultApproverRole),
    runs: runs.slice(0, 20),
    // The person who started each dry-run, by name (never a raw user id on the page).
    dryRuns: records.map((r) => ({ ...r, triggeredByName: r.triggeredBy ? userNameFor(r.triggeredBy) ?? null : null })),
    ...(def.kind === 'runbook' ? { runbook: runbookState(def, records) } : {}),
    approverRoleOptions: APPROVER_ROLE_OPTIONS,
  });
}));

// Record who approves this definition's steps — an author's version, one up.
pipelinesRouter.put('/definitions/:id/approvers', requireAction('AuthorDefinition'), asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const roles = validApproverRoles((req.body ?? {})['roles']);
  if (!roles) throw new ValidationError(`roles must be a list of ${APPROVER_ROLE_OPTIONS.join(' | ')} (empty = the tenant default)`);
  const def = await scopedDefinition(req, id);
  const stored = await recordApproverRoles(def, roles, req.session?.sub ?? null);
  res.json({ definition: { ...def, version: stored.version, approverRoles: stored.approverRoles, recorded: true } });
}));

// A runbook dry-run: a governed run through the EXISTING queue, behind
// dispatch-work's brakes (each 409 names its gate and its confirm flag).
pipelinesRouter.post('/definitions/:id/dry-run', requireAction('RunPipeline'), asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as {
    model?: unknown; budgetPerRunUsd?: unknown;
    confirmOverRunBudget?: unknown; confirmOverAllocation?: unknown; confirmOverEnvelope?: unknown;
  };
  if (body.model !== undefined && typeof body.model !== 'string') throw new ValidationError('model must be a string');
  let budgetPerRunUsd: number | null = null;
  if (body.budgetPerRunUsd !== undefined && body.budgetPerRunUsd !== null) {
    if (typeof body.budgetPerRunUsd !== 'number' || !Number.isFinite(body.budgetPerRunUsd) || body.budgetPerRunUsd < 0) {
      throw new ValidationError('budgetPerRunUsd must be a non-negative number');
    }
    budgetPerRunUsd = body.budgetPerRunUsd;
  }
  // A definition outside the viewer's tenants is not there for them (PL-1).
  await scopedDefinition(req, String(req.params['id'] ?? ''));
  const out = await startDryRun({
    definitionId: String(req.params['id'] ?? ''),
    sub: req.session?.sub,
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    budgetPerRunUsd,
    confirm: {
      runBudget: body.confirmOverRunBudget === true,
      allocation: body.confirmOverAllocation === true,
      envelope: body.confirmOverEnvelope === true,
    },
  });
  if (!out.ok) { res.status(out.status).json(out.body); return; }
  res.status(202).json({ run: out.run, jobId: out.jobId, estimate: out.estimate, brakes: out.brakes });
}));

// Promote a workflow to a skill on its passed dry-run (PL-2). ApproveStep: the
// operator or pipeline admin decides it; the author who wrote the workflow is
// forbidden ApproveStep by the separation of duties, so cannot promote their own.
pipelinesRouter.post('/definitions/:id/promote', requireAction('ApproveStep'), asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '');
  const out = await promoteRunbook(id, { sub: req.session?.sub, scope: await pipelinesScope(req) });
  if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
  res.json({ ...out, promotedByName: userNameFor(out.promotedBy) ?? null });
}));

// ─── Writing a workflow (PL-2) ───────────────────────────────────────────────

// POST /workflows/proposal { instruction, definitionId? } — the Workflows
// composer's short instruction, mapped to ONE operation said in a plain line
// (lib/pipelines-authoring.ts). Nothing is written until the author applies it.
// AuthorDefinition: an author writes; an operator runs, decides and promotes.
pipelinesRouter.post('/workflows/proposal', requireAction('AuthorDefinition'), asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { instruction?: unknown; definitionId?: unknown };
  const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
  if (!instruction) throw new ValidationError('instruction is required');
  const target = typeof body.definitionId === 'string' && body.definitionId ? await scopedWorkflow(req, body.definitionId) : null;
  const mapped = mapWorkflowInstruction(instruction, target ? { title: target.title, steps: target.steps.map((s) => s.label), status: String(target.meta['candidateStatus'] ?? '') } : null);
  if ('note' in mapped) { res.json({ operations: [], note: mapped.note }); return; }
  if (mapped.op.action === 'workflow.create') {
    const where = pickContextTenant((mapped.op.args['contextTenant'] as ContextTenant | undefined) ?? null, (await pipelinesScope(req)).tenants, (await pipelinesScope(req)).all);
    if (!where.ok) { res.json({ operations: [], note: `That cannot be written: ${where.error}. Nothing was changed.` }); return; }
    mapped.op.args['contextTenant'] = where.value;
  } else if (target && target.meta['authored'] !== true) {
    res.json({ operations: [], note: `${target.title} was learned in Work's Runbooks, so it is changed there, not here. Nothing was changed.` });
    return;
  }
  res.json({ operations: [{ ...mapped.op, line: workflowLine(mapped.op, target ? { title: target.title, steps: target.steps.map((s) => s.label) } : null) }] });
}));

// POST /workflows/apply { operations: [one], definitionId? } — the author applies
// what was proposed. The operation is checked again here (it may not be the one
// proposed), and the tenant it runs in must be one the author holds.
pipelinesRouter.post('/workflows/apply', requireAction('AuthorDefinition'), asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { operations?: unknown; definitionId?: unknown };
  if (!Array.isArray(body.operations) || body.operations.length !== 1) throw new ValidationError('operations must hold exactly one action');
  const checked = checkWorkflowOperation(body.operations[0]);
  if (!checked.ok) throw new ValidationError(checked.error);
  const op = checked.value;
  const sub = req.session?.sub ?? null;
  if (op.action === 'workflow.create') {
    const scope = await pipelinesScope(req);
    const where = pickContextTenant((op.args['contextTenant'] as ContextTenant | undefined) ?? null, scope.tenants, scope.all);
    if (!where.ok) { res.status(403).json({ error: `Not written: ${where.error}.` }); return; }
    const out = await createWorkflow({ title: String(op.args['title']), steps: op.args['steps'] as string[], contextTenant: where.value, by: sub });
    if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
    res.status(201).json({ applied: workflowLine({ ...op, args: { ...op.args, contextTenant: where.value } }, null), definitionId: out.definitionId });
    return;
  }
  if (typeof body.definitionId !== 'string' || !body.definitionId) throw new ValidationError('definitionId names the workflow to change');
  const target = await scopedWorkflow(req, body.definitionId);
  const line = workflowLine(op, { title: target.title, steps: target.steps.map((s) => s.label) });
  const out = await editWorkflow(candidateIdOf(target.id) ?? target.source.id, op, sub);
  if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
  res.json({ applied: line, definitionId: out.definitionId, version: out.candidate.version ?? 1 });
}));

/** A workflow (runbook definition) the viewer may see, or the 404 an unknown id gets. */
async function scopedWorkflow(req: Request, id: string): Promise<Definition> {
  const def = await scopedDefinition(req, id);
  if (def.kind !== 'runbook') throw new NotFoundError('No workflow ' + id);
  return def;
}

/** The dry-run records, or none with the reason named — never an unreadable ledger read as "no dry-run". */
async function readRecords(unavailable: Array<{ source: string; error: string }>, definitionId?: string): Promise<PipelineRunRecord[]> {
  try {
    return await listRunRecords(definitionId ? { definitionId } : {});
  } catch (err) {
    unavailable.push({ source: 'pipeline_runs', error: (err as Error).message });
    return [];
  }
}

pipelinesRouter.get('/runbooks', view, asyncHandler(async (req, res) => {
  const { definitions, unavailable, cfg, runs: visibleRuns } = await scopedCatalog(req);
  const records = await readRecords(unavailable);
  const facts = runFacts(visibleRuns);
  const runbooks = definitions.filter((d) => d.kind === 'runbook')
    .map((d) => ({ ...withFacts(d, facts, cfg.defaultApproverRole), runbook: runbookState(d, records) }));
  res.json({ runbooks, total: runbooks.length, unavailable });
}));

// ─── Approvals (P2) ─────────────────────────────────────────────────────────

pipelinesRouter.get('/approvals', view, asyncHandler(async (req, res) => {
  const session = await livePipelinesSession(req);
  const { approvals, unavailable } = await listApprovals({ scope: pipelinesScopeFor(session), viewer: session });
  res.json({ approvals, total: approvals.length, unavailable });
}));

// PA-27: the steps a person decided from Pipelines, newest first; `runId` narrows to one run's.
pipelinesRouter.get('/decisions', view, asyncHandler(async (req, res) => {
  const runId = typeof req.query['runId'] === 'string' ? req.query['runId'] : undefined;
  const limit = typeof req.query['limit'] === 'string' ? Number.parseInt(req.query['limit'], 10) : undefined;
  const { decisions, unavailable } = await listDecisions({ scope: await pipelinesScope(req), ...(runId ? { runId } : {}), ...(Number.isFinite(limit) ? { limit } : {}) });
  res.json({
    decisions: decisions.map((d) => ({ ...d, decidedByName: d.decidedBy ? userNameFor(d.decidedBy) ?? null : null })),
    total: decisions.length, unavailable,
  });
}));

pipelinesRouter.post('/approvals/:id/decide', requireAction('ApproveStep'), asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { decision?: unknown; note?: unknown };
  if (body.decision !== 'approve' && body.decision !== 'reject') throw new ValidationError("decision must be 'approve' or 'reject'");
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') throw new ValidationError('note must be a string');
  const session = await livePipelinesSession(req);
  const out = await decideApproval(String(req.params['id'] ?? ''), body.decision, {
    role: session.role, sub: session.sub, note: typeof body.note === 'string' ? body.note : null,
    scope: pipelinesScopeFor(session), viewer: session,
  });
  if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
  void notifyPipelinesWorkGraphChanged(out.approval.runId, 'approval');
  res.json({ id: out.approval.id, decision: out.decision, outcome: out.outcome, decidedThrough: out.approval.decidedThrough });
}));

// ─── Cancel (P2) ─────────────────────────────────────────────────────────────

pipelinesRouter.post('/runs/:id/cancel', requireAction('CancelRun'), asyncHandler(async (req, res) => {
  const out = await cancelRun(String(req.params['id'] ?? ''), req.session?.sub ?? null, await pipelinesScope(req), req.session?.name ?? null);
  if (!out.ok) { res.status(out.status).json({ error: out.error }); return; }
  void notifyPipelinesWorkGraphChanged(String(req.params['id'] ?? ''), 'run');
  res.json({ id: req.params['id'], status: out.status });
}));

// ─── Re-run (PL-2) ──────────────────────────────────────────────────────────

// Re-run a failed or cancelled run. RunPipeline, like a dry-run: a workflow's
// dry-run is started again through the same call and money brakes (a 409 names
// its confirm flag). A bot's run, an agent job and an assessment command are
// started again through their own start paths as the person, in the run's
// tenant (lib/pipelines-rerun.ts): that tenant's grant, initiative scope and
// spend brakes, unchanged. Any other kind answers 409 with where it is restarted.
pipelinesRouter.post('/runs/:id/rerun', requireAction('RunPipeline'), asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as { confirmOverRunBudget?: unknown; confirmOverAllocation?: unknown; confirmOverEnvelope?: unknown; confirmOverUserBudget?: unknown };
  const runId = String(req.params['id'] ?? '');
  const scope = await pipelinesScope(req);
  const run = (await loadProjection()).runs.find((r) => r.id === runId && inPipelinesScope(scope, r.context.tenant));
  if (run && (run.status === 'failed' || run.status === 'cancelled') && rerunsAtSource(run)) {
    const confirm = Object.fromEntries((['confirmOverRunBudget', 'confirmOverAllocation', 'confirmOverEnvelope', 'confirmOverUserBudget'] as const)
      .filter((k) => body[k] === true).map((k) => [k, true]));
    const out = await rerunAtSource(run, await livePipelinesSession(req), confirm);
    if (out.headers) res.set(out.headers);
    if (out.status === 202) {
      const next = out.body['run'] as { id: string };
      void notifyPipelinesWorkGraphChanged(next.id, 'run');
      await noteSearchWrite({ tenant: 'pipelines', type: 'run', id: next.id });
      res.status(202).json({ ...out.body, rerunOf: run.id, brakes: [] });
      return;
    }
    res.status(out.status).json(out.body);
    return;
  }
  const out = await rerunRun(runId, {
    sub: req.session?.sub, scope,
    confirm: { runBudget: body.confirmOverRunBudget === true, allocation: body.confirmOverAllocation === true, envelope: body.confirmOverEnvelope === true },
  });
  if (!out.ok) { res.status(out.status).json(out.body); return; }
  void notifyPipelinesWorkGraphChanged(out.run.id, 'run');
  res.status(202).json({ run: out.run, jobId: out.jobId, estimate: out.estimate, brakes: out.brakes, rerunOf: out.original });
}));

// ─── Configuration (P2) ─────────────────────────────────────────────────────

pipelinesRouter.get('/configuration', view, asyncHandler(async (_req, res) => {
  const cfg = await getPipelinesConfig();
  res.json({ ...cfg, updatedByName: userNameFor(cfg.updatedBy), approverRoleOptions: APPROVER_ROLE_OPTIONS });
}));

pipelinesRouter.put('/configuration', requireAction('ManagePipelineConfig'), asyncHandler(async (req, res) => {
  const role = (req.body ?? {})['defaultApproverRole'];
  if (typeof role !== 'string' || !(APPROVER_ROLE_OPTIONS as readonly string[]).includes(role)) {
    throw new ValidationError(`defaultApproverRole must be one of ${APPROVER_ROLE_OPTIONS.join(', ')}`);
  }
  const cfg = await setDefaultApproverRole(role, req.session?.sub ?? null);
  res.json({ ...cfg, updatedByName: userNameFor(cfg.updatedBy), approverRoleOptions: APPROVER_ROLE_OPTIONS });
}));

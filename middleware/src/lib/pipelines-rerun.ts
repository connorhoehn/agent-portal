// Re-run from Pipelines (ledger PL-2): a failed or cancelled bot run, agent job
// or assessment command is started again through ITS OWN start path — the
// bot's Run now, the job's Retry, the command's launch — as the person, in the
// tenant the run belongs to. The person's grant there must hold the start
// path's action (ManageBots, the job's retry authority, RunAssessmentAgent);
// the start path then asks its own initiative scope, price and spend brakes,
// and a 409 that names a confirm flag comes back unchanged for the page to ask.
// Nothing here is a second copy of those checks.

import type { Session } from './session.js';
import { rolesForTenant } from './session.js';
import { CROSS_TENANT_ROLES, TENANT_MANIFEST } from './tenants.generated.js';
import { isAllowed } from './authz.js';
import { captureResponse } from './start-response.js';
import { runIdFor, type Run } from './pipeline-runs.js';

export type SourceRerun = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

/** Which runs this re-runs: a bot's run, an agent job, an assessment command. */
export function rerunsAtSource(run: Pick<Run, 'context'>): boolean {
  const c = run.context;
  if (c.table === 'assessment_runs') return true;
  if (c.kind === 'bot') return !!c.botId;
  return c.table === 'agent_jobs' && c.kind === 'agent';
}

/**
 * The person's session in `tenant`, under the first role they hold there that
 * `accepts` (least privileged first, as they hold them); null when none does.
 * The cross-tenant admin acts as itself.
 */
export async function sessionInTenant(session: Session, tenant: string, accepts: (s: Session) => Promise<boolean>): Promise<Session | null> {
  const roles = (CROSS_TENANT_ROLES as readonly string[]).includes(session.role) ? [session.role] : rolesForTenant(session.grants ?? {}, tenant);
  for (const role of roles) {
    const as = { ...session, tenant, role } as Session;
    if (await accepts(as)) return as;
  }
  return null;
}

const refused = (tenant: string, what: string): SourceRerun => ({
  status: 403,
  body: { error: `Re-running this needs ${what} in ${TENANT_MANIFEST[tenant as keyof typeof TENANT_MANIFEST]?.displayName ?? tenant}, which none of your roles there holds.`, code: 'NO_SOURCE_AUTHORITY' },
});

/** Start the run again at its source as the person; the answer is the source's own, with the new run's Pipelines id. */
export async function rerunAtSource(run: Run, session: Session, confirm: Record<string, unknown>): Promise<SourceRerun> {
  const c = run.context;
  const res = captureResponse();
  if (c.table === 'assessment_runs') {
    const as = await sessionInTenant(session, 'assessment', (s) => isAllowed(s, 'RunAssessmentAgent'));
    if (!as) return refused('assessment', 'the right to run assessment commands');
    const [{ launchCommandAs }, assessment] = await Promise.all([import('../routes/assessment.js'), import('../providers/assessment.js')]);
    const original = await assessment.getRun(c.id);
    if (!original) return { status: 404, body: { error: `The command behind ${c.title} is no longer recorded.` } };
    await launchCommandAs({ session: as, body: { command: original.command, args: original.args ?? {}, team_id: original.team_id ?? null } }, res);
    const b = (res.body ?? {}) as Record<string, unknown>;
    return answer(res.code, b, res.headers, typeof b['run_id'] === 'string' ? runIdFor('assessment_runs', b['run_id']) : null);
  }
  if (c.kind === 'bot' && c.botId) {
    const as = await sessionInTenant(session, 'orgiq', (s) => isAllowed(s, 'ManageBots'));
    if (!as) return refused('orgiq', 'the right to run bots');
    const { runBotNow } = await import('../routes/bots.js');
    await runBotNow({ session: as, body: confirm }, res, c.botId);
    const b = (res.body ?? {}) as Record<string, unknown>;
    const fired = b['run'] as { id?: string; jobId?: string | null } | undefined;
    const id = fired?.jobId ? runIdFor('agent_jobs', fired.jobId) : fired?.id ? runIdFor('bot_runs', fired.id) : null;
    return answer(res.code, b, res.headers, id);
  }
  // An agent job: its Retry clones the job (kind, title, prompt) and puts it back on the queue.
  const [{ getJob }, { jobActionAllowed }] = await Promise.all([import('../providers/agent-jobs.js'), import('./job-authority.js')]);
  const job = await getJob(c.id);
  if (!job) return { status: 404, body: { error: `The job behind ${c.title} is no longer recorded.` } };
  const as = await sessionInTenant(session, 'orgiq', async (s) => (await jobActionAllowed(s, job)).ok);
  if (!as) return refused('orgiq', 'the right to retry this job (its requester, or a steward of its initiative who starts runs)');
  const { requeueJobAs } = await import('../routes/work.js');
  await requeueJobAs(as, res, c.id);
  const b = (res.body ?? {}) as Record<string, unknown>;
  return answer(res.code, b, res.headers, typeof b['id'] === 'string' ? runIdFor('agent_jobs', b['id']) : null);
}

function answer(code: number, body: Record<string, unknown>, headers: Record<string, string>, newRunId: string | null): SourceRerun {
  if (code >= 300 || !newRunId) return { status: code >= 300 ? code : 502, body: code >= 300 ? body : { error: 'The run started but its id was not returned.' }, ...(Object.keys(headers).length ? { headers } : {}) };
  return { status: 202, body: { run: { id: newRunId }, started: body } };
}

/**
 * AU-1: why this person may not re-run an agent job, in the words the Re-run would answer with, or
 * null when they may (or it is not a failed or cancelled agent job). The same question the Retry
 * asks (lib/job-authority.ts `jobVerbs`), so the page never offers a button the server refuses.
 */
export async function agentJobRerunRefusal(run: Run, session: Session | null): Promise<string | null> {
  const c = run.context;
  if (!(c.table === 'agent_jobs' && c.kind === 'agent') || (run.status !== 'failed' && run.status !== 'cancelled')) return null;
  if (!session) return 'Sign in to re-run this job.';
  const [{ getJob }, { jobVerbs }, { machineOfJob, readsJobText }, { getNode }] = await Promise.all([
    import('../providers/agent-jobs.js'), import('./job-authority.js'), import('./machine-jobs.js'), import('../providers/local-compute.js'),
  ]);
  const job = await getJob(c.id).catch(() => null);
  if (!job) return 'The job behind this run is no longer recorded, so it cannot be re-run from here.';
  const ownerOf = async (nodeId: string) => (await getNode(nodeId).catch(() => null))?.ownerId ?? null;
  const as = await sessionInTenant(session, 'orgiq', async (s) => (await jobVerbs(s, job, ownerOf)).mayRequeue);
  if (as) return null;
  if (machineOfJob(job) && !(await readsJobText(session, job, ownerOf))) {
    return 'This job ran on a paired machine and a re-run carries its prompt: only the person who asked for it, the machine\'s owner or someone who reads everyone\'s runs can re-run it.';
  }
  return 'Only the person who asked for this job, or a steward of its initiative who starts runs, can re-run it.';
}

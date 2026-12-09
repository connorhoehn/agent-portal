// Who may requeue or cancel a queue job (ledger W-6), one rule for both verbs
// and for the page that offers them (GET /api/work/jobs carries `mayRequeue`
// and `mayCancel` per row from this file, so the Queue and Runs pages never
// guess).
//
// - the person who asked for the job (its creator, or whoever requeued it);
// - for a job serving an initiative: someone holding DispatchAgentRun who is one
//   of its people (owner, contributor, or an org-wide role: the org leader
//   stewards every initiative);
// - for a job with no initiative: the org leader, or a holder of ManageDevbox.
//
// The money question (the spend verdict a requeue meets) is asked by the route
// at the action, never here: a row cannot foresee the budget. A job on a paired
// machine keeps its owner-only rules (lib/machine-jobs.ts): only the people who
// read its text may cancel it.

import type { AgentJob } from '../providers/agent-jobs.js';
import type { Session } from './session.js';
import { isAllowed } from './authz.js';
import { stewardsInitiative } from './initiative-scope.js';
import { machineOfJob, readsJobText, requestedJob } from './machine-jobs.js';

export type JobVerdict =
  | { ok: true; requester: boolean; initiativeId: string | null }
  | { ok: false; error: string; code: string };

export function initiativeOfJob(job: { payload?: unknown }): string | null {
  const raw = (job.payload as { initiativeId?: unknown } | null | undefined)?.initiativeId;
  return typeof raw === 'string' && raw ? raw : null;
}

/** Whether this caller may act (requeue, cancel) on `job`, spend aside. */
export async function jobActionAllowed(session: Session, job: Pick<AgentJob, 'createdBy' | 'payload'>): Promise<JobVerdict> {
  const initiativeId = initiativeOfJob(job);
  if (requestedJob(job.createdBy, session.sub)) return { ok: true, requester: true, initiativeId };
  if (initiativeId) {
    if (!await isAllowed(session, 'DispatchAgentRun')) {
      return { ok: false, error: 'Only the person who asked for this job, or someone who can dispatch work on its initiative, can do this.', code: 'NOT_DISPATCHER' };
    }
    if (!await stewardsInitiative(session, initiativeId)) {
      return { ok: false, error: 'You can only act on jobs of initiatives you own or contribute to.', code: 'NOT_ON_INITIATIVE' };
    }
    return { ok: true, requester: false, initiativeId };
  }
  if (session.role === 'org-leader' || await isAllowed(session, 'ManageDevbox')) return { ok: true, requester: false, initiativeId: null };
  return { ok: false, error: 'Only the person who asked for this job, an org leader or a computer manager can do this.', code: 'NOT_JOB_STEWARD' };
}

const CANCELLABLE = new Set(['queued', 'claimed', 'running']);
const REQUEUEABLE = new Set(['failed', 'cancelled']);

/** What this viewer may do to `job` now, for the list rows. */
export async function jobVerbs(
  session: Session | null,
  job: AgentJob,
  ownerOf: (nodeId: string) => Promise<string | null>,
): Promise<{ mayRequeue: boolean; mayCancel: boolean }> {
  if (!session || (!CANCELLABLE.has(job.status) && !REQUEUEABLE.has(job.status))) return { mayRequeue: false, mayCancel: false };
  const verdict = await jobActionAllowed(session, job);
  if (!verdict.ok) return { mayRequeue: false, mayCancel: false };
  // A machine job's retry carries its prompt, and cancelling it is its readers' call: both are for those who read its text.
  const machineOk = !machineOfJob(job) || await readsJobText(session, job, ownerOf);
  if (REQUEUEABLE.has(job.status)) return { mayRequeue: machineOk, mayCancel: false };
  return { mayRequeue: false, mayCancel: machineOk };
}

/**
 * Who may cancel a run dispatched from a work item (ledger W-6): the person who
 * dispatched it, or someone holding DispatchAgentRun who is one of the
 * initiative's people (stewardsInitiative: owner, contributor, or an org-wide
 * role). A run with no initiative behind it (a bot firing) is the bot managers'.
 */
export async function runActionAllowed(
  session: Session,
  run: { dispatchedBy: string | null },
  initiativeId: string | null,
): Promise<JobVerdict> {
  if (run.dispatchedBy && run.dispatchedBy === session.sub) return { ok: true, requester: true, initiativeId };
  if (initiativeId) {
    if (!await isAllowed(session, 'DispatchAgentRun')) {
      return { ok: false, error: 'Only the person who dispatched this run, or someone who can dispatch work on its initiative, can cancel it.', code: 'NOT_DISPATCHER' };
    }
    if (!await stewardsInitiative(session, initiativeId)) {
      return { ok: false, error: 'You can only cancel runs on initiatives you own or contribute to.', code: 'NOT_ON_INITIATIVE' };
    }
    return { ok: true, requester: false, initiativeId };
  }
  if (await isAllowed(session, 'ManageBots')) return { ok: true, requester: false, initiativeId: null };
  return { ok: false, error: 'Only the person who dispatched this run or a bot manager can cancel it.', code: 'NOT_RUN_STEWARD' };
}

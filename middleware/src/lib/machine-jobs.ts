// Rules for a machine job: a row addressed to one person's paired computer
// (`payload.nodeId`, set only by an enqueue that checked the caller owns the
// machine). Only the machine's owner puts a job back on that machine.

import type { AgentJob } from '../providers/agent-jobs.js';

/** The machine a job is addressed to, or null for a cloud job. */
export function machineOfJob(job: Pick<AgentJob, 'payload'>): string | null {
  const raw = (job.payload as { nodeId?: unknown } | null | undefined)?.nodeId;
  return typeof raw === 'string' && raw ? raw : null;
}

/** Whether `sub` asked for this job: its creator, or the person whose requeue made it (`<sub> (requeue of <id>)`). */
export function requestedJob(createdBy: string | null | undefined, sub: string): boolean {
  return !!createdBy && !!sub && (createdBy === sub || createdBy.startsWith(`${sub} (requeue of `));
}

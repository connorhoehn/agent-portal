// Rules for a machine job: a row addressed to one person's paired computer
// (`payload.nodeId`, set only by an enqueue that checked the caller owns the
// machine). Only the machine's owner puts a job back on that machine.
//
// Its prompt and output are that person's work, so the shared queue
// (GET /api/work/jobs, /jobs/:id) shows everyone else that it ran (title,
// state, who, when) and keeps the text for:
//
//   * the machine's owner;
//   * the person who asked for the job (its creator, or whoever requeued it);
//   * the roles that read every user's run text in the tenant (trace-scope.ts:
//     the fleet-wide roles and the cross-tenant admin). `ViewObservability`
//     itself is held by every member, so it cannot be the line.
//
// The same people may cancel it.

import type { AgentJob } from '../providers/agent-jobs.js';
import { scopeForSession } from './trace-scope.js';

interface Viewer { sub?: string; tenant?: unknown; role?: string }

/** The machine a job is addressed to, or null for a cloud job. */
export function machineOfJob(job: Pick<AgentJob, 'payload'>): string | null {
  const raw = (job.payload as { nodeId?: unknown } | null | undefined)?.nodeId;
  return typeof raw === 'string' && raw ? raw : null;
}

/** Whether `sub` asked for this job: its creator, or the person whose requeue made it (`<sub> (requeue of <id>)`). */
export function requestedJob(createdBy: string | null | undefined, sub: string): boolean {
  return !!createdBy && !!sub && (createdBy === sub || createdBy.startsWith(`${sub} (requeue of `));
}

/** Whether the viewer's role reads every user's run text in the tenant. */
export function readsEveryonesRuns(viewer: Viewer | null | undefined): boolean {
  const scope = scopeForSession(viewer ?? undefined);
  return scope === null || (scope !== 'none' && scope.userId === null);
}

/**
 * Whether the viewer reads this job's prompt and output. A cloud job keeps
 * the queue's existing rule (everyone on Work). `ownerOf` answers a machine's
 * owner id, null when the machine is gone.
 */
export async function readsJobText(
  viewer: Viewer | null | undefined,
  job: Pick<AgentJob, 'payload' | 'createdBy'>,
  ownerOf: (nodeId: string) => Promise<string | null>,
): Promise<boolean> {
  const nodeId = machineOfJob(job);
  if (!nodeId) return true;
  if (readsEveryonesRuns(viewer)) return true;
  const sub = viewer?.sub ?? '';
  if (!sub) return false;
  if (requestedJob(job.createdBy, sub)) return true;
  return (await ownerOf(nodeId)) === sub;
}

/** The payload fields that say what a job serves without saying what it was asked or answered. */
const PUBLIC_PAYLOAD_KEYS = ['nodeId', 'initiativeId', 'initiativeName', 'workItemId', 'workItemTitle', 'requiresReview'] as const;

/** The row as someone who may not read its text sees it: who, what for, state and times; no prompt, output or error. */
export function withoutJobText<T extends AgentJob>(job: T): T & { textHidden: true } {
  const payload: Record<string, unknown> = {};
  for (const key of PUBLIC_PAYLOAD_KEYS) if (key in job.payload) payload[key] = job.payload[key];
  return { ...job, payload, result: null, error: null, textHidden: true };
}

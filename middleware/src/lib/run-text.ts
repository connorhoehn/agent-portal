// S-13: who reads a run's text — its frozen brief, its report, and any part of either.
//
// A run that is a queue job on someone's paired machine (lib/machine-jobs.ts) keeps its text for
// the people who read that job's prompt and output (readsJobText): its requester, the machine's
// owner and the roles that read everyone's runs. Every other run is read under its route's own
// gate. This is the ONE place that rule is answered for a run ref, so every door that lets a brief
// or report (or part of one) leave the server asks the same question.
//
// It fails closed: only a definite "this ref is not a job" releases a run. A job store that errors
// withholds the run, as does a machine whose owner cannot be read.

import type { Request } from 'express';
import type { AgentJob } from '../providers/agent-jobs.js';
import { machineOfJob, readsJobText } from './machine-jobs.js';

interface Viewer { sub?: string; tenant?: unknown; role?: string }

/** Whether this reader may read the run's text. */
export type RunTextReader = (runRef: string) => Promise<boolean>;

export interface RunTextDeps {
  getJob?: (id: string) => Promise<AgentJob | null>;
  ownerOf?: (nodeId: string) => Promise<string | null>;
}

const defaultGetJob = async (id: string): Promise<AgentJob | null> =>
  (await import('../providers/agent-jobs.js')).getJob(id);
const defaultOwnerOf = async (nodeId: string): Promise<string | null> =>
  (await (await import('../providers/local-compute.js')).getNode(nodeId))?.ownerId ?? null;

/** A reader for one viewer, remembering each answer for the life of the request. */
export function runTextReader(viewer: Viewer | null | undefined, deps: RunTextDeps = {}): RunTextReader {
  const getJob = deps.getJob ?? defaultGetJob;
  const ownerOf = deps.ownerOf ?? defaultOwnerOf;
  const owners = (nodeId: string) => ownerOf(nodeId).catch(() => null);
  const seen = new Map<string, Promise<boolean>>();
  return (runRef) => {
    let answer = seen.get(runRef);
    if (!answer) {
      answer = getJob(runRef).then(
        (job) => (job ? readsJobText(viewer, job, owners) : true),
        () => false,
      );
      seen.set(runRef, answer);
    }
    return answer;
  };
}

/** The rule for this request's person, as the routes ask it (routes/session-briefs.ts, routes/run-reports.ts). */
// authz is imported lazily: lib/run-brief.ts imports this module, and authz is heavy to load.
export const readsRunTextInProduction = async (req: Request, runRef: string): Promise<boolean> =>
  runTextReader((await import('./authz.js')).resolveSession(req))(runRef);

/** The items this reader may read, in order (a page keeps its cursor; it may come back shorter). */
export async function readableRuns<T>(items: readonly T[], reads: RunTextReader, refOf: (x: T) => string): Promise<T[]> {
  const ok = await Promise.all(items.map((x) => reads(refOf(x))));
  return items.filter((_, i) => ok[i]);
}

/**
 * Who reads a NEW run's brief, asked of an earlier run whose text it would carry (a previous
 * attempt). A cloud run's brief is read by everyone on Work and by a fleet box, so it carries no
 * machine job's text. A machine job's brief is read by its requester, its machine's owner and the
 * everyone's-runs roles; it carries an earlier machine job's text only when both of those people
 * already read that earlier job. Fails closed like runTextReader.
 */
export function briefAudienceReader(newRunRef: string, deps: RunTextDeps = {}): RunTextReader {
  const getJob = deps.getJob ?? defaultGetJob;
  const ownerOf = deps.ownerOf ?? defaultOwnerOf;
  const owners = (nodeId: string) => ownerOf(nodeId).catch(() => null);
  const audience = (async (): Promise<string[] | null> => {
    const job = await getJob(newRunRef).catch(() => null);
    const node = job ? machineOfJob(job) : null;
    if (!job || !node) return null;
    const owner = await owners(node);
    const requester = job.createdBy?.split(' (requeue of ')[0] ?? '';
    return requester && owner ? [requester, owner] : null;
  })();
  return async (runRef) => {
    const earlier = await getJob(runRef).then((j) => ({ j }), () => null);
    if (!earlier) return false;
    if (!earlier.j || !machineOfJob(earlier.j)) return true;
    const people = await audience;
    if (!people) return false;
    for (const sub of people) if (!(await readsJobText({ sub }, earlier.j, owners))) return false;
    return true;
  };
}

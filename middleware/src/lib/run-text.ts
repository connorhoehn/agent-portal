// S-13: who reads a run's text — its frozen brief, its report, and any part of either.
//
// A run that is a queue job on someone's paired machine (lib/machine-jobs.ts) keeps its text for
// the people who read that job's prompt and output (readsJobText): its requester, the machine's
// owner and the roles that read everyone's runs. Every other run is read under its route's own
// gate. This is the ONE place that rule is answered for a run ref, so every door that lets a brief
// or report (or part of one) leave the server asks the same question.
//
// It fails closed. The report store and the job queue are separate stores, so a run's own record
// says what kind of run it was (a report's `executor`, a brief's `box`), and the job row is only
// asked who may read it:
//   * a job row that names a machine: the rule decides;
//   * a record that says "machine" with no job row behind it (the queue was reset, the row was
//     deleted): withheld from every person (a run's own box is checked by the routes first);
//   * a record that says "not a machine job", and no job row that says otherwise: the route's gate;
//   * nothing that can say (no record, no job): withheld.
// A store that errors is neither: the reader throws RunTextUnavailableError and a route answers 503,
// so a person is told to try again rather than that the run never reported.

import type { AgentJob } from '../providers/agent-jobs.js';
import type { RunReport } from './run-reports/types.js';
import type { SessionBrief } from './runbooks/types.js';
import { machineOfJob, readsJobText } from './machine-jobs.js';

interface Viewer { sub?: string; tenant?: unknown; role?: string }

/** What a run's own record says it was: a job on a paired machine, any other run, or (an older record) nothing. */
export type RunKind = 'machine' | 'cloud' | 'unknown';

/** A report's executor says it: `local` is a job a paired machine claimed (only targeted jobs are claimable there). */
export const kindOfReport = (r: Pick<RunReport, 'executor'>): RunKind => (r.executor === 'local' ? 'machine' : 'cloud');

/** A brief's box says it; a brief frozen before the box was stamped says nothing. */
export const kindOfBrief = (b: Pick<SessionBrief, 'box'>): RunKind =>
  b.box === 'local' ? 'machine' : b.box === 'devbox' ? 'cloud' : 'unknown';

/** A store the rule needs could not be read: the answer is "try again", never "read" and never "no such run". */
export class RunTextUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`the run's readers could not be checked: ${(cause as Error)?.message ?? String(cause)}`);
    this.name = 'RunTextUnavailableError';
  }
}

/**
 * Whether this reader may read the run's text. `kind` is what the run's own record says (pass
 * 'unknown' for a bare ref: the reader looks the record up). Throws RunTextUnavailableError.
 */
export type RunTextReader = (runRef: string, kind: RunKind) => Promise<boolean>;

export interface RunTextDeps {
  getJob?: (id: string) => Promise<AgentJob | null>;
  ownerOf?: (nodeId: string) => Promise<string | null>;
  /** What a bare ref's own record says (its report, else its brief); 'unknown' when there is none. */
  kindOf?: (runRef: string) => Promise<RunKind>;
}

const defaultGetJob = async (id: string): Promise<AgentJob | null> =>
  (await import('../providers/agent-jobs.js')).getJob(id);
const defaultOwnerOf = async (nodeId: string): Promise<string | null> =>
  (await (await import('../providers/local-compute.js')).getNode(nodeId))?.ownerId ?? null;
const defaultKindOf = async (runRef: string): Promise<RunKind> => {
  const report = await (await import('./run-reports/store-select.js')).runReportStore().getReport(runRef);
  if (report) return kindOfReport(report);
  const brief = await (await import('./runbooks/store-select.js')).runbookStore().getBrief(runRef);
  return brief ? kindOfBrief(brief) : 'unknown';
};

/** The job behind a ref, and what the run's record says (looked up for a bare ref). */
async function lookUp(runRef: string, kind: RunKind, deps: RunTextDeps): Promise<{ job: AgentJob | null; kind: RunKind }> {
  const getJob = deps.getJob ?? defaultGetJob;
  let job: AgentJob | null;
  try { job = await getJob(runRef); } catch (err) { throw new RunTextUnavailableError(err); }
  if (job || kind !== 'unknown') return { job, kind };
  try { return { job, kind: await (deps.kindOf ?? defaultKindOf)(runRef) }; } catch (err) { throw new RunTextUnavailableError(err); }
}

/** The verdict for one person, once the job and the record are known. */
async function decide(viewer: Viewer | null | undefined, job: AgentJob | null, said: RunKind,
  owners: (nodeId: string) => Promise<string | null>): Promise<boolean> {
  if (job && machineOfJob(job)) return readsJobText(viewer, job, owners);
  // A job row that names no machine under a record that says machine: the two disagree, so withhold.
  if (job) return said !== 'machine';
  return said === 'cloud';
}

/**
 * A reader for one viewer, remembering each answer for the life of the request. The viewer is
 * the signed-in session (`resolveSession`), never a field the caller sent.
 */
export function runTextReader(viewer: Viewer | null | undefined, deps: RunTextDeps = {}): RunTextReader {
  const ownerOf = deps.ownerOf ?? defaultOwnerOf;
  const owners = (nodeId: string) => ownerOf(nodeId).catch(() => null);
  const seen = new Map<string, Promise<boolean>>();
  return (runRef, kind) => {
    const key = `${kind}\u0000${runRef}`;
    let answer = seen.get(key);
    if (!answer) {
      answer = lookUp(runRef, kind, deps).then(({ job, kind: said }) => decide(viewer, job, said, owners));
      seen.set(key, answer);
    }
    return answer;
  };
}

/** The rule for this request's person, as every router is given it (routes/session-briefs.ts, routes/run-reports.ts). */
// authz is imported lazily: lib/run-brief.ts imports this module, and authz is heavy to load.
export const runTextForRequest = async (req: import('express').Request): Promise<RunTextReader> =>
  runTextReader((await import('./authz.js')).resolveSession(req));

/** The items this reader may read, in order. Throws RunTextUnavailableError when the rule cannot be asked. */
export async function readableRuns<T>(
  items: readonly T[], reads: RunTextReader, refOf: (x: T) => string, kindOf: (x: T) => RunKind,
): Promise<T[]> {
  const ok = await Promise.all(items.map((x) => reads(refOf(x), kindOf(x))));
  return items.filter((_, i) => ok[i]);
}

/** The reports this reader may read, in order. */
export const readableReports = (items: readonly RunReport[], reads: RunTextReader): Promise<RunReport[]> =>
  readableRuns(items, reads, (r) => r.runRef, kindOfReport);

/**
 * Who reads a NEW run's brief, asked of an earlier run whose text it would carry (a previous
 * attempt). A cloud run's brief is read by everyone on Work and by a fleet box, so it carries no
 * machine job's text. A machine job's brief is read by its requester, its machine's owner and the
 * everyone's-runs roles; it carries an earlier machine job's text only when both of those people
 * already read that earlier job. Never throws: what it cannot decide is left out.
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
  return async (runRef, kind) => {
    const found = await lookUp(runRef, kind, deps).catch(() => null);
    if (!found) return false;
    if (!found.job || !machineOfJob(found.job)) return decide(null, found.job, found.kind, owners);
    const people = await audience;
    if (!people) return false;
    for (const sub of people) if (!(await readsJobText({ sub }, found.job, owners))) return false;
    return true;
  };
}

/** The 503 a route answers when the rule could not be asked: a plain reason and when to try again. */
export function answerRunTextUnavailable(res: import('express').Response): void {
  res.setHeader('Retry-After', '5');
  res.status(503).json({
    error: "This run's readers could not be checked just now. Try again in a few seconds.",
    code: 'RUN_TEXT_UNAVAILABLE', retryAfterSeconds: 5,
  });
}

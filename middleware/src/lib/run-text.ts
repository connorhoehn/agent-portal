// S-13: who reads a run's text — its frozen brief, its report, and any part of either.
//
// A run that is a queue job on someone's paired machine (lib/machine-jobs.ts) keeps its text for
// the people who read that job's prompt and output (readsJobText): its requester, the machine's
// owner and the roles that read everyone's runs. Every other run is read under its route's own
// gate. This is the ONE place that rule is answered for a run ref, so every door that lets a brief
// or report (or part of one) leave the server asks the same question.
//
// It fails closed. The report store and the job queue are separate stores, so a run's own record
// says what kind of run it was (a report's `executor`, a brief's `box`) and, for a machine job,
// who it belonged to when it was written (a report's `machineJob`, a brief's `machine_job`: the
// requester, the machine and its owner then, read from the server's own job row):
//   * a job row that names a machine: the rule decides, and the record too when it has one (the
//     stricter answer wins: a machine re-paired to someone else since is read by neither owner,
//     only by the requester and the roles);
//   * a record that says "machine" with no job row behind it (the queue was reset, the row was
//     deleted): the record decides — its requester, its machine's owner (while they still own it)
//     and the everyone's-runs roles; a record written before those fields: the roles only;
//   * a record that says "not a machine job", and no job row that says otherwise: the route's gate;
//   * nothing that can say (no record, no job): withheld.
// A store that errors is neither: the reader throws RunTextUnavailableError and a route answers 503,
// so a person is told to try again rather than that the run never reported.

import type { AgentJob } from '../providers/agent-jobs.js';
import type { RunMachineRecord, RunReport } from './run-reports/types.js';
import type { SessionBrief } from './runbooks/types.js';
import { machineOfJob, readsEveryonesRuns, readsJobText } from './machine-jobs.js';

interface Viewer { sub?: string; tenant?: unknown; role?: string }

/** What a run's own record says it was: a job on a paired machine, any other run, or (an older record) nothing. */
export type RunKind = 'machine' | 'cloud' | 'unknown';

/**
 * What a run's own record says: its kind and, for a machine job, its people when it was written
 * (`machine`: undefined when the caller has not read the record, null when the record has none).
 */
export interface RunSaid { kind: RunKind; machine?: RunMachineRecord | null }
/** A bare kind (the reader looks the record up for anything but a cloud run) or the record's own answer. */
export type RunSaidArg = RunKind | RunSaid;

/** A report's executor says it: `local` is a job a paired machine claimed (only targeted jobs are claimable there). */
export const kindOfReport = (r: Pick<RunReport, 'executor' | 'machineJob'>): RunSaid =>
  r.executor === 'local' ? { kind: 'machine', machine: r.machineJob ?? null } : { kind: 'cloud', machine: null };

/** A brief's box says it; a brief frozen before the box was stamped says nothing. */
export const kindOfBrief = (b: Pick<SessionBrief, 'box' | 'machine_job'>): RunSaid => {
  const m = b.machine_job;
  return {
    kind: b.box === 'local' ? 'machine' : b.box === 'devbox' ? 'cloud' : 'unknown',
    machine: m ? { requester: m.requester, nodeId: m.node_id, owner: m.owner } : null,
  };
};

/** The person a job row was asked for by: its creator, or the person whose requeue made it; null for none. */
export function requesterOfJob(job: Pick<AgentJob, 'createdBy'>): string | null {
  const who = (job.createdBy ?? '').split(' (requeue of ')[0]?.trim() ?? '';
  return who && who !== 'portal' && who !== 'requeue' ? who : null;
}

/**
 * The record a report or brief stores for a machine job, read from the server's own job row at
 * write time; null for a job on no machine. Never from a request body or a worker's account.
 */
export async function machineRecordOf(
  job: Pick<AgentJob, 'payload' | 'createdBy'> | null,
  ownerOf: (nodeId: string) => Promise<string | null> = defaultOwnerOf,
): Promise<RunMachineRecord | null> {
  const nodeId = job ? machineOfJob(job) : null;
  if (!job || !nodeId) return null;
  return { requester: requesterOfJob(job), nodeId, owner: await ownerOf(nodeId).catch(() => null) };
}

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
export type RunTextReader = (runRef: string, said: RunSaidArg) => Promise<boolean>;

export interface RunTextDeps {
  getJob?: (id: string) => Promise<AgentJob | null>;
  ownerOf?: (nodeId: string) => Promise<string | null>;
  /** What a bare ref's own record says (its report, else its brief); null when there is none. */
  kindOf?: (runRef: string) => Promise<RunSaid | null>;
}

const defaultGetJob = async (id: string): Promise<AgentJob | null> =>
  (await import('../providers/agent-jobs.js')).getJob(id);
const defaultOwnerOf = async (nodeId: string): Promise<string | null> =>
  (await (await import('../providers/local-compute.js')).getNode(nodeId))?.ownerId ?? null;
const defaultKindOf = async (runRef: string): Promise<RunSaid | null> => {
  const report = await (await import('./run-reports/store-select.js')).runReportStore().getReport(runRef);
  if (report) return kindOfReport(report);
  const brief = await (await import('./runbooks/store-select.js')).runbookStore().getBrief(runRef);
  return brief ? kindOfBrief(brief) : null;
};

/** The job behind a ref, and what the run's record says (read from the record when the caller passed only a kind). */
async function lookUp(runRef: string, arg: RunSaidArg, deps: RunTextDeps): Promise<{ job: AgentJob | null; said: RunSaid }> {
  const getJob = deps.getJob ?? defaultGetJob;
  let job: AgentJob | null;
  try { job = await getJob(runRef); } catch (err) { throw new RunTextUnavailableError(err); }
  const given: RunSaid = typeof arg === 'string' ? { kind: arg } : arg;
  // A cloud record needs nothing more; anything else may need the record's people (or its kind).
  if (given.machine !== undefined || given.kind === 'cloud') return { job, said: given };
  if (job && !machineOfJob(job) && given.kind === 'unknown') return { job, said: given };
  let found: RunSaid | null;
  try { found = await (deps.kindOf ?? defaultKindOf)(runRef); } catch (err) { throw new RunTextUnavailableError(err); }
  if (!found) return { job, said: { kind: given.kind, machine: null } };
  return { job, said: given.kind === 'machine' && found.kind !== 'machine' ? { kind: 'machine', machine: null } : found };
}

/** Whether the record's people include the viewer: its requester, or its machine's owner then who still owns it. */
async function readsByRecord(viewer: Viewer | null | undefined, rec: RunMachineRecord,
  owners: (nodeId: string) => Promise<string | null>): Promise<boolean> {
  if (readsEveryonesRuns(viewer)) return true;
  const sub = viewer?.sub ?? '';
  if (!sub) return false;
  if (rec.requester === sub) return true;
  return rec.owner === sub && (await owners(rec.nodeId)) === sub;
}

/** The verdict for one person, once the job and the record are known. */
async function decide(viewer: Viewer | null | undefined, job: AgentJob | null, said: RunSaid,
  owners: (nodeId: string) => Promise<string | null>): Promise<boolean> {
  const rec = said.machine ?? null;
  if (job && machineOfJob(job)) {
    // The live row decides; a record that names the job's people too must agree (the stricter answer wins).
    return (await readsJobText(viewer, job, owners)) && (!rec || await readsByRecord(viewer, rec, owners));
  }
  // A job row that names no machine under a record that says machine: the two disagree, so withhold.
  if (job) return said.kind !== 'machine';
  // No row: a machine record is answered from its own people; one written before them, by the roles only.
  if (said.kind === 'machine') return rec ? readsByRecord(viewer, rec, owners) : readsEveryonesRuns(viewer);
  return said.kind === 'cloud';
}

/**
 * A reader for one viewer, remembering each answer for the life of the request. The viewer is
 * the signed-in session (`resolveSession`), never a field the caller sent.
 */
export function runTextReader(viewer: Viewer | null | undefined, deps: RunTextDeps = {}): RunTextReader {
  const ownerOf = deps.ownerOf ?? defaultOwnerOf;
  const owners = (nodeId: string) => ownerOf(nodeId).catch(() => null);
  const seen = new Map<string, Promise<boolean>>();
  return (runRef, arg) => {
    const key = `${runRef}\u0000${JSON.stringify(arg)}`;
    let answer = seen.get(key);
    if (!answer) {
      answer = lookUp(runRef, arg, deps).then(({ job, said }) => decide(viewer, job, said, owners));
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
  items: readonly T[], reads: RunTextReader, refOf: (x: T) => string, kindOf: (x: T) => RunSaidArg,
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
    const requester = requesterOfJob(job);
    return requester && owner ? [requester, owner] : null;
  })();
  return async (runRef, arg) => {
    const found = await lookUp(runRef, arg, deps).catch(() => null);
    if (!found) return false;
    const machineRun = (found.job && machineOfJob(found.job)) || found.said.kind === 'machine';
    if (!machineRun) return decide(null, found.job, found.said, owners);
    const people = await audience;
    if (!people) return false;
    for (const sub of people) if (!(await decide({ sub }, found.job, found.said, owners))) return false;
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

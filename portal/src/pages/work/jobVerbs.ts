// What a queue row offers and what an in-flight list holds (ledger W-6). The
// server decides who may requeue or cancel (middleware lib/job-authority.ts) and
// says so on every row (`mayRequeue`, `mayCancel`); the page never re-derives it
// from a capability, so it is never stricter or looser than the server. Pure.

export interface JobVerbRow {
  status: string;
  mayRequeue?: boolean;
  mayCancel?: boolean;
  result?: { cancelledBy?: string; cancelledAt?: string } | null;
}

const IN_FLIGHT = new Set(['queued', 'claimed', 'running']);

export function jobRowVerbs(job: JobVerbRow): { requeue: boolean; cancel: boolean } {
  return { requeue: job.mayRequeue === true, cancel: job.mayCancel === true && IN_FLIGHT.has(job.status) };
}

/** The queue jobs still in flight: queued, claimed by a worker, or running. */
export function inFlightJobs<T extends JobVerbRow>(jobs: readonly T[]): T[] {
  return jobs.filter((j) => IN_FLIGHT.has(j.status));
}

/** "Cancelled by Vera Green, 2 minutes ago" from the row's record, or null when it carries none. */
export function cancelledLine(job: JobVerbRow, nameOf: (sub: string) => string, when: (iso: string) => string): string | null {
  const by = job.result?.cancelledBy;
  const at = job.result?.cancelledAt;
  if (job.status !== 'cancelled' || !by) return null;
  return `Cancelled by ${nameOf(by)}${at ? `, ${when(at)}` : ''}`;
}

// A queue row's own verbs (ledger W-6): Requeue on a failed or cancelled job and
// Cancel, confirmed in place, on one in flight, each shown only where the server
// says this viewer may (`mayRequeue`, `mayCancel`; middleware lib/job-authority.ts).

import { ConfirmButton, IconButton, Inline, RedoIcon } from '@connorhoehn/ui-components/shared';
import { toastError, toastSuccess } from '../../lib/toastStore';
import { writeJson } from '../../lib/writeJson';
import { jobRowVerbs } from './jobVerbs';
import type { Job } from './workShared';
import type { DispatchedRun } from './dispatchedRuns';

/** DELETE /api/work/jobs/:id; true when the job was cancelled. Says why in a toast when not. */
export async function cancelQueueJob(job: Pick<Job, 'id' | 'title'>): Promise<boolean> {
  const res = await writeJson<{ cancelled: boolean; releasedHolds?: number }>(`/api/work/jobs/${encodeURIComponent(job.id)}`, 'DELETE');
  if (!res.ok || !res.data?.cancelled) {
    toastError(null, 'Cancel failed', res.error ?? `HTTP ${res.status}`);
    return false;
  }
  const held = res.data.releasedHolds ?? 0;
  toastSuccess(null, 'Job cancelled', held > 0 ? `${job.title}: its spend hold was released.` : job.title);
  return true;
}

export function JobRowActions({ job, onRequeue, onCancelled }: {
  job: Job;
  onRequeue: (job: Job) => void;
  onCancelled: (job: Job) => void;
}) {
  const verbs = jobRowVerbs(job);
  if (!verbs.requeue && !verbs.cancel) return null;
  return (
    <Inline gap="xs" align="center">
      {verbs.requeue && (
        <IconButton size="sm" icon={<RedoIcon />} aria-label={`Requeue ${job.title}`} title="Requeue"
          onClick={() => onRequeue(job)} data-testid="job-requeue" />
      )}
      {verbs.cancel && (
        <ConfirmButton size="sm" variant="secondary" tone="destructive" label="Cancel"
          question={job.status === 'running' ? 'Stop this running job?' : 'Take this job off the queue?'}
          confirmLabel="Cancel job"
          onConfirm={async () => { if (await cancelQueueJob(job)) onCancelled(job); }}
          data-testid="job-cancel" />
      )}
    </Inline>
  );
}

/** POST /api/bots/runs/:id/cancel (ledger W-6); true when the run was cancelled. Says why in a toast when not. */
export async function cancelDispatchedRun(run: Pick<DispatchedRun, 'id'>, label: string): Promise<boolean> {
  const res = await writeJson<{ cancelled: boolean; releasedHold?: string | null }>(`/api/bots/runs/${encodeURIComponent(run.id)}/cancel`, 'POST');
  if (!res.ok || !res.data?.cancelled) {
    toastError(null, 'Cancel failed', res.error ?? `HTTP ${res.status}`);
    return false;
  }
  toastSuccess(null, 'Run cancelled', res.data.releasedHold ? `${label}: its spend hold was released.` : label);
  return true;
}

/** Cancel, confirmed in place, on a dispatched run the server says this viewer may stop. */
export function DispatchedRunActions({ run, label, onCancelled }: { run: DispatchedRun; label: string; onCancelled: () => void }) {
  if (!run.mayCancel) return null;
  return (
    <ConfirmButton size="sm" variant="secondary" tone="destructive" label="Cancel"
      question="Stop this run and release its spend hold?"
      confirmLabel="Cancel run"
      onConfirm={async () => { if (await cancelDispatchedRun(run, label)) onCancelled(); }}
      data-testid="run-cancel" />
  );
}

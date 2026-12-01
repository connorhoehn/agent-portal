// A queue row's own verbs (ledger W-6): Requeue on a failed or cancelled job and
// Cancel, confirmed in place, on one in flight, each shown only where the server
// says this viewer may (`mayRequeue`, `mayCancel`; middleware lib/job-authority.ts).

import { ConfirmButton, IconButton, Inline, RedoIcon } from '@connorhoehn/ui-components/shared';
import { toastError, toastSuccess } from '../../lib/toastStore';
import { writeJson } from '../../lib/writeJson';
import { jobRowVerbs } from './jobVerbs';
import type { Job } from './workShared';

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

// Start a runbook dry-run (POST /api/pipelines/definitions/:id/dry-run) and
// answer the money brakes it shares with dispatch-work: a 409 names its gate
// and the ONE confirm flag that re-sends the write past that gate, so the
// confirmation a person gives can only ever confirm the fence they were shown.

import { useState } from 'react';
import { writeJson } from '../../lib/writeJson';
import { toastError, toastPending, toastSuccess } from '../../lib/toastStore';
import { dryRunQueuedNote, type DryRunRecord } from '../../lib/pipelineDefinitions';

interface DryRunResponse { run: DryRunRecord; jobId: string; brakes: string[] }

export interface PendingConfirm { definitionId: string; title: string; message: string; flags: Record<string, true> }

/** Where the write goes: a definition's dry-run, or (PL-2) a failed or cancelled run's re-run. */
const DRY_RUN_PATH = (id: string) => `/api/pipelines/definitions/${encodeURIComponent(id)}/dry-run`;
export const RERUN_PATH = (runId: string) => `/api/pipelines/runs/${encodeURIComponent(runId)}/rerun`;

/** What the toasts call the start: a dry-run by default, a re-run of another kind's run (PL-2). */
export interface StartWords { starting: string; started: string; stopped: string; failed: string; note?: (title: string) => string }
const DRY_RUN_WORDS: StartWords = { starting: 'Starting a dry-run', started: 'Dry-run queued', stopped: 'A money brake stopped the dry-run', failed: 'Could not start the dry-run' };
export const RERUN_WORDS: StartWords = {
  starting: 'Starting it again', started: 'Re-run started', stopped: 'A money brake stopped the re-run', failed: 'Could not re-run it',
  note: (title) => `${title} is running again; its new run opens here.`,
};

export function useDryRun(onStarted: (run: DryRunRecord) => void, path: (id: string) => string = DRY_RUN_PATH, words: StartWords = DRY_RUN_WORDS) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  async function send(definitionId: string, title: string, flags: Record<string, true>) {
    setBusy(definitionId);
    const tid = toastPending(words.starting, title);
    const res = await writeJson<DryRunResponse>(path(definitionId), 'POST', flags);
    setBusy(null);
    if (res.ok && res.data) {
      toastSuccess(tid, words.started, words.note ? words.note(title) : dryRunQueuedNote(title, res.data.brakes ?? []));
      onStarted(res.data.run);
      return;
    }
    if (res.status === 409 && res.confirmFlag) {
      toastError(tid, words.stopped, res.error ?? undefined);
      setConfirm({ definitionId, title, message: res.error ?? 'Over budget.', flags: { ...flags, [res.confirmFlag]: true } });
      return;
    }
    toastError(tid, words.failed, res.error ?? undefined);
  }

  return {
    busy,
    confirm,
    start: (definitionId: string, title: string) => void send(definitionId, title, {}),
    confirmNow: () => { if (confirm) { const c = confirm; setConfirm(null); void send(c.definitionId, c.title, c.flags); } },
    dismiss: () => setConfirm(null),
  };
}

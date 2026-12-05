// Step 4 of the Submissions wizard: launch `process-self-assessment` for each committed
// envelope and watch the run ledger for the result. Completion is the RECORD returned by
// GET /runs/:id — never a self-reported "done" from the launch call itself.

import { useEffect, useRef, useState } from 'react';
import { Button, Card, Chip, Inline, MetaLine, Stack, StatusPill } from '@connorhoehn/ui-components/shared';
import { applyRunEvent, launchResponseMessage, RUN_STATUS_PILL_STATE, submissionLabel } from '../secondaryFormat';
import { useTeams } from '../dashboard/useTeams';
import { useAssessmentEvents } from '../knowledge/useAssessmentEvents';
import { RecordLink } from '../../decisions/RecordLink';
import type { CommitResponse, RunRecord, RunStatus } from '../secondaryTypes';
import { useCapabilities } from '../../../lib/capabilities';
import { toastError, toastSuccess } from '../../../lib/toastStore';

const POLL_MS = 4000;
const COMMAND = 'process-self-assessment';

// Label only — the tone (state) is the shared RUN_STATUS_PILL_STATE
// (secondaryFormat.ts), so this can't quietly disagree with RunsPage on what
// "running" reads as, the way this file's own local table used to.
const RUN_STATE_LABEL: Record<RunStatus, string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
};

/**
 * One submission's processing run: Process, its state while it runs (the
 * tenant's events stream folds run events onto it; a poll backs it up), and
 * what processing produced, with a link to the team's scorecard (AT-6, AS-7
 * and AS-43). The wizard's step 4 and the submission's own page both use it.
 */
export function RunCard({ teamId, envelopeId, initialRun = null, onSettled, bare = false }: {
  teamId: string;
  envelopeId: string;
  /** The submission's latest processing run, when the page already knows it. */
  initialRun?: RunRecord | null;
  /** A run finished (completed or failed): the page can refresh what it shows. */
  onSettled?: () => void;
  /** On the submission's own page: no team chip or envelope line, they are the page's header. */
  bare?: boolean;
}) {
  const { can, ready } = useCapabilities();
  const canRun = ready && can('RunAssessmentAgent');
  const { teams } = useTeams(!bare);
  const teamName = teams.find((t) => t.id === teamId)?.name ?? teamId;

  const [run, setRun] = useState<RunRecord | null>(initialRun);
  useEffect(() => { if (initialRun) setRun((prev) => prev ?? initialRun); }, [initialRun]);

  // AT-6 (AS-7): the run's state from the tenant's events stream as it changes.
  const { events } = useAssessmentEvents();
  const applied = useRef(0);
  const settled = useRef<string | null>(null);
  useEffect(() => {
    if (events.length <= applied.current) return;
    const fresh = events.slice(applied.current);
    applied.current = events.length;
    setRun((prev) => (prev ? (fresh.reduce(applyRunEvent, [prev]).find((r) => r.id === prev.id) ?? prev) : prev));
  }, [events]);
  useEffect(() => {
    if (run && run.status !== 'running' && settled.current !== run.id && run.id !== initialRun?.id) {
      settled.current = run.id;
      onSettled?.();
    }
  }, [run, initialRun, onSettled]);
  const [launching, setLaunching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
  }, []);

  function stopPolling() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }

  async function pollOnce(runId: string) {
    try {
      const res = await fetch(`/api/assessment/runs/${encodeURIComponent(runId)}`, { credentials: 'include' });
      if (!res.ok) return;
      const record = (await res.json()) as RunRecord;
      setRun(record);
      if (record.status !== 'running') stopPolling();
    } catch {
      // Transient — the interval tries again on the next tick.
    }
  }

  async function launch() {
    if (!canRun || launching) return;
    setLaunching(true);
    setMessage(null);
    try {
      const res = await fetch('/api/assessment/runs', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: COMMAND, args: { team: teamId, submission: envelopeId }, team_id: teamId }),
      });
      const body = (await res.json().catch(() => ({}))) as { run_id?: string; started_at?: string; error?: string };
      const outcome = launchResponseMessage(res.status, body.error);
      if (!outcome.ok || !body.run_id) {
        setMessage(outcome.message);
        toastError(null, 'Run not started', outcome.message);
        return;
      }
      toastSuccess(null, 'Run started', `Processing ${teamName}'s ${submissionLabel(envelopeId).toLowerCase()}.`);
      setRun({
        id: body.run_id,
        command: COMMAND,
        args: { submission: envelopeId },
        team_id: teamId,
        status: 'running',
        started_at: body.started_at ?? new Date().toISOString(),
        finished_at: null,
      });
      stopPolling();
      pollRef.current = setInterval(() => void pollOnce(body.run_id!), POLL_MS);
    } catch (err) {
      const msg = (err as Error).message || "Couldn't start the run.";
      setMessage(msg);
      toastError(null, 'Run not started', msg);
    } finally {
      setLaunching(false);
    }
  }

  const status = run?.status ?? null;

  return (
    <Card padding="md" data-testid="submission-run-card" data-status={status ?? 'none'}>
      <Inline align="center" gap="sm" className="mb-2">
        {!bare && <Chip tone="neutral">{teamName}</Chip>}
        {!bare && <MetaLine size="xs" items={[submissionLabel(envelopeId)]} />}
        {status && <StatusPill state={RUN_STATUS_PILL_STATE[status]} label={RUN_STATE_LABEL[status]} size="sm" />}
      </Inline>

      {status === 'completed' ? (
        <Stack gap="xs">
          <Stack gap="none" className="text-sm text-text-secondary" data-testid="submission-run-summary">{run?.summary ?? 'Processing complete — results are on the team\'s record.'}</Stack>
          <RecordLink to={`/assessment/teams/${encodeURIComponent(teamId)}`} data-testid="submission-run-scorecard">Open the team&apos;s scorecard</RecordLink>
        </Stack>
      ) : status === 'failed' ? (
        <Stack gap="none" className="text-sm font-semibold text-danger">{run?.error ?? 'The processing run failed. See Activity for details.'}</Stack>
      ) : status === 'running' ? (
        <Stack gap="none" className="text-sm text-text-secondary">
          {run?.progress?.phase ?? 'Running'}
          {run?.progress?.detail ? ` — ${run.progress.detail}` : '…'}
        </Stack>
      ) : (
        <Stack gap="none" className="text-sm text-text-tertiary">Not started yet.</Stack>
      )}

      {message && <Stack gap="none" className="mt-1 text-xs font-semibold text-danger">{message}</Stack>}

      {canRun && status !== 'running' && (
        <Inline className="mt-3">
          <Button onClick={() => void launch()} disabled={launching}>
            {launching ? 'Starting…' : status === 'completed' ? 'Process again' : 'Process submission'}
          </Button>
        </Inline>
      )}
    </Card>
  );
}

interface RunPromptStepProps {
  commit: CommitResponse;
  onStartOver: () => void;
}

export default function RunPromptStep({ commit, onStartOver }: RunPromptStepProps) {
  return (
    <Stack gap="md">
      <Inline align="center" justify="between" gap="sm">
        <Stack gap="none" className="text-sm text-text-secondary">
          Process each submission — this watches its run and shows the record&apos;s status when it lands.
        </Stack>
        <Button variant="secondary" onClick={onStartOver}>Start over</Button>
      </Inline>
      <Stack gap="sm">
        {commit.results
          .filter((r) => !r.skipped)
          .map((result) => (
            <RunCard key={result.envelope_id} teamId={result.team_id} envelopeId={result.envelope_id} />
          ))}
      </Stack>
    </Stack>
  );
}

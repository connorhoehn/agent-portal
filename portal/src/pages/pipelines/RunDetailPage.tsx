// /pipelines/runs/:id — one Run: its context, its Steps, its Artifacts and
// its Events. Reads
// /api/pipelines/runs/:id(/steps|/events); the parts are shared with the orgiq
// bot detail page (components/runs/PipelineRunParts.tsx), which reads the same
// run through the /api/runs façade.
//
// `apiBase="/api/runs"` reads the orgiq façade with no Cancel (/iq/runs/:id is its own page now,
// pages/iq/RunPage.tsx): cancelling is the pipelines tenant's verb
// (POST /api/pipelines/runs/:id/cancel, CancelRun — operator and
// pipeline-admin; author is forbidden it by the separation of duties).
//
// On the pipelines door the run is a realtime context (realtime-parity gap 3):
// `pipelines:run:<id>` carries its discussion and its huddle lobby, admitted by
// the BFF gateway with this page's REST read authority (ViewPipelines in the
// active pipelines tenant, and the run existing now). The footer reads
// "<run> huddle"; Huddle opens the run's call, Message focuses the Discussion.

import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Button, ConfirmButton, DetailSection, EmptyState, Inline, InlineAlert, LoadingState, MetaLine, PlayCircleIcon, Stack, Tabs } from '@connorhoehn/ui-components/shared';
import { CollectionRecordFrame } from '../../components/collections/CollectionRecordFrame';
import { useFetch } from '../../hooks/useFetch';
import { relativeTime } from '../../lib/relativeTime';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useCapabilities } from '../../lib/capabilities';
import { writeJson } from '../../lib/writeJson';
import { toastSuccess } from '../../lib/toastStore';
import { isTerminalRun } from './runActions';
import { RERUN_PATH, RERUN_WORDS, useDryRun } from './useDryRun';
import { RESTARTED_WHERE, canRerun, definitionHref } from '../../lib/pipelineDefinitions';
import { kindLabel, runHref, runStatusChip, runsQuery, type DefinitionKind, type RunListResponse } from '../../lib/pipelineRuns';
import { useGatewayOptional } from '@connorhoehn/realtime-modules/client';
import { PipelineDiscussion, PipelinePresence } from './PipelineRealtime';
import { useCallBlock } from '../../lib/conversationCall';
import { PipelineRunLive } from './PipelineRunLive';
import { RunReportDecks } from './decks/RunReportDecks';
import { ChannelActivity } from '../../components/ChannelActivity';
import { WorkGraphActivity } from '../../components/work-graph/WorkGraphActivity';
import { recordedRunActivity } from './recordedEvents';
import { eventsSource, runChannel } from './pipelinesRealtime';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { RunTimeline } from '../../components/runs/RunTimeline';
import { DecidedSteps } from './DecidedSteps';
import {
  PipelineRunArtifacts, PipelineRunStatusChip, PipelineRunSteps, PipelineRunSummary, usePipelineRun,
} from '../../components/runs/PipelineRunParts';

export interface RunDetailPageProps {
  /** Where the run is read: the pipelines tenant's own routes, or a tenant façade. */
  apiBase?: string;
  /** The list this run belongs to (the Back link). */
  listPath?: string;
  /** Offer Cancel to CancelRun holders — only on the pipelines tenant's own door. */
  cancelable?: boolean;
  /** Presence and the run discussion — pipelines tenant only: the gateway admits `pipelines:*` channels to its grant holders. */
  realtime?: boolean;
}

export default function RunDetailPage({ apiBase = '/api/pipelines/runs', listPath = '/pipelines/runs', cancelable = true, realtime = cancelable }: RunDetailPageProps) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can } = useCapabilities();
  const [searchParams, setSearchParams] = useSearchParams();
  const onActivity = searchParams.get('tab') === 'activity' && realtime;
  const setRunTab = (next: string) => setSearchParams(prev => { const p = new URLSearchParams(prev); if (next === 'activity') p.set('tab', next); else p.delete('tab'); return p; });
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const runId = id ?? null;
  const { run, artifacts, rerunRefusal, steps, error, loading, eventsUrl, refresh } = usePipelineRun(apiBase, runId);
  // PL-2: a failed or cancelled dry-run, bot run, agent job or assessment command is re-run here,
  // through its own start path and money checks; the new run opens in its place.
  const rerun = useDryRun((next) => navigate(runHref(listPath, next.id)), RERUN_PATH, RERUN_WORDS);
  // The event stream is the gateway's while it is connected; the BFF's SSE is the offline fallback only.
  const live = eventsSource(useGatewayOptional()?.connectionState) === 'gateway';
  const recorded = useMemo(() => (run ? recordedRunActivity(run, steps) : []), [run, steps]);
  // The runs list as the flush rail beside the record (ledger S-13, the one record frame): the list's 200 latest
  // runs grouped by status, found by title; a row reopens a run in place.
  const [query, setQuery] = useState('');
  const list = useFetch<RunListResponse>(`${apiBase}${runsQuery({ limit: 200 })}`, 30_000);
  const listed = (list.data?.runs ?? []).filter((r) => !query.trim() || r.context.title.toLowerCase().includes(query.trim().toLowerCase()));
  const statuses = [...new Set(listed.map((r) => r.status))];
  const frame = (record: ReactNode, extra: { badge?: ReactNode; actions?: ReactNode; conversation?: ReactNode } = {}) => (
    <CollectionRecordFrame
      title="Runs" description={run?.context.title ?? 'One run: its context, its steps, what it produced and its events.'}
      listTitle="Runs" listLabel="runs" {...(list.data ? { count: listed.length } : {})}
      search={{ value: query, onChange: setQuery, placeholder: 'Find a run' }}
      groups={statuses.map((st) => ({ id: st, title: runStatusChip(st).label, count: listed.filter((r) => r.status === st).length }))}
      rows={listed.map((r) => ({ id: r.id, groupId: r.status, title: r.context.title,
        subline: [kindLabel(r.context.kind), r.startedAt ? relativeTime(r.startedAt) : null].filter(Boolean).join(' · ') }))}
      currentId={runId} onOpen={(next) => navigate(runHref(listPath, next))}
      loading={list.isLoading && !list.data} error={list.error} onRetry={list.refresh}
      narrow={{ onBack: () => navigate(listPath), backLabel: 'All runs' }}
      railType="app" data-testid="pipeline-run-frame" {...extra}>
      {record}
    </CollectionRecordFrame>
  );
  // The trail reads the run's title once it loads, not "Runs › Runs".
  useCrumbLabel(id, run?.context.title);
  // The run's huddle: its lobby is the run's channel; the footer's Huddle walks into it.
  useCallBlock(realtime && run ? runChannel(run.id) : null, { enabled: false,
    bind: { title: `${run?.context.title ?? 'Run'} huddle`, ...(can('ViewPipelines') ? {} : { blockedReason: 'Your current role cannot read this run' }) } });

  if (error && !run) {
    const notFound = /404|not found|No run/i.test(error);
    return frame(
      <Stack gap="md" data-testid="pipeline-run-missing">
        {notFound ? (
          <EmptyState align="start" title="Run not found" description={`No run with id ${runId ?? ''} — it may belong to a source that was pruned.`} />
        ) : (
          <UnavailableNotice error={error} what="this run" source="Runs are projected from the jobs, bot runs and commands tables" onRetry={refresh} />
        )}
      </Stack>,
    );
  }
  if (!run) return frame(<LoadingState label={loading ? 'Loading run…' : 'Loading…'} />);

  // Absent (not disabled) for a role without CancelRun, and for a finished run.
  const canCancel = cancelable && can('CancelRun') && !isTerminalRun(run.status);
  const cancel = async () => {
    setCancelling(true);
    setCancelError(null);
    const res = await writeJson<{ status: string }>(`${apiBase}/${encodeURIComponent(run.id)}/cancel`, 'POST');
    setCancelling(false);
    if (!res.ok) { setCancelError(res.error); return; }
    // PA-26: the cancel says so, by name, and the run reads cancelled.
    toastSuccess(null, 'Run cancelled', `${run.context.title} is recorded as cancelled.`);
    refresh();
  };

  const actions = (canCancel || realtime) ? (
    <Inline gap="sm" align="center">
      {realtime && <PipelinePresence channel={runChannel(run.id)} />}
      {canCancel && (
        // Confirmed in place, never a modal: it goes through the run's source, a queued or claimed job or a running
        // assessment command; anything else is stopped where it runs, and the ledger says so.
        <ConfirmButton size="sm" variant="secondary" tone="destructive" label="Cancel run" question="Cancel this run?" confirmLabel="Cancel run" cancelLabel="Keep it"
          busy={cancelling} onConfirm={cancel} data-testid="pipeline-run-cancel" />
      )}
    </Inline>
  ) : undefined;

  return frame(
    <>
      {cancelError && <InlineAlert tone="error" onDismiss={() => setCancelError(null)}>{cancelError}</InlineAlert>}
      {realtime && (
        // shrink-0: the tab strip clips its own overflow, so as a flex child of this h-full column it was squeezed to 1px
        // (the tabs existed but could not be seen or clicked) whenever the sections below were taller than the pane.
        <Stack gap="none" className="shrink-0">
          <Tabs idPrefix="run" aria-label="Run views" size="sm" value={onActivity ? 'activity' : 'run'} onValueChange={setRunTab}
            items={[{ id: 'run', label: 'Run' }, { id: 'activity', label: 'Activity' }]} />
        </Stack>
      )}
      {/* The run's own activity graph (steps, approvals you may decide, decks, your agent flows):
          the same projection and stream as /pipelines/activity, scoped to this run. Pipelines door only.
          Its own tab, full height — the same pattern as the initiative and the team scorecard. */}
      {onActivity && (
        <Stack gap="none" className="h-[calc(100vh-14rem)] min-h-[24rem]" data-testid="pipeline-run-activity">
          <WorkGraphActivity subject={{ kind: 'run', id: run.id }} cursorChannel={runChannel(run.id)} title={run.context.title} mode="full" className="h-full min-h-0 w-full" />
        </Stack>
      )}
      {!onActivity && (
        <Stack gap="md">
        <DetailSection as="h2" first title="Run" data-testid="pipeline-run">
          <PipelineRunSummary run={run} />
        </DetailSection>
        {cancelable && isTerminalRun(run.status) && (run.status !== 'completed' || run.context.kind === 'runbook') && (
          // PL-2: what happens next to a finished run, and where — never a dead end.
          <DetailSection as="h2" title="Next step" data-testid="pipeline-run-next-step">
            <Stack gap="sm">
              {run.status === 'completed' ? (
                <MetaLine size="sm" tone="secondary" items={['A passed dry-run is promoted to a skill from its workflow\'s page, by an operator or pipeline admin.']} />
              ) : run.status === 'rejected' ? (
                <MetaLine size="sm" tone="secondary" items={['A person rejected this run at a step; it is not re-run as it stands.']} />
              ) : (
                <MetaLine size="sm" tone="secondary" items={[canRerun(run) ? RESTARTED_WHERE[run.context.kind as DefinitionKind] : 'This run is started again where it was asked for, not from Pipelines.']} />
              )}
              {rerun.confirm && (
                <InlineAlert tone="warning" onDismiss={rerun.dismiss} data-testid="pipeline-run-rerun-confirm">{rerun.confirm.message}</InlineAlert>
              )}
              <Inline gap="sm" align="center">
                {canRerun(run) && can('RunPipeline') && !rerunRefusal && (
                  <Button size="sm" variant="primary" disabled={rerun.busy === run.id} data-testid="pipeline-run-rerun"
                    onClick={() => (rerun.confirm ? rerun.confirmNow() : rerun.start(run.id, run.context.title))}>
                    <PlayCircleIcon />{rerun.confirm ? 'Re-run anyway' : 'Re-run'}
                  </Button>
                )}
                {run.context.kind === 'runbook' && (
                  <Button size="sm" variant="secondary" data-testid="pipeline-run-open-workflow" onClick={() => navigate(definitionHref(run.definitionId))}>Open the workflow</Button>
                )}
              </Inline>
              {canRerun(run) && !can('RunPipeline') && <MetaLine size="xs" tone="secondary" items={['An author or operator re-runs it.']} />}
              {canRerun(run) && can('RunPipeline') && rerunRefusal && <MetaLine size="xs" tone="secondary" items={[rerunRefusal]} data-testid="pipeline-run-rerun-refused" />}
            </Stack>
          </DetailSection>
        )}
        <DetailSection as="h2" title="Steps" hint={`${steps.length}`} data-testid="pipeline-steps">
          <PipelineRunSteps steps={steps} />
        </DetailSection>
        {cancelable && (
          // PA-27: the steps of this run a person decided from Pipelines, with the reason.
          <DetailSection as="h2" title="Decisions" data-testid="pipeline-run-decisions">
            <DecidedSteps runId={run.id} />
          </DetailSection>
        )}
        <DetailSection as="h2" title="Artifacts" hint={`${artifacts.length}`} data-testid="pipeline-artifacts">
          <PipelineRunArtifacts artifacts={artifacts} steps={steps} />
        </DetailSection>
        {cancelable && <RunReportDecks runId={run.id} runTitle={run.context.title} />}
        {realtime && live && <PipelineRunLive key={run.id} runId={run.id} pipelineId={run.definitionId ?? ''} recordedStatus={run.status} onMoved={refresh} />}
        {realtime && live ? (
          <ChannelActivity as="h2" channel={runChannel(run.id)} title="Events" recorded={recorded} visibleCount={8} data-testid="pipeline-events" />
        ) : (
          <DetailSection as="h2" title="Events" data-testid="pipeline-events">
            {/* Gateway offline (or a tenant façade with no gateway channel): the
                run's SSE stream, recorded history replayed then live frames. */}
            <RunTimeline
              boxId={null}
              src={eventsUrl}
              title="EVENT STREAM"
              maxHeightClass="max-h-[360px]"
              emptyHint="Event-catalog frames (pipeline:run:*, pipeline:step:*) stream here as the run moves."
            />
          </DetailSection>
        )}
        </Stack>
      )}
    </>,
    {
      badge: <PipelineRunStatusChip status={run.status} />,
      ...(actions ? { actions } : {}),
      // The run's discussion is the record's conversation, at the column's full width after the record, so its
      // composer is the column's last content with nothing laid out below it.
      ...(realtime && !onActivity ? { conversation: (
        <DetailSection as="h2" title="Discussion" data-testid="pipeline-run-discussion">
          <PipelineDiscussion channel={runChannel(run.id)} focusTarget dock />
        </DetailSection>
      ) } : {}),
    },
  );
}

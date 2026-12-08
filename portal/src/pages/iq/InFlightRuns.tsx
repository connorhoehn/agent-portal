// Runs › In flight (ledger W-6): what is running or waiting right now, the same
// live sources the Inbox and the header count: the queue's queued, claimed and
// running jobs (/api/work/jobs) and the runs dispatched from initiative work
// items (/api/bots/active-runs). Each row carries Cancel, confirmed in place,
// where the server says this viewer may (`mayCancel`).

import { useNavigate } from 'react-router';
import { Chip, DataTable, PageSection, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { useWorkEvents } from '../../hooks/useWorkEvents';
import { usePeopleNames } from '../../hooks/usePageCalls';
import { relativeTime } from '../../lib/relativeTime';
import { ACTIVE_RUNS_URL, dispatchedRunLabel, type DispatchedRun } from '../work/dispatchedRuns';
import { inFlightJobs } from '../work/jobVerbs';
import { DispatchedRunActions, JobRowActions } from '../work/JobRowActions';
import { JobStatusPill, type Job } from '../work/workShared';

interface FlightRow {
  id: string;
  title: string;
  state: 'queue' | 'dispatched';
  job: Job | null;
  run: DispatchedRun | null;
  startedAt: string;
  who: string;
  href: string;
}

export function InFlightRuns() {
  const navigate = useNavigate();
  const nameOf = usePeopleNames();
  const jobs = useFetch<{ jobs: Job[] }>('/api/work/jobs?limit=100', 8_000);
  const dispatched = useFetch<{ runs: DispatchedRun[] }>(ACTIVE_RUNS_URL, 10_000, { share: true });
  useWorkEvents(() => { jobs.refresh(); dispatched.refresh(); });

  const rows: FlightRow[] = [
    ...inFlightJobs(jobs.data?.jobs ?? []).map((j): FlightRow => ({
      id: `job:${j.id}`, title: j.title, state: 'queue', job: j, run: null, startedAt: j.createdAt,
      who: j.botName ?? (j.createdBy ? nameOf(j.createdBy.replace(/ \(requeue of .*\)$/, '')) : 'Unknown'),
      href: `/iq/runs/${encodeURIComponent(j.id)}`,
    })),
    ...(dispatched.data?.runs ?? []).map((r): FlightRow => ({
      id: `run:${r.id}`, title: dispatchedRunLabel(r), state: 'dispatched', job: null, run: r, startedAt: r.startedAt,
      who: r.dispatchedByName ?? (r.trigger === 'manual' || r.trigger === 'marketplace' ? 'Dispatched from the work item' : r.trigger),
      href: r.projectId && r.workItemId ? `/iq/projects/${encodeURIComponent(r.projectId)}?tab=work&item=${encodeURIComponent(r.workItemId)}` : '/iq/work/queue',
    })),
  ];

  const columns: DataTableColumn<FlightRow>[] = [
    { key: 'title', header: 'Run', render: (r) => r.title },
    { key: 'state', header: 'State', render: (r) => (r.job ? <JobStatusPill status={r.job.status} /> : <Chip size="sm" tone="info">Running</Chip>) },
    { key: 'who', header: 'Who', render: (r) => r.who },
    { key: 'startedAt', header: 'Started', numeric: true, render: (r) => relativeTime(r.startedAt) },
  ];

  const error = jobs.error ?? dispatched.error;
  return (
    <PageSection size="sm" title="In flight" count={rows.length} data-testid="iq-runs-in-flight"
      description="Queued and running now: queue jobs and runs dispatched from initiative work items.">
      <DataTable
        narrow
        data={rows}
        columns={columns}
        keyField={(r) => r.id}
        loading={(!jobs.data && !jobs.error) || (!dispatched.data && !dispatched.error)}
        onRowClick={(r) => navigate(r.href)}
        // The row's own verbs sit in the table's action slot, so a click on Cancel never opens the row.
        rowActions={(r) => (r.job
          ? <JobRowActions job={r.job} onRequeue={() => navigate(r.href)} onCancelled={() => jobs.refresh()} />
          : r.run ? <DispatchedRunActions run={r.run} label={r.title} onCancelled={() => { dispatched.refresh(); jobs.refresh(); }} /> : null)}
        emptyMessage={error ? `Could not read what is running: ${error}` : 'Nothing is running or queued.'}
        data-testid="iq-runs-in-flight-table"
      />
    </PageSection>
  );
}

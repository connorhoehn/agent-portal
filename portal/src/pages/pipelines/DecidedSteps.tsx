// PA-27: the steps a person decided from Pipelines, newest first — who decided,
// how, when and why (a rejection always says why). Read from
// GET /api/pipelines/decisions; the Approvals page lists every one in view, a
// run's page only its own.

import { Chip, DataTable, InlineAlert, Stack, T, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { RecordLink } from '../decisions/RecordLink';
import { runHref } from '../../lib/pipelineRuns';
import { relativeTime } from '../../lib/relativeTime';

export interface DecidedStep {
  id: string; approvalId: string; runId: string | null; stepId: string; title: string;
  decision: 'approve' | 'reject'; note: string | null; decidedThrough: string; outcome: string | null;
  decidedBy: string | null; decidedByName: string | null; decidedAt: string;
}

interface DecisionsResponse { decisions: DecidedStep[]; total: number; unavailable: Array<{ source: string; error: string }> }

const COLUMNS: DataTableColumn<DecidedStep>[] = [
  { key: 'title', header: 'Step', wrap: 'prose', maxWidth: '18rem', render: (d) => d.title },
  {
    key: 'decision', header: 'Decision', width: '112px',
    render: (d) => <Chip tone={d.decision === 'approve' ? 'success' : 'danger'} size="xs">{d.decision === 'approve' ? 'Approved' : 'Rejected'}</Chip>,
  },
  { key: 'note', header: 'Reason', wrap: 'prose', maxWidth: '16rem', render: (d) => (d.note ? d.note : <T size="sm" tone="tertiary">No note</T>) },
  { key: 'by', header: 'Decided by', render: (d) => d.decidedByName ?? 'not recorded' },
  {
    key: 'decidedAt', header: 'When', numeric: true, sortable: true,
    compare: (x, y) => x.decidedAt.localeCompare(y.decidedAt),
    render: (d) => relativeTime(d.decidedAt),
  },
];

/** The decided list: every step in view, or one run's (`runId`). */
export function DecidedSteps({ runId, refreshKey }: { runId?: string; onOpenRun?: (runId: string) => void; refreshKey?: number }) {
  const url = `/api/pipelines/decisions${runId ? `?runId=${encodeURIComponent(runId)}` : ''}${refreshKey ? `${runId ? '&' : '?'}r=${refreshKey}` : ''}`;
  const { data, error, isLoading, refresh } = useFetch<DecisionsResponse>(url, 30_000);
  // F-3: a failed read is a failure with a retry, never an empty table; a partial read says what is missing.
  if (error && !data) return <UnavailableNotice error={error} what="the decided steps" source="Decisions are recorded in pipeline_decisions" onRetry={refresh} />;
  // F-10: the run opens from a link in its own column, so a decision with no run is not a dead clickable row.
  const columns: DataTableColumn<DecidedStep>[] = runId ? COLUMNS : [...COLUMNS, {
    key: 'run', header: 'Run',
    render: (d) => (d.runId ? <RecordLink to={runHref('/pipelines/runs', d.runId)}>Open run</RecordLink> : <T size="sm" tone="tertiary">No run</T>),
  }];
  return (
    <Stack gap="sm">
      {(data?.unavailable.length ?? 0) > 0 && (
        <InlineAlert tone="warning">{`Not every source could be read (${data!.unavailable.map((u) => u.source).join(', ')}), so some decisions are missing below, not absent.`}</InlineAlert>
      )}
      <DataTable narrow
        data-testid={runId ? 'pipeline-run-decisions-table' : 'pipelines-decided-table'}
        data={data?.decisions ?? []}
        columns={columns}
        keyField={(d) => d.id}
        loading={isLoading && !data}
        pageSize={10}
        emptyMessage={runId ? 'No step of this run was decided from Pipelines.' : 'Nothing has been decided from Pipelines yet.'}
      />
    </Stack>
  );
}

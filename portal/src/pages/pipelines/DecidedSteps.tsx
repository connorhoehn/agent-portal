// PA-27: the steps a person decided from Pipelines, newest first — who decided,
// how, when and why (a rejection always says why). Read from
// GET /api/pipelines/decisions; the Approvals page lists every one in view, a
// run's page only its own.

import { Chip, DataTable, T, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { relativeTime } from '../../lib/relativeTime';

export interface DecidedStep {
  id: string; approvalId: string; runId: string | null; stepId: string; title: string;
  decision: 'approve' | 'reject'; note: string | null; decidedThrough: string; outcome: string | null;
  decidedBy: string | null; decidedByName: string | null; decidedAt: string;
}

interface DecisionsResponse { decisions: DecidedStep[]; total: number; unavailable: Array<{ source: string; error: string }> }

const COLUMNS: DataTableColumn<DecidedStep>[] = [
  { key: 'title', header: 'Step', render: (d) => <T size="sm" title={d.title} className="block max-w-[18rem] truncate">{d.title}</T> },
  {
    key: 'decision', header: 'Decision', width: '112px',
    render: (d) => <Chip tone={d.decision === 'approve' ? 'success' : 'danger'} size="xs">{d.decision === 'approve' ? 'Approved' : 'Rejected'}</Chip>,
  },
  { key: 'note', header: 'Reason', render: (d) => { const t = d.note ?? 'No note'; return <T size="sm" tone={d.note ? 'primary' : 'tertiary'} title={t} className="block max-w-[16rem] truncate">{t}</T>; } },
  { key: 'by', header: 'Decided by', render: (d) => d.decidedByName ?? 'not recorded' },
  {
    key: 'decidedAt', header: 'When', numeric: true, sortable: true,
    compare: (x, y) => x.decidedAt.localeCompare(y.decidedAt),
    render: (d) => relativeTime(d.decidedAt),
  },
];

/** The decided list: every step in view, or one run's (`runId`). */
export function DecidedSteps({ runId, onOpenRun, refreshKey }: { runId?: string; onOpenRun?: (runId: string) => void; refreshKey?: number }) {
  const url = `/api/pipelines/decisions${runId ? `?runId=${encodeURIComponent(runId)}` : ''}${refreshKey ? `${runId ? '&' : '?'}r=${refreshKey}` : ''}`;
  const { data, error, isLoading } = useFetch<DecisionsResponse>(url, 30_000);
  return (
    <DataTable narrow
      data-testid={runId ? 'pipeline-run-decisions-table' : 'pipelines-decided-table'}
      data={data?.decisions ?? []}
      columns={COLUMNS}
      keyField={(d) => d.id}
      loading={isLoading && !data}
      pageSize={10}
      {...(onOpenRun ? { onRowClick: (d: DecidedStep) => { if (d.runId) onOpenRun(d.runId); } } : {})}
      emptyMessage={error ? `The decided steps could not be read: ${error}` : runId ? 'No step of this run was decided from Pipelines.' : 'Nothing has been decided from Pipelines yet.'}
    />
  );
}

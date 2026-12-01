// Inbox › Recently answered (ledger W-6): an answered agent question leaves a
// trace: who answered, when and what, with the question it answered and where
// it came from. The server keeps all three on the consult (answeredBy,
// answeredAt, answer); this lists the latest ones.

import { useNavigate } from 'react-router';
import { DataTable, PageSection, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { usePeopleNames } from '../../hooks/usePageCalls';
import { relativeTime } from '../../lib/relativeTime';
import type { LabConsult } from './workShared';

export const RECENTLY_ANSWERED_LIMIT = 8;

export function RecentlyAnswered() {
  const navigate = useNavigate();
  const nameOf = usePeopleNames();
  const { data, error, isLoading } = useFetch<{ consults: LabConsult[] }>('/api/lab/consults?status=answered', 15_000);
  const rows = (data?.consults ?? []).slice(0, RECENTLY_ANSWERED_LIMIT);
  const columns: DataTableColumn<LabConsult>[] = [
    // Two lines each, the full text on hover: a long question used to push who and when out of the table.
    { key: 'question', header: 'Question', truncate: true, wrap: 'two-lines', render: (c) => c.question },
    { key: 'answer', header: 'Answer', truncate: true, wrap: 'two-lines', render: (c) => c.answer ?? '' },
    { key: 'answeredBy', header: 'Answered by', width: '10rem', render: (c) => (c.answeredBy ? nameOf(c.answeredBy) : 'Unknown') },
    { key: 'answeredAt', header: 'When', numeric: true, width: '7rem', render: (c) => relativeTime(c.answeredAt ?? c.createdAt) },
  ];
  return (
    <PageSection size="sm" title="Recently answered" data-testid="inbox-recently-answered"
      description="Agent questions people answered, with who, when and what.">
      <DataTable narrow data={rows} columns={columns} keyField={(c) => c.id} frameless
        loading={isLoading && !data}
        onRowClick={(c) => navigate(`/iq/work?consult=${encodeURIComponent(c.id)}`)}
        emptyMessage={error ? `Answered questions could not be loaded: ${error}` : 'No answered questions yet.'}
        data-testid="inbox-recently-answered-table" />
    </PageSection>
  );
}

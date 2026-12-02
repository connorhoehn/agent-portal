// A computer session's answered questions (ledger W-14): a question an agent
// asks is tied to the computer session that asked it, not to a dispatched run,
// so its answer — who gave it, when, and what — is shown on that session's
// page (the lab machine's detail on /iq/computers). The run page links here
// when its session asked something (JobDetailPage).

import { DataTable, PageSection, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { usePeopleNames } from '../../hooks/usePageCalls';
import { relativeTime } from '../../lib/relativeTime';
import type { LabConsult } from '../work/workShared';

/** GET /api/lab/consults for one session's answered questions. */
export const sessionAnswersUrl = (sessionId: string) => `/api/lab/consults?status=answered&sessionId=${encodeURIComponent(sessionId)}`;

export function SessionAnswers({ sessionId }: { sessionId: string }) {
  const nameOf = usePeopleNames();
  const { data, error, isLoading } = useFetch<{ consults: LabConsult[] }>(sessionAnswersUrl(sessionId), 15_000);
  const rows = data?.consults ?? [];
  const columns: DataTableColumn<LabConsult>[] = [
    { key: 'question', header: 'Question', truncate: true, wrap: 'two-lines', render: (c) => c.question },
    { key: 'answer', header: 'Answer', truncate: true, wrap: 'two-lines', render: (c) => c.answer ?? '' },
    { key: 'answeredBy', header: 'Answered by', width: '10rem', render: (c) => (c.answeredBy ? nameOf(c.answeredBy) : 'Unknown') },
    { key: 'answeredAt', header: 'When', numeric: true, width: '7rem', render: (c) => relativeTime(c.answeredAt ?? c.createdAt) },
  ];
  return (
    <PageSection size="sm" title="Answered questions" data-testid="computer-session-answers"
      description="What this session asked, and who answered, when and what.">
      <DataTable narrow data={rows} columns={columns} keyField={(c) => c.id} frameless
        loading={isLoading && !data}
        emptyMessage={error ? `Answered questions could not be loaded: ${error}` : 'This session has asked nothing that was answered.'}
        data-testid="computer-session-answers-table" />
    </PageSection>
  );
}

// /pipelines/decks — every run report deck, table first (as Assessment's review decks list is): one search row,
// the table above the fold, New run report (a page) in the header. A run's own decks stay on its page too. Delete is
// the builder's alone and confirms in place in the row (K-1).

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, CollectionPage, ConfirmButton, Inline, useToast } from '@connorhoehn/ui-components/shared';
import { useFlushTrailItems } from '../../../components/shell/FlushPage';
import { useFetch } from '../../../hooks/useFetch';
import { useCapabilities } from '../../../lib/capabilities';
import { relativeTime } from '../../../lib/relativeTime';
import { deleteRunDeck, filterRunDecks, runColumnLabel, runDeckPaths, type RunDeckSummary } from './pipelineDecksApi';

export default function RunReportsListPage() {
  const navigate = useNavigate();
  const { can } = useCapabilities();
  const breadcrumbs = useFlushTrailItems();
  const [query, setQuery] = useState('');
  const { data, error, isLoading, refresh } = useFetch<RunDeckSummary[]>(runDeckPaths.list());
  const rows = filterRunDecks(data ?? [], query);
  const { toast } = useToast();
  const remove = async (deck: RunDeckSummary) => {
    try {
      await deleteRunDeck(deck.id);
      toast(`Deleted "${deck.title}"`, { type: 'success' });
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'The deck could not be deleted.', { type: 'error' });
    }
  };
  return (
    <CollectionPage<RunDeckSummary>
      title="Run reports" description="Report decks built from pipeline runs." breadcrumbs={breadcrumbs} data-testid="pipelines-run-reports"
      headerActions={can('RunPipeline') ? <Button size="sm" variant="primary" onClick={() => navigate(runDeckPaths.newPage())} data-testid="run-deck-new-open">New run report</Button> : undefined}
      toolbar={{ label: 'Run report filters', search: { value: query, onChange: setQuery, placeholder: 'Search run reports', 'aria-label': 'Search run reports' }, onRefresh: refresh, refreshing: isLoading }}
      loading={isLoading && !data} error={error ? 'The run reports could not be loaded.' : undefined} onRetry={refresh}
      table={{
        data: rows, keyField: (d) => d.id, pageSize: 25, 'data-testid': 'pipelines-run-reports-table',
        onRowClick: (d) => navigate(runDeckPaths.page(d.id)),
        emptyMessage: query ? 'No run reports match.' : 'No run reports yet. Open a run and build one, or choose New run report.',
        columns: [
          { key: 'title', header: 'Deck', render: (d) => d.title },
          { key: 'run', header: 'Run', render: runColumnLabel },
          { key: 'version', header: 'Latest', render: (d) => d.latestRevision?.label ?? '—' },
          { key: 'updated', header: 'Updated', numeric: true, render: (d) => (d.updatedAt ? relativeTime(d.updatedAt) : '—') },
        ],
        rowActionsHeader: 'Delete', rowActionsHeaderHidden: true,
        rowActions: (d) => (d.owner ? (
          // stopPropagation on the wrapper: the confirm's buttons must not open the row.
          <Inline gap="xs" align="center" justify="end" wrap={false} onClick={(e) => e.stopPropagation()}>
            <ConfirmButton label="Delete" question={`Delete "${d.title}" and its versions?`} confirmLabel="Delete" tone="destructive"
              onConfirm={() => remove(d)} data-testid={`run-deck-delete-${d.id}`} />
          </Inline>
        ) : null),
      }}
    />
  );
}

// Runbooks → Library: the list rail grouped by scope (Org / Initiatives / Repositories / Tools) and the
// runbook beside it as a page (/iq/runbooks/:id). The composer docks under the column.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router';
import { WorkListFilters } from '@connorhoehn/ui-components';
import { Button, EmptyState, FilterPopover, Stack } from '@connorhoehn/ui-components/shared';
import { EvidenceLine } from './EvidenceLine';
import { RunbookRecord } from './RunbookRecord';
import { RunbooksListFrame } from './RunbooksListFrame';
import type { RunbooksOutletContext } from './RunbooksModule';
import { STATUS_FILTERS, libraryCommandAdapter, libraryGroups, libraryRows, runbookHref } from './runbooksModel';
import type { RunbookRow } from './types';
import { NewRunbookForm } from './NewRunbookForm';
import { mostRecentId } from './emptyPick';
import { draftFromParams } from './obstaclesModel';
import { useFetch } from '../../hooks/useFetch';
import { useRunbookNames } from './useRunbookNames';

export default function LibraryTab() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { breadcrumbs } = useOutletContext<RunbooksOutletContext>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const feed = useFetch<{ runbooks: RunbookRow[] }>('/api/runbooks?status=draft,published,retired&limit=200', 0);
  const all = feed.data?.runbooks ?? [];
  // "Write a runbook for this" on the obstacles tab arrives as /iq/runbooks?new=1&description=…&scopeKind=…&scopeRef=….
  const [search, setSearch] = useSearchParams();
  const initial = useMemo(() => draftFromParams(search), [search]);
  const [writing, setWriting] = useState(initial !== null);
  useEffect(() => { setWriting(initial !== null); }, [id, initial]);
  const closeForm = () => { setWriting(false); if (initial) setSearch({}, { replace: true }); };
  const names = useRunbookNames();
  const rows = useMemo(() => libraryRows(all, query, status, names), [all, query, status, names]);
  const byId = new Map(all.map((r) => [r.id, r]));
  // Ledger W-10: with none named, open the most recently changed runbook in the list; the placeholder is for an empty list.
  const latest = mostRecentId(rows.map((r) => ({ id: r.id, at: byId.get(r.id)?.updated_at ?? '' })));
  useEffect(() => { if (!id && !writing && latest) navigate(runbookHref(latest), { replace: true }); }, [id, writing, latest, navigate]);

  const commands = libraryCommandAdapter(rows, {
    setQuery, setStatus, refresh: feed.refresh, open: (rid) => navigate(runbookHref(rid)),
  });

  // Like the edit tab, open to anyone in this tenant: the server's SuggestRunbook gate is "signed in", and the proposal changes nothing until a reviewer accepts it.
  return (
    <RunbooksListFrame
      breadcrumbs={breadcrumbs}
      title="Library"
      description="The procedures the fleet follows: read one start to finish, see how it changed, and what happened when runs used it."
      listTitle="Runbooks"
      {...(feed.data ? { count: all.length } : {})}
      listLabel="runbooks"
      query={query}
      onQuery={setQuery}
      searchLabel="Search runbooks"
      filter={(
        <FilterPopover trigger="icon" size="sm" label="Filter" activeCount={status ? 1 : 0} onClear={() => setStatus(null)} panelLabel="Filter runbooks">
          <WorkListFilters
            data-testid="runbooks-filters"
            facets={[{
              id: 'status', label: 'Status',
              options: Object.keys(STATUS_FILTERS).map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1) })),
              selected: status ? [status] : [],
              onChange: (sel) => setStatus(sel.length ? sel[sel.length - 1]! : null),
            }]}
          />
        </FilterPopover>
      )}
      loading={feed.isLoading && !feed.data}
      error={feed.error}
      onRetry={feed.refresh}
      errorWhat="the runbook library"
      errorSource="Runbooks are read from the runbook store"
      groups={libraryGroups(rows)}
      rows={rows.map((r) => ({ id: r.id, groupId: r.groupId, title: r.title, subline: r.subline }))}
      currentId={id ?? null}
      onOpen={(rid) => navigate(runbookHref(rid))}
      emptyTitle="No runbooks yet"
      emptyDescription="Runbooks arrive as accepted proposals: a run or a person suggests one, a reviewer accepts it."
      onClear={() => setQuery('')}
      headerActions={<Button variant="primary" size="sm" onClick={() => setWriting(true)} data-testid="new-runbook-open-form">New runbook</Button>}
      emptyAction={{ label: 'New runbook', onAction: () => setWriting(true) }}
      storageKey="runbooks.library.groups"
      footerNote={feed.data ? `${rows.length} of ${all.length} runbooks` : 'Loading…'}
      commands={commands}
      data-testid="runbooks-library"
    >
      {writing ? (
        <NewRunbookForm key={search.toString()} onClose={closeForm} initial={initial} />
      ) : id ? (
        <RunbookRecord key={id} id={id} summary={byId.get(id) ?? null} onChanged={feed.refresh} onOpen={(href) => navigate(href)} />
      ) : (
        <Stack gap="md" className="w-full max-w-3xl px-6 pb-6">
          <EvidenceLine />
          {feed.isLoading || latest ? <EmptyState title="Loading…" /> : (
            <EmptyState title="No runbooks yet"
              description="Runbooks arrive as accepted proposals. Write the first one, or wait for a run to suggest one; a reviewer accepts it."
              actionLabel="New runbook" onAction={() => setWriting(true)} />
          )}
        </Stack>
      )}
    </RunbooksListFrame>
  );
}

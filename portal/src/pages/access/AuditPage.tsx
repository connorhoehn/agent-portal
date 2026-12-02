// /access/audit — the append-only trail (docs/access-tenant-design.md §4.4):
// every request transition with its actor, before/after and reason, read from
// GET /api/access/audit. The server decides the scope — an access admin sees
// every event, anyone else the events of the requests they may open (the
// record's read rule) — and this page says so in its visible description.
//
// Ledger AC-1: the kind, who acted and a date range filter on the server, and
// Export downloads the same filtered set as CSV from the server (the reader's
// own scope, nothing more). Configuration and review acts are in the trail.

import { ofTotal } from '../../lib/plural';
import { CollectionToolbar, DataTable, DownloadIcon, FormField, Inline, Input, Stack } from '@connorhoehn/ui-components/shared';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { CollectionCommandPage } from '../../components/collections/CollectionCommandPage';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { auditScopeNotice, auditUrl, EVENT_LABELS, eventHref, filterEvents, type AccessEvent, type AccessEventKind, type ItemsResponse } from '../../lib/accessRequests';
import { EVENT_COLUMNS, eventTitle } from './accessColumns';
import { accessCollectionAdapter, resolveAccessTarget } from './accessCollectionCommands';
import { ACCESS_SURFACES } from './accessSurfaces';

const KIND_OPTIONS = [
  { value: '', label: 'Every event' },
  ...(Object.entries(EVENT_LABELS) as Array<[AccessEventKind, string]>).map(([value, label]) => ({ value, label })),
];


export default function AuditPage() {
  const navigate = useNavigate();
  const { session } = useSession();
  const [kind, setKind] = useState('');
  const [actor, setActor] = useState('');
  const [person, setPerson] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [query, setQuery] = useState('');
  const filters = { kind, actor, person, from, to };
  const { data, error, isLoading, refresh } = useFetch<ItemsResponse<AccessEvent>>(auditUrl(filters), 60_000);
  const all = data?.items ?? [];
  // The server filters kind, actor, person and dates; the search narrows what came back.
  const rows = filterEvents(all, query, '');
  // Everyone who has acted in what this reader has seen, so the actor filter keeps its options while it is set.
  const [actors, setActors] = useState<ReadonlyMap<string, string>>(new Map());
  // Ledger AC-6: everyone whose access an event was about, kept the same way.
  const [people, setPeople] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!data) return;
    setActors((prev) => {
      const next = new Map(prev);
      for (const e of data.items) next.set(e.actor?.id ?? 'system', e.actor?.displayName ?? 'The system');
      return next.size === prev.size ? prev : next;
    });
    setPeople((prev) => {
      const next = new Map(prev);
      for (const e of data.items) if (e.person) next.set(e.person.id, e.person.displayName);
      return next.size === prev.size ? prev : next;
    });
  }, [data]);
  const actorOptions = [{ value: '', label: 'Anyone' }, ...[...actors].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label }))];
  const personOptions = [{ value: '', label: 'Anyone' }, ...[...people].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label }))];
  const datesSet = (from ? 1 : 0) + (to ? 1 : 0);
  const scope = auditScopeNotice(session?.role);

  const adapter = accessCollectionAdapter('audit', {
    setQuery, setFilter: setKind, refresh,
    open(target) {
      if (!data || error) throw new Error('Wait for the audit trail to load before opening an event.');
      const e = resolveAccessTarget(target, rows.map((row) => ({ ...row, title: eventTitle(row) })));
      navigate(eventHref(e));
      return e.requestId ? `Opened the request behind “${eventTitle(e)}”. Nothing was changed.` : e.policyId ? `Opened the policy behind “${eventTitle(e)}”. Nothing was changed.` : `Opened the policies; “${eventTitle(e)}” names no policy. Nothing was changed.`;
    },
  });

  const page = ACCESS_SURFACES.audit;
  return (
    <CollectionCommandPage data-testid="access-audit" title={page.title} description={`${page.description} ${scope}`}>
      <Stack gap="none" className="min-h-0 min-w-0 flex-1">
        <Stack gap="md" className="min-h-0 flex-1 overflow-auto px-[var(--ui-page-gutter)]">
          <CollectionToolbar {...{
            label: 'Audit filters',
            search: { value: query, onChange: setQuery, placeholder: 'Search events', 'aria-label': 'Search events' },
            filters: [
              { id: 'kind', label: 'Event', value: kind, onChange: setKind, options: KIND_OPTIONS },
              { id: 'actor', label: 'Who acted', value: actor, onChange: setActor, options: actorOptions },
              { id: 'person', label: 'Whose access', value: person, onChange: setPerson, options: personOptions },
            ],
            filterPanel: {
              activeCount: datesSet,
              onClear: () => { setFrom(''); setTo(''); },
              content: (
                <Inline gap="sm" wrap data-testid="access-audit-dates">
                  <FormField label="From">{(wiring) => <Input {...wiring} type="date" size="sm" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="access-audit-from" />}</FormField>
                  <FormField label="To">{(wiring) => <Input {...wiring} type="date" size="sm" value={to} onChange={(e) => setTo(e.target.value)} data-testid="access-audit-to" />}</FormField>
                </Inline>
              ),
            },
            summary: data ? `${ofTotal(rows.length, all.length, 'event')}` : undefined,
            notices: [scope],
            actions: [{ id: 'export', label: 'Export CSV', icon: <DownloadIcon />, onClick: () => window.location.assign(auditUrl(filters, true)), disabled: !data || !!error, 'data-testid': 'access-audit-export' }],
            onRefresh: refresh, refreshing: isLoading,
          }} />
          {error ? (
            <UnavailableNotice error={error} what="the access audit trail" source="Events are read from access_events, which is append-only" onRetry={refresh} />
          ) : (
            <DataTable narrow
              data-testid="access-audit-table"
              data={rows}
              columns={EVENT_COLUMNS}
              keyField={(e) => e.id}
              loading={isLoading && !data}
              pageSize={25}
              onRowClick={(e) => navigate(eventHref(e))}
              emptyMessage={query.trim() || kind || actor || person || datesSet ? 'No event matches these filters.' : 'No access events have been recorded yet.'}
            />
          )}
        </Stack>
        <CollectionCommandHost adapter={adapter} />
      </Stack>
    </CollectionCommandPage>
  );
}

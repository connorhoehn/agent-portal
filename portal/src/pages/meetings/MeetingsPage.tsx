// /iq/meetings — the meetings the signed-in person attended with Milo present, newest first, one table.
// Read from GET /api/meetings, which only ever returns the caller's own. The first page refreshes every minute; older meetings
// follow the server's `next` cursor with "Load older meetings" under the table (the library table pages only on the client).
import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Chip, DataTable, Inline, T, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { Faces } from './Faces';
import { CollectionCommandPage } from '../../components/collections/CollectionCommandPage';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { collectionCommandAdapter } from '../../components/collections/collectionCommands';
import { useFetch } from '../../hooks/useFetch';
import { responseFailure } from '../../lib/apiFailure';
import { relativeTime } from '../../lib/relativeTime';
import { ASSISTANT_NAME } from '../../lib/meetingAssistantModel';
import { useSession } from '../../lib/auth';
import { MEETINGS_GRAMMAR, meetingsView, resolveMeeting, MEETINGS_URL, facesFor, listenedLabel, listLead, meetingHref, meetingsUrl, mergeMeetings, outcomesLabel, peopleLabel, waitingLabel, type MeetingListRow } from './meetingsModel';

interface MeetingsPage { meetings: MeetingListRow[]; next: number | null }

export default function MeetingsPage() {
  const navigate = useNavigate();
  const { session } = useSession();
  const feed = useFetch<MeetingsPage>(MEETINGS_URL, 60_000);
  // Older pages, loaded on request; `older.next` is the cursor for the page after them (undefined until one was loaded).
  const [older, setOlder] = useState<{ rows: MeetingListRow[]; next: number | null | undefined; loading: boolean; error: string | null }>({ rows: [], next: undefined, loading: false, error: null });
  const loaded = mergeMeetings(feed.data?.meetings ?? [], older.rows);
  // The composer's search and view (AG-16): they narrow the loaded meetings; Load older still pages the server.
  const [query, setQuery] = useState('');
  const [view, setView] = useState('');
  const rows = meetingsView(loaded, query, view);
  const next = older.next === undefined ? feed.data?.next ?? null : older.next;
  const loadOlder = useCallback(async () => {
    if (!next) return;
    setOlder((o) => ({ ...o, loading: true, error: null }));
    try {
      const res = await fetch(meetingsUrl(next), { credentials: 'include' });
      if (!res.ok) throw new Error((await responseFailure(res)).message);
      const page = await res.json() as MeetingsPage;
      setOlder((o) => ({ rows: [...o.rows, ...page.meetings], next: page.next, loading: false, error: null }));
    } catch (err) {
      setOlder((o) => ({ ...o, loading: false, error: `Could not load older meetings: ${err instanceof Error ? err.message : String(err)}` }));
    }
  }, [next]);

  // Meeting (its name; the summary's lead as a quiet second line) · When · Length (Milo's listening) · People · Outcomes, and the
  // "N waiting on you" chip. Every count comes from the server, for this viewer.
  const columns: DataTableColumn<MeetingListRow>[] = [
    { key: 'name', header: 'Meeting', render: (r) => {
      // One line: the name, then the summary's lead, quieter and cut to the cell (its whole text on hover).
      const lead = listLead(r);
      return (
        <Inline gap="sm" wrap={false} className="min-w-0">
          <T size="sm" weight="medium" truncate className="shrink-0 max-w-[16rem]" title={r.callName}>{r.callName}</T>
          {lead && <T size="sm" tone="secondary" truncate className="min-w-0" title={lead} data-testid="iq-meetings-lead">{lead}</T>}
        </Inline>
      );
    } },
    { key: 'when', header: 'When', width: '112px', render: (r) => <T size="sm" title={new Date(r.endedAt).toLocaleString()}>{relativeTime(new Date(r.endedAt).toISOString())}</T> },
    { key: 'length', header: 'Length', width: '96px', priority: 2, render: (r) => <T size="sm" tone="secondary" tabular>{listenedLabel(r.listenedSeconds) ?? '—'}</T> },
    { key: 'people', header: 'People', width: '136px', priority: 1, render: (r) => (
      <Faces faces={facesFor(r.attendees, r.people ?? [])} max={4} label={peopleLabel(r.attendees)} testId="iq-meetings-people" />
    ) },
    { key: 'outcomes', header: 'Outcomes', width: '320px', render: (r) => {
      const waiting = waitingLabel(r.waitingOnYou);
      const outcomes = outcomesLabel(r.outcomes);
      return (
        <Inline gap="sm" wrap={false} className="min-w-0">
          {outcomes && <T size="sm" tone="secondary" truncate data-testid="iq-meetings-outcomes">{outcomes}</T>}
          {waiting && <Chip size="xs" tone="warning" data-testid="iq-meetings-waiting">{waiting}</Chip>}
        </Inline>
      );
    } },
  ];

  const adapter = collectionCommandAdapter(MEETINGS_GRAMMAR, {
    placeholder: 'Search meetings, show waiting on me, open one…', setQuery, setFilter: setView, refresh: feed.refresh, id: 'meetings-commands',
    scopeNote: 'Commands search the loaded meetings, show the ones waiting on you and open one; they never answer a proposal or change minutes.',
    open: (target) => {
      const meeting = resolveMeeting(target, rows);
      navigate(meetingHref(meeting.callId, session?.tenant));
      return `Opening ${meeting.callName}.`;
    },
  });

  return (
    <CollectionCommandPage
      data-testid="iq-meetings"
      title="Meetings"
      description={`Meetings where ${ASSISTANT_NAME} listened, with their minutes and transcript. Only the people who were in the call see them here.`}
      toolbar={{
        label: 'Meetings',
        filters: [],
        summary: feed.data ? `${rows.length} ${next ? 'newest ' : ''}${rows.length === 1 ? 'meeting' : 'meetings'}` : undefined,
        onRefresh: feed.refresh,
        refreshing: feed.isLoading,
      }}
      gutter="page"
      {...(feed.error ? { error: feed.error, onRetry: feed.refresh } : {})}
    >
      <DataTable
        narrow
        responsiveColumns
        hiddenColumnsControl="header"
        data={rows}
        columns={columns}
        keyField={(r) => r.callId}
        loading={feed.isLoading && !feed.data}
        pageSize={1000}
        onRowClick={(r) => navigate(meetingHref(r.callId, session?.tenant))}
        data-testid="iq-meetings-table"
        emptyMessage={loaded.length && (query.trim() || view) ? 'No loaded meeting matches. Clear the search to see them all.' : `No meetings yet. When ${ASSISTANT_NAME} leaves a call you were in, its minutes are kept here.`}
      />
      {(next || older.error) && (
        <Inline justify="center" gap="sm" className="pt-2">
          {next && <Button size="sm" variant="secondary" data-testid="iq-meetings-older" disabled={older.loading} onClick={() => { void loadOlder(); }}>
            {older.loading ? 'Loading older meetings…' : 'Load older meetings'}
          </Button>}
          {older.error && <T size="sm" tone="danger">{older.error}</T>}
        </Inline>
      )}
      <CollectionCommandHost adapter={adapter} />
    </CollectionCommandPage>
  );
}

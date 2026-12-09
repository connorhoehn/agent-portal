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
import type { CollectionCommandAdapter } from '../../components/collections/CollectionCommandHost';
import { sendJson } from '../../lib/writeJson';
import { useFetch } from '../../hooks/useFetch';
import { responseFailure } from '../../lib/apiFailure';
import { relativeTime } from '../../lib/relativeTime';
import { ASSISTANT_NAME } from '../../lib/meetingAssistantModel';
import { useSession } from '../../lib/auth';
import { MEETINGS_GRAMMAR, meetingsView, resolveMeeting, MEETINGS_URL, facesFor, listenedLabel, listLead, meetingHref, meetingsUrl, mergeMeetings, outcomesLabel, peopleLabel, waitingLabel, type MeetingListRow } from './meetingsModel';

interface MeetingsPage { meetings: MeetingListRow[]; next: number | null }
interface UpcomingRow {
  id: string; title: string; startsAt: number; endsAt: number; place: string | null; state: 'upcoming' | 'now' | 'ended';
  people: Array<{ name: string; avatarUrl: string | null }>; live: boolean; liveCallId: string | null; joined: { callId: string } | null; problem: string | null;
  milo: { invitedByName: string | null; paidBy: string; youInvited: boolean } | null;
}
interface MeetingProposal { title: string; startsAt: number; minutes: number; lobby: string; place: string | null; people: Array<{ userId: string; name: string }>; milo: boolean; paidBy: string | null }
const whenLong = (at: number): string => new Date(at).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
interface MyAction { callId: string; meeting: string; endedAt: number; index: number; text: string; due: string | null; done: boolean; workItemHref: string | null }

export default function MeetingsPage() {
  const navigate = useNavigate();
  const { session } = useSession();
  const feed = useFetch<MeetingsPage>(MEETINGS_URL, 60_000);
  // My meetings (ledger A-6): the scheduled ones not yet over, Milo invited or not, and my own action items from every meeting's minutes.
  const upcoming = useFetch<{ meetings: UpcomingRow[] }>('/api/meetings/upcoming', 15_000);
  const myActions = useFetch<{ items: MyAction[] }>('/api/meetings/my-actions', 60_000);
  const [busy, setBusy] = useState<string | null>(null);
  const toggleMilo = useCallback(async (row: UpcomingRow) => {
    setBusy(row.id);
    try {
      await fetch(`/api/meetings/upcoming/${encodeURIComponent(row.id)}/milo`, { method: row.milo ? 'DELETE' : 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' });
      upcoming.refresh();
    } finally { setBusy(null); }
  }, [upcoming]);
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

  const when = (r: UpcomingRow): string => r.state === 'now' ? 'Now' : new Date(r.startsAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const upcomingColumns: DataTableColumn<UpcomingRow>[] = [
    { key: 'title', header: 'Upcoming', render: (r) => (
      <Inline gap="sm" wrap={false} className="min-w-0">
        <T size="sm" weight="medium" truncate className="shrink-0 max-w-[18rem]" title={r.title}>{r.title}</T>
        {r.place && <T size="sm" tone="secondary" truncate>{r.place}</T>}
      </Inline>
    ) },
    { key: 'when', header: 'When', width: '128px', render: (r) => <Inline gap="sm" wrap={false}><T size="sm">{when(r)}</T>{r.live && <Chip size="xs" tone="success">Live</Chip>}</Inline> },
    { key: 'people', header: 'People', width: '136px', priority: 1, render: (r) => <Faces faces={r.people} max={4} label={`${r.people.length} people`} testId="iq-upcoming-people" /> },
    { key: 'milo', header: ASSISTANT_NAME, width: '320px', render: (r) => (
      <Inline gap="sm" wrap={false} className="min-w-0">
        <T size="sm" tone="secondary" truncate title={r.problem ?? undefined} data-testid="iq-upcoming-milo">
          {r.problem ?? (r.joined ? `${ASSISTANT_NAME} joined on its own` : r.milo ? `Joins on its own; paid from ${r.milo.paidBy}` : 'Not invited')}
        </T>
        {!r.joined && (!r.milo || r.milo.youInvited) && (
          <Button size="sm" variant="secondary" disabled={busy === r.id} data-testid="iq-upcoming-invite" onClick={(e) => { e.stopPropagation(); void toggleMilo(r); }}>
            {r.milo ? 'Withdraw' : `Invite ${ASSISTANT_NAME}`}
          </Button>
        )}
      </Inline>
    ) },
  ];
  const actionColumns: DataTableColumn<MyAction>[] = [
    { key: 'text', header: 'Your action items', render: (r) => <T size="sm" truncate title={r.text} tone={r.done ? 'secondary' : undefined}>{r.text}</T> },
    { key: 'due', header: 'Due', width: '112px', render: (r) => <T size="sm" tone="secondary">{r.due ?? '—'}</T> },
    { key: 'meeting', header: 'From', width: '240px', priority: 1, render: (r) => <T size="sm" tone="secondary" truncate>{r.meeting}</T> },
    { key: 'state', header: 'State', width: '120px', render: (r) => (r.done || r.workItemHref ? <Chip size="xs" tone="success">{r.done ? 'Done' : 'Work item'}</Chip> : <Chip size="xs" tone="warning">Open</Chip>) },
  ];

  const commands = collectionCommandAdapter(MEETINGS_GRAMMAR, {
    placeholder: 'Schedule a meeting, search, open one…', setQuery, setFilter: setView, refresh: feed.refresh, id: 'meetings-commands',
    scopeNote: 'Commands search the loaded meetings, show the ones waiting on you and open one; they never answer a proposal or change minutes.',
    open: (target) => {
      const meeting = resolveMeeting(target, rows);
      navigate(meetingHref(meeting.callId, session?.tenant));
      return `Opening ${meeting.callName}.`;
    },
  });

  // Scheduling by instruction (ledger A-6): "Schedule … tomorrow at 2 with Nora and Mia, and invite Milo" comes back as a proposal card;
  // nothing is scheduled until the person applies it, and then it is under Upcoming.
  const adapter: CollectionCommandAdapter = {
    ...commands, does: 'commands',
    examples: ['Schedule a cutover review tomorrow at 2 with Nora and Mia, and invite Milo', ...commands.examples],
    scopeNote: `${commands.scopeNote} "Schedule …" proposes a meeting you apply.`,
    async execute(text) {
      if (!/^\s*schedule\b/i.test(text)) return commands.execute(text);
      const { proposal: p } = await sendJson<{ proposal: MeetingProposal }>('/api/meetings/propose', 'POST', { instruction: text });
      const at = whenLong(p.startsAt);
      return {
        message: `Proposed: ${p.title}, ${at}. Apply it to schedule.`,
        proposal: {
          title: p.title,
          summary: `${at} · ${p.minutes} min${p.place ? ` · ${p.place}` : ''}`,
          operations: [
            { id: 'meeting', label: `Schedule "${p.title}"`, detail: `${at}, ${p.minutes} minutes${p.place ? `, in ${p.place}` : ''}` },
            ...(p.people.length ? [{ id: 'people', label: `Invite ${p.people.map((x) => x.name).join(' and ')}`, detail: 'They see it under Upcoming' }] : []),
            ...(p.milo ? [{ id: 'milo', label: `Invite ${ASSISTANT_NAME}`, detail: `Joins on its own; paid from ${p.paidBy}` }] : []),
          ],
          apply: async () => {
            await sendJson('/api/meetings/upcoming', 'POST', { title: p.title, startsAt: p.startsAt, minutes: p.minutes, lobby: p.lobby, invitees: p.people.map((x) => x.userId), milo: p.milo });
            upcoming.refresh();
            return `Scheduled ${p.title} for ${at}. It is under Upcoming.`;
          },
        },
      };
    },
  };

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
      {(upcoming.data?.meetings.length ?? 0) > 0 && (
        <DataTable narrow responsiveColumns data={upcoming.data!.meetings} columns={upcomingColumns} keyField={(r) => r.id} pageSize={20}
          onRowClick={(r) => { if (r.joined?.callId) navigate(meetingHref(r.joined.callId, session?.tenant)); }} data-testid="iq-upcoming-table" />
      )}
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
      {(myActions.data?.items.length ?? 0) > 0 && (
        <DataTable narrow responsiveColumns data={myActions.data!.items} columns={actionColumns} keyField={(r) => `${r.callId}:${r.index}`} pageSize={50}
          onRowClick={(r) => navigate(meetingHref(r.callId, session?.tenant))} data-testid="iq-my-actions-table" />
      )}
      <CollectionCommandHost adapter={adapter} />
    </CollectionCommandPage>
  );
}

// The chat workspace's Recordings destination (`/social/recordings`, the
// shelf's Recordings): call recordings you were in
//
// Recordings are platform-api's (`video-call-recordings`, keyed by call),
// read through the BFF (`GET /api/social/recordings`), which keeps the ones in
// `social:` lobbies — upstream lists a person's recordings across every
// tenant. Playing one asks the BFF for what there is to play
// (`/recordings/:id/playback` → platform-api's playback-token route: the
// composed file's URL, or a plain "nothing yet"). Delete is ManageRecordings,
// Cedar-gated at the BFF; platform-api adds its own rule on top — only whoever
// started a recording deletes it. Guest links (ManageRecordings, S-12) sit
// beside the open recording: make one, see the live ones, revoke any
// (RecordingGuestLinks; the guest's page is pages/SharedRecordingPage.tsx).
//
// The list and the player are the library's `RecordingList` + `RecordingPlayer`.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { RecordingPlayer } from '@connorhoehn/ui-components/video';
import {
  Button, Chip, ConfirmDialog, DataTable, EmptyState, ErrorState, Inline, InlineAlert, KeyValue, LoadingState, PageHeader, Stack, T,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { writeJson } from '../../lib/writeJson';
import RoomRecordingSummary from './RoomRecordingSummary';
import RecordingGuestLinks from './RecordingGuestLinks';
import { useSocialPlane } from './socialPlane';
import { isRoomLobby, roomSummarizeText, type RoomSummaryTarget } from './socialRoomSummary';
import { socialSummarizeApi } from './socialSummarize';
import { landingRecording } from './landingSelection';
import { formatDuration, lobbyLabel, mayDeleteRecording, recordingItems, type NameOf, type SocialRecording, type SocialRoom, type SocialSource } from './socialPlatform';

interface RecordingsResponse { source: SocialSource; recordings: SocialRecording[]; counts: { total: number; ready: number } }
interface Playback { recordingId: string; playlistUrl: string | null; mediaState: string }

const MEDIA_STATE: Record<string, string> = {
  processing: 'The recording is still being put together. Try again in a minute.',
  unavailable: 'There is no playable file for this recording.',
};

const whenLabel = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const isDirect = (r: SocialRecording): boolean => r.lobbyName.startsWith('social:dm:');
/** The other person in a direct call's conversation (from its name, so a call they never joined still names them). */
const otherOnDirect = (r: SocialRecording, me: string, nameOf: NameOf): string | undefined => {
  const other = r.lobbyName.slice('social:dm:'.length).split(':').find((u) => u && u !== me);
  return other ? nameOf(other) : undefined;
};

export default function RecordingsPane({ me, nameOf, rooms, mayManage, postTargets = [], displayName }: { me: string; nameOf: NameOf; rooms: readonly SocialRoom[]; mayManage: boolean; postTargets?: readonly RoomSummaryTarget[]; displayName?: string }) {
  const { api, route } = useSocialPlane();
  const { data, isLoading, error, refresh } = useFetch<RecordingsResponse>(`${api}/recordings`, 30_000);
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const selectedId = params.get('recording');
  const recs = useMemo(() => data?.recordings ?? [], [data]);
  const selected = recs.find((r) => r.recordingId === selectedId) ?? null;
  const items = useMemo(() => recordingItems(recs, me, nameOf, rooms), [recs, me, nameOf, rooms]);
  const playback = useFetch<Playback>(selected ? `${api}/recordings/${encodeURIComponent(selected.recordingId)}/playback` : null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<SocialRecording | null>(null);

  const select = (id: string | null) => setParams(id ? { recording: id } : {}, { replace: true });
  // Nothing chosen: open the newest recording rather than a "Pick a recording" placeholder (S-9, audit SW-27).
  const landing = !selectedId && data ? landingRecording(recs) : null;
  useEffect(() => { if (landing) setParams({ recording: landing }, { replace: true }); }, [landing, setParams]);

  /** A DM call's conversation is its lobby; a room call's private card is drawn here, below. */
  const summaryChannel = (r: SocialRecording): string | null => (r.lobbyName.startsWith('social:dm:') || isRoomLobby(r.lobbyName) ? r.lobbyName : null);
  const [roomRun, setRoomRun] = useState<{ recordingId: string; runId: string } | null>(null);
  const summarize = async (r: SocialRecording) => {
    if (isRoomLobby(r.lobbyName)) {
      setProblem(null);
      try {
        const started = await socialSummarizeApi.start(r.lobbyName, roomSummarizeText(r.recordingId));
        setRoomRun({ recordingId: r.recordingId, runId: started.runId });
      } catch (cause) { setProblem(cause instanceof Error ? cause.message : 'The summary could not be started.'); }
      return;
    }
    navigate(`${route}/dms/${encodeURIComponent(r.lobbyName)}?summarizeRecording=${encodeURIComponent(r.recordingId)}`);
  };

  async function remove(r: SocialRecording) {
    setConfirmDelete(null);
    const res = await writeJson(`${api}/recordings/${encodeURIComponent(r.recordingId)}`, 'DELETE');
    if (!res.ok) { setProblem(res.error ?? 'The recording could not be deleted.'); return; }
    if (selectedId === r.recordingId) select(null);
    refresh();
  }

  return (
    <Stack gap="md" className="min-h-0 min-w-0 overflow-y-auto" data-testid="social-recordings-pane">
      <PageHeader
        title="Recordings"
        description="Recorded calls you were on, and who they are shared with."
        {...(data ? { badge: <Chip tone="neutral" size="xs">{data.counts.total} {data.counts.total === 1 ? 'recording' : 'recordings'}</Chip> } : {})}
      />
      {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
      {isLoading && !data ? <LoadingState label="Loading recordings…" /> : error && !data ? (
        <ErrorState title="Recordings could not be loaded" description={error} actionLabel="Try again" onAction={refresh} />
      ) : recs.length === 0 ? (
        <EmptyState testId="social-empty-recordings" align="start" title="No recordings yet"
          description="A recorded call lands here for everyone who was on it. Nothing you were on has been recorded in this workspace." />
      ) : (
        <Inline gap="lg" align="start" wrap>
          <Stack gap="none" className="w-96 max-w-full shrink-0" data-testid="social-recording-list">
            {/* Table-first (CM-19): one row per recording, no poster frames (the mock's were black boxes). */}
            <DataTable
              data={items}
              keyField={(item) => item.id}
              selectedKey={selectedId ?? null}
              onRowClick={(item) => select(item.id)}
              rowTestId={(item) => `recording-row-${item.id}`}
              columns={[
                { key: 'call', header: 'Call', render: (item) => <Inline gap="xs" align="baseline" wrap={false} className="min-w-0">
                  <T size="sm" weight="semibold" truncate title={item.label}>{item.label}</T>
                  <T size="xs" tone="secondary" className="shrink-0">{whenLabel(item.startIso)}</T>
                </Inline> },
                { key: 'length', header: 'Length', render: (item) => <T size="sm" tone="secondary">{formatDuration(item.durationSec * 1000)}</T> },
                { key: 'status', header: 'Status', render: (item) => item.status === 'ready' || !item.status
                  ? <T size="sm" tone="secondary">Ready</T>
                  : <Chip size="xs" tone={item.status === 'failed' ? 'danger' : 'warning'}>{item.status === 'failed' ? 'Failed' : 'Processing'}</Chip> },
              ]}
              {...(mayManage ? {
                rowActions: (item: (typeof items)[number]) => {
                  const r = recs.find((x) => x.recordingId === item.id);
                  return r && mayDeleteRecording(r, me)
                    ? <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(r)} data-testid="social-recording-delete">Delete</Button>
                    : null;
                },
              } : {})}
            />
          </Stack>
          {!selected ? (
            <EmptyState align="start" className="min-w-0 flex-1" testId={selectedId ? 'social-recording-missing' : 'social-recording-pick'}
              title={selectedId ? 'This recording is not available' : 'Pick a recording'}
              description={selectedId ? 'It does not exist, or you were not on the call.' : 'Choose a recording in the table to play it.'} />
          ) : (
            <Stack gap="md" className="min-w-0 flex-1" data-testid="social-recording-detail">
              {/* One h1 per page (UX walk D): the open recording sits under the Recordings title. */}
              <PageHeader as="h2" title={lobbyLabel(selected.lobbyName, me, nameOf, rooms)} description={new Date(selected.startedAt).toLocaleString()}
                actions={(
                  <Button variant="secondary" size="sm" disabled={!summaryChannel(selected) || selected.stage !== 'ready'} onClick={() => void summarize(selected)}
                    data-testid="social-recording-summarize"
                    {...(!summaryChannel(selected) ? { title: 'This call has no conversation to summarize into.' } : selected.stage !== 'ready' ? { title: 'The transcript is not ready yet.' } : {})}>
                    Summarize
                  </Button>
                )} />
              {roomRun && roomRun.recordingId === selected.recordingId && (
                <RoomRecordingSummary key={roomRun.runId} runId={roomRun.runId} instruction="/summarize" userId={me} displayName={displayName ?? nameOf(me)}
                  targets={postTargets} onDismiss={() => setRoomRun(null)} />
              )}
              {playback.isLoading && !playback.data ? <LoadingState label="Finding the recording…" /> : playback.data?.playlistUrl ? (
                <RecordingPlayer playlistUrl={playback.data.playlistUrl} hideDownload={selected.lobbyName.includes(':dm:')} />
              ) : (
                <EmptyState align="start" testId="social-recording-unplayable" title="Nothing to play"
                  description={playback.error ?? MEDIA_STATE[playback.data?.mediaState ?? 'unavailable'] ?? MEDIA_STATE['unavailable']!} />
              )}
              <KeyValue items={[
                { label: 'Length', value: formatDuration(selected.durationMs) },
                { label: 'People', value: selected.participants.map((p) => p.displayName ?? nameOf(p.userId)).join(', ') || '—' },
                { label: 'Started by', value: selected.startedBy ? nameOf(selected.startedBy) : '—' },
                { label: 'Expires', value: selected.expiresAt ? new Date(selected.expiresAt).toLocaleDateString() : 'Never' },
              ]} data-testid="social-recording-facts" />
              {/* B-13: on a direct call either person sees and may revoke a guest link; only a moderator makes one. */}
              {(mayManage || isDirect(selected)) && selected.stage !== 'failed' && (
                <RecordingGuestLinks key={selected.recordingId} api={api} recordingId={selected.recordingId}
                  direct={isDirect(selected)} otherName={otherOnDirect(selected, me, nameOf)} />
              )}
            </Stack>
          )}
        </Inline>
      )}
      <ConfirmDialog
        open={!!confirmDelete}
        title="Delete this recording?"
        body="It is removed for everyone who was on the call. This cannot be undone."
        confirmLabel="Delete"
        tone="destructive"
        onConfirm={() => { if (confirmDelete) void remove(confirmDelete); }}
        onCancel={() => setConfirmDelete(null)}
      />
    </Stack>
  );
}

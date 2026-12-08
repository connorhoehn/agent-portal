// The guest's page for one shared recording (ledger S-12, audit AU-12): /shared/recording#<token>.
//
// The person opening it has no account, so the page is rendered outside the app entirely (main.tsx mounts it in
// place of the session provider and the app): no session read, no sign-in redirect, no realtime socket, no nav,
// no tenant chrome. It sends the token from the fragment (which no browser sends to a server) in a POST body to
// /api/recording-share/view, without cookies and without a Referer, and shows what comes back: the recording's
// title, when and how long, who was on it by name, the player and the transcript. A dead link, whatever the
// reason (expired, revoked, never valid), shows one plain page.

import { useEffect, useRef, useState } from 'react';
import { AppBrand, AppShell, EmptyState, KeyValue, LoadingState, PageFrame, Stack } from '@connorhoehn/ui-components/shared';
import { RecordingPlayer, TranscriptPanel, type RecordingPlayerHandle } from '@connorhoehn/ui-components/video';
import { sharedRecordingTitle, sharedRecordingToken } from './sharedRecordingPath';

interface GuestLine { startMs: number; endMs: number; speaker: string; text: string }
export interface GuestRecording {
  title: string;
  startedAt: string;
  durationMs: number;
  people: string[];
  linkExpiresAt: string;
  playback: { playlistUrl: string | null; mediaState: string };
  allowDownload: boolean;
  transcript: { status: 'ready'; lines: GuestLine[] } | { status: 'pending' | 'unavailable' };
}

type View = { kind: 'loading' } | { kind: 'ready'; recording: GuestRecording } | { kind: 'dead' } | { kind: 'failed' };

const MEDIA_STATE: Record<string, string> = {
  processing: 'The recording is still being put together. Try again in a minute.',
  unavailable: 'There is no playable file for this recording.',
};

export const minutesLabel = (ms: number): string => {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

async function load(token: string | null): Promise<View> {
  if (!token) return { kind: 'dead' };
  try {
    const res = await fetch('/api/recording-share/view', {
      method: 'POST', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
    if (res.status === 404) return { kind: 'dead' };
    if (!res.ok) return { kind: 'failed' };
    const body = await res.json() as { recording?: GuestRecording };
    return body.recording ? { kind: 'ready', recording: body.recording } : { kind: 'failed' };
  } catch { return { kind: 'failed' }; }
}

export default function SharedRecordingPage() {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [timeMs, setTimeMs] = useState<number | null>(null);
  const player = useRef<RecordingPlayerHandle>(null);
  const recording = view.kind === 'ready' ? view.recording : null;

  useEffect(() => {
    let meta = document.querySelector('meta[name="referrer"]');
    if (!meta) { meta = document.createElement('meta'); meta.setAttribute('name', 'referrer'); document.head.appendChild(meta); }
    meta.setAttribute('content', 'no-referrer');
    void load(sharedRecordingToken(window.location.hash)).then(setView);
  }, []);
  useEffect(() => { document.title = sharedRecordingTitle(recording?.title); }, [recording?.title]);

  const body = view.kind === 'loading' ? <LoadingState label="Opening the recording…" />
    : view.kind === 'dead' ? <EmptyState align="start" testId="shared-recording-dead" title="This link is not available"
      description="It may have expired or been withdrawn. Ask the person who sent it for a new one." />
    : view.kind === 'failed' ? <EmptyState align="start" testId="shared-recording-failed" title="The recording could not be opened"
      description="Something went wrong on our side. Reload the page to try again." />
    : (
      <Stack gap="lg" data-testid="shared-recording">
        {view.recording.playback.playlistUrl ? (
          <RecordingPlayer ref={player} playlistUrl={view.recording.playback.playlistUrl} hideDownload={!view.recording.allowDownload}
            onTimeUpdate={(t) => setTimeMs(t * 1000)} />
        ) : (
          <EmptyState align="start" testId="shared-recording-unplayable" title="Nothing to play"
            description={MEDIA_STATE[view.recording.playback.mediaState] ?? MEDIA_STATE['unavailable']!} />
        )}
        <KeyValue data-testid="shared-recording-facts" items={[
          { label: 'Length', value: minutesLabel(view.recording.durationMs) },
          { label: 'People', value: view.recording.people.join(', ') || '—' },
          { label: 'Link works until', value: new Date(view.recording.linkExpiresAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) },
        ]} />
        <TranscriptPanel
          status={view.recording.transcript.status === 'ready' ? 'ready' : view.recording.transcript.status === 'pending' ? 'pending' : 'failed'}
          segments={view.recording.transcript.status === 'ready'
            ? view.recording.transcript.lines.map((l) => ({ startMs: l.startMs, endMs: l.endMs, speakerId: l.speaker, speakerLabel: l.speaker, text: l.text }))
            : undefined}
          currentTimeMs={timeMs}
          onSeek={(ms) => player.current?.seek(ms / 1000)}
          pendingMessage="The transcript is still being written. Reload in a few minutes."
          errorMessage="There is no transcript for this recording." />
      </Stack>
    );

  return (
    <AppShell layout="fill" contentPadding="md" toastRegion={null} header={<AppBrand name="Shared recording" size="sm" aria-label="Shared recording" />}>
      <PageFrame title={recording?.title ?? 'Shared recording'}
        {...(recording ? { description: new Date(recording.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) } : {})}
        titleOverflow="wrap" column="centered" columnWidth="4xl" data-testid="shared-recording-page">
        {body}
      </PageFrame>
    </AppShell>
  );
}

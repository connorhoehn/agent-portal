// A running call, visible on its page to everyone who may read the page (ledger S-4, audit CM-51):
// "Call in progress", who is in it, how long it has run, and Join. Real time: the gateway's lobby
// watch (realtime-modules `useLobbyCall`) says when someone joins or leaves or the call ends, and
// each change re-reads GET /api/calls/live, the server's answer under the conversation's own read
// rule (it also knows the mock's seeded huddle, which no gateway holds). A slow poll covers a
// page with no gateway.
//
// Drawn with the library's ActiveCallBanner (ui-components 2.552: the names beside the faces, a
// disabled Join with its reason). A refused join (realtime-modules 0.157 phase `failed`) says so
// here instead of leaving the viewer on "Connecting…".
import { useEffect, useMemo, useState } from 'react';
import { useLobbyCall } from '@connorhoehn/realtime-modules/client/video';
import { ActiveCallBanner, Chip, Stack, T, activeCallParticipantsLabel } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { useCallHost } from '../../lib/conversationCall';
import { ASSISTANT_NAME, assistantInCallWords } from '../../lib/meetingAssistantModel';

export interface LiveCallView {
  lobbyName: string;
  callId: string;
  participants: { userId: string; displayName: string }[];
  startedAt: string | null;
  source: 'gateway' | 'seeded';
  /** Milo in the call (ledger S-6, audit CM-58): told before joining, so nobody walks into a transcribed call unaware. */
  assistant?: { state: 'listening' | 'paused' } | null;
}


const POLL_MS = 20_000;

/** The live call in each of these lobbies the viewer may read (`scope: 'tenant'`: every one in the active tenant). */
export function useLiveCalls(lobbies: readonly string[] | 'tenant', opts: { enabled?: boolean } = {}): { byLobby: Map<string, LiveCallView>; refresh: () => void } {
  const key = lobbies === 'tenant' ? 'scope=tenant' : [...lobbies].sort().map((l) => `lobby=${encodeURIComponent(l)}`).join('&');
  const url = opts.enabled === false || !key ? null : `/api/calls/live?${key}`;
  const { data, refresh } = useFetch<{ calls: LiveCallView[] }>(url, POLL_MS);
  const byLobby = useMemo(() => new Map((data?.calls ?? []).map((c) => [c.lobbyName, c])), [data]);
  return { byLobby, refresh };
}

/** One lobby's live call, refreshed the moment the gateway's watch reports a change. */
export function useLiveCall(lobbyName: string | null): LiveCallView | null {
  const occ = useLobbyCall(lobbyName, { enabled: !!lobbyName });
  const { byLobby, refresh } = useLiveCalls(lobbyName ? [lobbyName] : [], { enabled: !!lobbyName });
  const signature = `${occ.live}:${occ.callId ?? ''}:${occ.participantUserIds.join(',')}`;
  useEffect(() => { refresh(); }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  return lobbyName ? byLobby.get(lobbyName) ?? null : null;
}

/** "Live" on a list row whose conversation has a running call. */
export function LiveCallMarker({ call }: { call: LiveCallView | null | undefined }) {
  if (!call) return null;
  const names = call.participants.map((p) => p.displayName).join(', ');
  const milo = assistantInCallWords(call);
  return <Chip tone="success" size="xs" title={`Live call: ${names}${milo ? `. ${milo}` : ''}`} data-testid="live-call-marker" data-assistant={call.assistant?.state ?? undefined}>Live · {call.participants.length}{milo ? ` · ${ASSISTANT_NAME}` : ''}</Chip>;
}

/**
 * The strip for the page header area. Hidden from the people already in the call and while this
 * viewer's own call is in this lobby. `onJoin` overrides the default join (the shell's bound call).
 */
export function LiveCallStrip({ lobbyName, onJoin }: { lobbyName: string | null; onJoin?: () => void }) {
  const live = useLiveCall(lobbyName);
  const host = useCallHost();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const selfId = host?.self?.userId ?? null;
  const phase = host?.call.phase ?? 'idle';
  const error = host?.call.error ?? null;
  const mineHere = !!host && host.lobby?.lobbyName === lobbyName && phase !== 'idle' && phase !== 'ended' && phase !== 'failed';
  useEffect(() => { if (mineHere || !live) setJoining(false); }, [mineHere, live]);
  useEffect(() => { if (mineHere) setFailed(null); }, [mineHere]);
  // The gateway refused the join (not admitted, or the call is gone): stop "Connecting…" and say why.
  useEffect(() => {
    if (!joining || phase !== 'failed') return;
    setJoining(false);
    setFailed(error?.code === 'not-in-call' ? 'Could not join this call: it has ended or you were not admitted.' : 'Could not join this call.');
  }, [joining, phase, error?.code]);
  if (!live || !lobbyName || mineHere || dismissed === live.callId) return null;
  if (selfId && live.participants.some((p) => p.userId === selfId)) return null;
  const blocked = host?.unavailableReason ?? host?.lobby?.startBlockedReason ?? null;
  const elapsedMs = live.startedAt ? Math.max(0, Date.now() - Date.parse(live.startedAt)) : 0;
  const names = live.participants.map((p) => p.displayName);
  const milo = assistantInCallWords(live);
  const join = () => {
    if (blocked) return;
    setFailed(null);
    setJoining(true);
    if (onJoin) { onJoin(); return; }
    if (!host) return;
    // The shell watches the bound lobby; its idle call is the live one to walk into (realtime-modules `rejoin`).
    if (host.lobby?.lobbyName === lobbyName && (host.call.phase === 'idle' || host.call.phase === 'failed') && host.call.call?.callId) void host.call.rejoin();
    else host.startBound?.();
  };
  return (
    <Stack gap="xs" data-testid="live-call-strip" data-call-id={live.callId} data-participants={names.join('|')} data-assistant={live.assistant?.state ?? undefined}>
      <ActiveCallBanner open onJoin={join} onDismiss={() => setDismissed(live.callId)} lobbyLabel=""
        participants={live.participants.map((p) => ({ userId: p.userId, name: p.displayName }))} elapsedMs={elapsedMs} loading={joining}
        participantsLabel={`${activeCallParticipantsLabel(names)} ${names.length === 1 ? 'is' : 'are'} in the call`}
        joinDisabledReason={blocked ? `${blocked}, so you cannot join from here` : null} />
      {milo && (
        <T size="xs" tone="secondary" wrap data-testid="live-call-strip-assistant">
          {live.assistant?.state === 'listening' ? `${milo}. What you say after joining goes into its transcript.` : `${milo}.`}
        </T>
      )}
      {failed !== null && (
        <T size="xs" tone="danger" role="alert" data-testid="live-call-strip-failed">
          {failed}
        </T>
      )}
    </Stack>
  );
}

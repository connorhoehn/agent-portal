// What a guest holding a recording link reads (ledger S-12, audit AU-12).
//
// The guest has no account, so every read is made as the person who shared the link, re-checked each time: they
// must still exist, still hold a Social role that may manage recordings, and still be on the recording (the list
// they read answers only recordings they were on, in `social:` lobbies). A sharer who lost the role or left, or a
// recording since deleted, closes every link they made: the guest gets the same "not available" a revoked link gets.
//
// The view names people by their display names only. No user id, lobby name, room slug, call id or speaker id
// reaches the guest: the call is titled by the room's name or by who was on it, and a transcript speaker the
// recording names only by id is named from the directory, or "Speaker 2" when the directory does not know them.

import type { Role, Session } from './session.js';
import { socialActionRole } from './live-principal.js';
import { getUser } from '../providers/identity.js';
import {
  getRoom, listRecordings, recordingPlayback, recordingTranscript, type SocialRecordingRow,
} from '../providers/social-platform.js';
import type { SocialRecordingShareRow } from '../providers/social-recording-shares.js';

export interface GuestTranscriptLine { startMs: number; endMs: number; speaker: string; text: string }
export interface GuestRecordingView {
  title: string;
  startedAt: string;
  durationMs: number;
  people: string[];
  /** When this link stops working. */
  linkExpiresAt: string;
  playback: { playlistUrl: string | null; mediaState: string };
  /** A direct call's file is never offered for download, as on the staff page. */
  allowDownload: boolean;
  transcript: { status: 'ready'; lines: GuestTranscriptLine[] } | { status: 'pending' | 'unavailable' };
}

/** The sharer as they stand now, with the Social role that lets them manage recordings, or null. */
export async function currentSharer(userId: string): Promise<Session | null> {
  let user;
  try { user = await getUser(userId, { authoritative: true }); } catch { return null; }
  if (!user || !(user.grants['social']?.length)) return null;
  const probe: Session = { sub: user.id, name: user.displayName, role: user.grants['social'][0] as Role, tenant: 'social', grants: user.grants, iat: Math.floor(Date.now() / 1000), epoch: user.epoch };
  const role = await socialActionRole(probe, 'ManageRecordings');
  return role ? { ...probe, role: role as Role } : null;
}

/** One recording `session` was on, or null. */
export async function recordingFor(session: Session, recordingId: string): Promise<SocialRecordingRow | null> {
  return (await listRecordings(session)).find((r) => r.recordingId === recordingId) ?? null;
}

async function nameOf(userId: string, cache: Map<string, string | null>): Promise<string | null> {
  if (!cache.has(userId)) {
    let name: string | null = null;
    try { name = (await getUser(userId))?.displayName ?? null; } catch { name = null; }
    // A directory row whose display name is the id itself is not a name.
    cache.set(userId, name && name !== userId ? name : null);
  }
  return cache.get(userId) ?? null;
}

const joinNames = (names: string[]): string => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** People on the call, by name; someone the directory does not know is "a guest". */
async function peopleOf(row: SocialRecordingRow, cache: Map<string, string | null>): Promise<string[]> {
  const out: string[] = [];
  for (const p of row.participants) {
    const label = p.displayName && p.displayName !== p.userId ? p.displayName : await nameOf(p.userId, cache);
    out.push(label ?? 'A guest');
  }
  return out;
}

/** A title a guest can read: the room's name, the channel's, or who was on a direct call. Never a lobby name. */
export async function recordingTitle(session: Session, row: SocialRecordingRow, cache = new Map<string, string | null>()): Promise<string> {
  const room = /^social:room:([^:]+)$/.exec(row.lobbyName);
  if (room) {
    try { return (await getRoom(session, room[1]!)).name || 'A recorded hangout'; } catch { return 'A recorded hangout'; }
  }
  const channel = /^social:ch:([^:]+)$/.exec(row.lobbyName);
  if (channel) return `Huddle in #${channel[1]}`;
  if (row.lobbyName.startsWith('social:dm:')) {
    const people = await peopleOf(row, cache);
    return people.length ? `Call between ${joinNames(people)}` : 'A recorded call';
  }
  return 'A recorded call';
}

/** The guest's whole view of the one recording a live link opens, or null when it is not available to them. */
export async function guestRecordingView(share: SocialRecordingShareRow): Promise<GuestRecordingView | null> {
  const sharer = await currentSharer(share.createdBy);
  if (!sharer) return null;
  const row = await recordingFor(sharer, share.recordingId).catch(() => null);
  if (!row) return null;
  const cache = new Map<string, string | null>();
  const [title, people] = await Promise.all([recordingTitle(sharer, row, cache), peopleOf(row, cache)]);
  const playback = await recordingPlayback(sharer, row.recordingId).catch(() => ({ playlistUrl: null, mediaState: 'unavailable' }));
  let transcript: GuestRecordingView['transcript'] = { status: 'unavailable' };
  try {
    const t = await recordingTranscript(sharer, row.recordingId);
    if (t.status === 'ready' && 'segments' in t) {
      const speakers = new Map<string, string>();
      const lines: GuestTranscriptLine[] = [];
      for (const s of t.segments) {
        const key = s.speakerId || s.speaker;
        if (!speakers.has(key)) {
          const said = s.speaker && s.speaker !== s.speakerId ? s.speaker : null;
          const named = said ?? (s.speakerId ? await nameOf(s.speakerId, cache) : null);
          speakers.set(key, named ?? `Speaker ${speakers.size + 1}`);
        }
        lines.push({ startMs: s.startMs, endMs: s.endMs, speaker: speakers.get(key)!, text: s.text });
      }
      transcript = { status: 'ready', lines };
    } else if (!('terminal' in t) || !t.terminal) transcript = { status: 'pending' };
  } catch { transcript = { status: 'unavailable' }; }
  return {
    title, startedAt: row.startedAt, durationMs: row.durationMs, people, linkExpiresAt: share.expiresAt,
    playback: { playlistUrl: playback.playlistUrl, mediaState: playback.mediaState },
    allowDownload: !row.lobbyName.startsWith('social:dm:'),
    transcript,
  };
}

// What a list page opens when nothing is selected (S-9, audit SW-27): the most recent item, else the first,
// never a "Pick a…" placeholder. The placeholder stays only for an empty list, where it names the next step.
// Explicit .ts extension: covered by a plain `node --test` unit test.
import { teamChannelName } from './socialPlatform.ts';

const newest = <T>(items: readonly T[], at: (item: T) => string | null | undefined): T | undefined => {
  let best: T | undefined;
  for (const item of items) {
    const t = at(item);
    if (t && (!best || t > (at(best) ?? ''))) best = item;
  }
  return best;
};

/** The joined channel with the latest message, else the first joined channel, else the first channel. */
export function landingChannel(channels: readonly { slug: string; joined: boolean; lastMessageAt: string | null }[]): string | null {
  const joined = channels.filter((c) => c.joined);
  return (newest(joined, (c) => c.lastMessageAt) ?? joined[0] ?? channels[0])?.slug ?? null;
}

/** The conversation with the latest message, else the first. */
export function landingDm(conversations: readonly { channel: string; lastMessageAt: string | null }[]): string | null {
  return (newest(conversations, (c) => c.lastMessageAt) ?? conversations[0])?.channel ?? null;
}

/** A favourite team's first channel, else the first team that has a channel (teams carry no activity time). */
export function landingTeamChannel(teams: readonly { slug: string; favorite: boolean; channels: readonly { slug: string }[] }[]): string | null {
  const withChannel = teams.filter((t) => t.channels.length > 0);
  const team = withChannel.find((t) => t.favorite) ?? withChannel[0];
  return team ? teamChannelName(team, team.channels[0]!) : null;
}

/** The newest recording. */
export function landingRecording(recordings: readonly { recordingId: string; startedAt: string }[]): string | null {
  return (newest(recordings, (r) => r.startedAt) ?? recordings[0])?.recordingId ?? null;
}

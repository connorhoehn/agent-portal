// Scheduled meetings with Milo invited ahead of time (ledger A-6, docs/next-steps.md Package 8).
//
// A scheduled meeting is a time, a place (the call's lobby: an initiative's room in Work, a Social room) and its people. Anyone
// among its people whose role may invite Milo can invite it AHEAD: who pays is settled then, by the same rules as an invite in a
// call (policy.ts `payerFields`: the inviter, on the call's initiative when it has one), and stored on the meeting. When the
// meeting starts and someone is in its call, the sweep below has Milo join on its own, as the person who invited it ahead (the
// route's `inviteFresh`: the same money hold, session, record and joined notice as a click). It joins once per meeting: a person
// who dismisses it is not overruled. It leaves when the call ends (the call's end already ends Milo's period), and the minutes are
// written then as for any call.
//
// The store is memory, seeded in the mock world from `mock/meeting-schedule.ts` (its fixture's rows ARE the store, so
// `POST /api/__mock/reset` restores the seed). Nothing here charges anything by itself.
import { randomUUID } from 'node:crypto';
import { callChatRuntime, hasCallChatRuntime } from '../call-chat.js';
import { getUser } from '../../providers/identity.js';
import type { Session } from '../session.js';
import { assistantStore } from './store-select.js';
import { mockTranscriptEnabled } from './transcript-source.js';
import { initiativeOfLobby } from './store.js';
import { postNoticeQuietly } from './chat.js';
import { ASSISTANT_NAME } from './chat-types.js';

export interface ScheduledMilo {
  invitedBy: string;
  invitedAt: number;
  /** The inviter agreed ahead to go over their own budget for this meeting (the in-call confirm, given early). */
  confirmOverBudget: boolean;
  /** Whose budget pays, settled at the invitation (the same rule as an invite in the call). */
  payer: { actorId: string; initiativeId: string | null };
}

export interface ScheduledMeeting {
  id: string;
  tenant: string;
  /** The call's lobby: `orgiq:initiative:<id>`, `social:room:<id>`. */
  lobby: string;
  initiativeId: string | null;
  title: string;
  /** What the meeting is for, a line each (Milo's minutes follow it when it can). */
  agenda: string[];
  startsAt: number;
  endsAt: number;
  organizerId: string;
  invitees: string[];
  milo: ScheduledMilo | null;
  /** Milo joined the call of this meeting on its own, once. */
  joined: { callId: string; at: number } | null;
  /** The last time the sweep could not bring Milo in, in words (shown on the meeting's row). */
  lastProblem: string | null;
}

/** How early before its start a meeting's call counts as the meeting (people arrive a little early). */
export const EARLY_MS = 5 * 60_000;

const rows: ScheduledMeeting[] = [];
let fixture: { rows(): ScheduledMeeting[] } | null = null;
let seeded = false;

/** The mock world's rows are its fixture's (read each time, so a mock reset restores the seed); memory otherwise. */
async function table(): Promise<ScheduledMeeting[]> {
  if (!seeded && mockTranscriptEnabled()) {
    seeded = true;
    try {
      const mod = await import('../../mock/meeting-schedule.js');
      fixture = mod.meetingScheduleFixture;
      await mod.seedPastMeetings(assistantStore());
    } catch (e) { console.warn('[meeting-assistant] schedule seed failed', (e as Error).message); }
  }
  return fixture ? fixture.rows() : rows;
}

/** Seed the mock world now (the boot calls it, so the past minutes are there before anyone asks). */
export async function seedSchedule(): Promise<void> { await table(); }

export const scheduleStore = {
  async list(tenant: string): Promise<ScheduledMeeting[]> { return (await table()).filter((m) => m.tenant === tenant); },
  async get(id: string): Promise<ScheduledMeeting | null> { return (await table()).find((m) => m.id === id) ?? null; },
  async create(input: Omit<ScheduledMeeting, 'id' | 'joined' | 'lastProblem'>): Promise<ScheduledMeeting> {
    const row: ScheduledMeeting = { ...input, id: `sched-${randomUUID().slice(0, 8)}`, joined: null, lastProblem: null };
    (await table()).push(row);
    return row;
  },
  async patch(id: string, patch: Partial<ScheduledMeeting>): Promise<ScheduledMeeting | null> {
    const row = (await table()).find((m) => m.id === id);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  },
};

/** The meeting's people: its organizer and invitees, once each. */
export const peopleOf = (m: Pick<ScheduledMeeting, 'organizerId' | 'invitees'>): string[] => [...new Set([m.organizerId, ...m.invitees])];

/** Is the meeting on now (from a little before its start to its end)? */
export const isOn = (m: Pick<ScheduledMeeting, 'startsAt' | 'endsAt'>, now: number): boolean => now >= m.startsAt - EARLY_MS && now < m.endsAt;

/** A person's session as the sweep acts for them: their grants and their first role in the meeting's tenant. Null: they hold none. */
export async function sessionFor(userId: string, tenant: string): Promise<Session | null> {
  const user = await getUser(userId).catch(() => null);
  const role = user?.grants?.[tenant]?.[0];
  if (!user || !role) return null;
  // The user's current session epoch: a token signed for this session (platform-api's lobby check, the media lookup) is refused
  // as stale when it carries 0 after the user has switched persona or revoked sessions.
  return { sub: userId, name: user.displayName, role, tenant, grants: user.grants, epoch: user.epoch, iat: Math.floor(Date.now() / 1000) } as Session;
}

/** The live call in a lobby (its newest), or null. */
export async function liveCallIn(lobby: string): Promise<string | null> {
  if (!hasCallChatRuntime()) return null;
  const ids = await callChatRuntime().liveCallIds(lobby).catch(() => [] as string[]);
  return ids.at(-1) ?? null;
}

export type JoinOnTime = (session: Session, callId: string, opts: { confirmOver: boolean; scheduled: { title: string } }) =>
  Promise<{ ok: true } | { ok: false; words: string }>;

/**
 * One pass: every meeting on now with Milo invited ahead and not yet joined, whose call has someone in it, has Milo join. Returns
 * how many joined. `join` is the route's `inviteFresh` (passed in, so this file does not import the routes).
 */
export async function joinScheduledMeetings(join: JoinOnTime, now: number = Date.now()): Promise<number> {
  let joined = 0;
  for (const m of await table()) {
    if (!m.milo || m.joined || !isOn(m, now)) continue;
    const callId = await liveCallIn(m.lobby);
    if (!callId) continue;
    const seated = (await callChatRuntime().seatedUsers(callId).catch(() => [])).filter((u) => u.active);
    if (!seated.length) continue;
    // Milo is already in this call (someone invited it by hand), or was dismissed from it: the schedule does nothing more.
    if (await assistantStore().get(callId).catch(() => null)) { m.joined = { callId, at: now }; continue; }
    const session = await sessionFor(m.milo.invitedBy, m.tenant);
    if (!session) { m.lastProblem = `${ASSISTANT_NAME} could not join: the person who invited it no longer has a role here.`; continue; }
    m.joined = { callId, at: now }; // claimed before the await: a second pass never joins twice
    try {
      const out = await join(session, callId, { confirmOver: m.milo.confirmOverBudget, scheduled: { title: m.title } });
      if (out.ok) { joined += 1; m.lastProblem = null; continue; }
      m.lastProblem = out.words;
      await postNoticeQuietly(callId, `${ASSISTANT_NAME} was invited to "${m.title}" ahead of time but could not join: ${out.words}`);
    } catch (e) {
      m.joined = null; // a call that ended or a set-up problem: tried again next pass
      m.lastProblem = (e as Error).message;
    }
  }
  return joined;
}

let timer: NodeJS.Timeout | null = null;
/** Start the sweep (every 10 seconds); idempotent. */
export function startScheduleSweep(join: JoinOnTime, everyMs = 10_000): void {
  if (timer) return;
  timer = setInterval(() => { void joinScheduledMeetings(join).catch((e) => console.warn('[meeting-assistant] schedule sweep failed', (e as Error).message)); }, everyMs);
  timer.unref?.();
}

/** The initiative a lobby belongs to (re-exported for the routes). */
export { initiativeOfLobby };

/** The scheduled meeting whose call this is (Milo joined it on its own), or null. */
export async function scheduledMeetingOfCall(callId: string): Promise<ScheduledMeeting | null> {
  return (await table()).find((m) => m.joined?.callId === callId) ?? null;
}

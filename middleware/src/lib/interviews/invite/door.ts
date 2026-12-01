// When the waiting room opens (ledger C-30, audit CM-63). A candidate who opened their link a day early used to knock,
// ring the seats' bells and read "The interviewer has been told you are here". Now a scheduled round's waiting room opens
// a set number of minutes before its time (INTERVIEWS_DOOR_OPENS_MINUTES, default 15): before then the knock is refused
// (routes/interview-invite.ts answers 409 with reason `too-early` and the time it opens) and no bell rings, and the
// guest's page says when the interview is and that they can come back. A round with no time set keeps the old
// behaviour: its waiting room is always open, and so does a round whose call the lead has already started. Pure apart from the setting's reader; the clock is an argument.

/** How many minutes before the start the waiting room opens, when the deployment sets nothing. */
export const DOOR_OPENS_MINUTES = 15;
export const DOOR_OPENS_SETTING = 'INTERVIEWS_DOOR_OPENS_MINUTES';
export const DOOR_OPENS_RANGE = Object.freeze({ min: 5, max: 240 });

const warned = new Set<string>();

/** The lead this deployment opens the waiting room with. A value that is not a whole number in range falls back and says so once. Never throws. */
export function doorOpensMinutes(env: NodeJS.ProcessEnv = process.env, warn: (line: string) => void = (l) => console.warn(l)): number {
  const raw = env[DOOR_OPENS_SETTING]?.trim();
  if (!raw) return DOOR_OPENS_MINUTES;
  const n = Number(raw);
  const { min, max } = DOOR_OPENS_RANGE;
  if (/^\d+$/.test(raw) && Number.isSafeInteger(n) && n >= min && n <= max) return n;
  const once = `${DOOR_OPENS_SETTING}=${raw}`;
  if (!warned.has(once)) {
    warned.add(once);
    warn(`[interviews] ${DOOR_OPENS_SETTING} must be a whole number from ${min} to ${max}; using the default, ${DOOR_OPENS_MINUTES}.`);
  }
  return DOOR_OPENS_MINUTES;
}

// The mock world's seed puts the guest walks' rounds tomorrow and later (stamped from the wall clock at reset), and every
// walk and the call film knock on them. The mock control plane (POST /api/__mock/interviews/clock { door: 'open' })
// may hold the door open for a walk; a full reset, or { door: 'default' }, puts the rule back. Nowhere else can.
let heldOpen = false;
/** Hold every waiting room open (`true`) or put the rule back. `mockPlane` must be true; returns whether it was taken. */
export function setDoorHeldOpen(open: boolean, mockPlane: boolean): boolean {
  if (!mockPlane) return false;
  heldOpen = open;
  return true;
}
/** Whether the mock plane holds the door open. */
export const doorHeldOpen = (): boolean => heldOpen;

/** When the waiting room opens for a round set for `scheduledAt`; null for a round with no time (always open). */
export function doorOpensAt(scheduledAt: string | null, minutes: number): Date | null {
  if (!scheduledAt) return null;
  const at = Date.parse(scheduledAt);
  return Number.isFinite(at) ? new Date(at - minutes * 60_000) : null;
}

/** The instant the waiting room opens, as ISO, while it is still shut at `now`; null once it is open (or always open). */
export function doorShutUntil(scheduledAt: string | null, now: Date, minutes: number = doorOpensMinutes()): string | null {
  if (heldOpen) return null;
  const opens = doorOpensAt(scheduledAt, minutes);
  return opens && now.getTime() < opens.getTime() ? opens.toISOString() : null;
}

/** The same for a round: a live round (the lead started the call early) is always open. */
export function roundDoorShutUntil(round: { scheduledAt: string | null; state: string }, now: Date, minutes?: number): string | null {
  return round.state === 'live' ? null : doorShutUntil(round.scheduledAt, now, minutes);
}

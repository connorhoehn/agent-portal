// The timer behind the overdue-scorecard reminder (ledger row C-17), on soon-sweep.ts's pattern: an interval this service
// owns, unref'd, bounded work per tick, safe to run twice, doing nothing while the interviews flag is off.
//
// Once only: each ring's key (round, person, end) is stored with the round (Interview.overdueRung, ledger C-32), claimed in
// one store write before the bell goes, so a second tick, a second instance or a restart cannot ring twice, and a mock
// reset (which reseeds the rounds) forgets them. The bell's id still carries the round and the person (social-notify.ts),
// so the inbox keeps it once as well.
import { interviewsEnabled } from './flag.js';
import { loadWorld } from './store.js';
import { interviewsStore } from './store-select.js';
import { dueOverdue, overdueHours } from './overdue.js';
import { notifyInterviewScorecardOverdue, notifyInterviewScorecardOverdueRecruiter } from '../social-notify.js';
import { interviewsNowMs } from './clock.js';

export const OVERDUE_TICK_MS = 60_000;
/** Most rings sent in one tick; the rest wait for the next. */
const MAX_PER_TICK = 200;

export interface OverdueDeps {
  now: () => number;
  load: () => Promise<Awaited<ReturnType<typeof loadWorld>>>;
  ring: typeof notifyInterviewScorecardOverdue;
  /** The recruiter's copy (ledger C-29, audit CA-5). */
  ringRecruiter: typeof notifyInterviewScorecardOverdueRecruiter;
  /** Claim one seat's ring in the store; false when it was already claimed. */
  claim: (interviewId: string, key: string) => Promise<boolean>;
  enabled: () => boolean;
  /** The delay in hours, read once per tick (INTERVIEWS_SCORECARD_OVERDUE_HOURS). */
  hours: () => number;
}

const defaults: OverdueDeps = { now: interviewsNowMs, load: () => loadWorld(interviewsStore()), ring: notifyInterviewScorecardOverdue,
  ringRecruiter: notifyInterviewScorecardOverdueRecruiter,
  claim: (id, key) => interviewsStore().claimOverdueRing(id, key), enabled: interviewsEnabled, hours: () => overdueHours() };

/** One pass; returns how many rings it sent. Never throws. */
export async function runOverdueTick(deps: Partial<OverdueDeps> = {}): Promise<number> {
  const d = { ...defaults, ...deps };
  try {
    if (!d.enabled()) return 0;
    const nowMs = d.now();
    const hours = d.hours();
    const world = await d.load();
    const rungKeys = new Set(world.interviews.flatMap((i) => i.overdueRung ?? []));
    const due = dueOverdue(world.interviews, world.scorecards, nowMs, rungKeys, hours).slice(0, MAX_PER_TICK);
    const byInterview = new Map<string, typeof due>();
    for (const r of due) byInterview.set(r.interview.id, [...(byInterview.get(r.interview.id) ?? []), r]);
    let sent = 0;
    for (const rings of byInterview.values()) {
      const interview = rings[0]!.interview;
      const opening = world.openings.find((o) => o.id === world.applications.find((a) => a.id === interview.applicationId)?.openingId);
      // Claimed in the store before the bell, so an overlapping tick or another instance skips them.
      const claimed: typeof rings = [];
      for (const r of rings) if (await d.claim(interview.id, r.key)) claimed.push(r);
      if (!claimed.length) continue;
      await d.ring({
        interviewId: interview.id, hours,
        openingTitle: opening?.title ?? 'an opening',
        roundName: opening?.kit.rounds.find((x) => x.id === interview.roundId)?.name ?? 'Interview',
        userIds: claimed.map((r) => r.userId),
      });
      sent += claimed.length;
      // The opening's recruiter hears once per round too, claimed with the round's end under their own key.
      if (opening?.recruiterId && interview.endedAt && await d.claim(interview.id, `${interview.id}|recruiter:${opening.recruiterId}|${interview.endedAt}`)) {
        await d.ringRecruiter({
          interviewId: interview.id, hours, owing: rings.length,
          openingTitle: opening.title, roundName: opening.kit.rounds.find((x) => x.id === interview.roundId)?.name ?? 'Interview',
          userIds: [opening.recruiterId],
        });
      }
    }
    return sent;
  } catch (err) {
    console.warn(`[interviews] overdue-scorecard tick failed: ${(err as Error).message}`);
    return 0;
  }
}

/** Start the interval; returns its stopper. */
export function startInterviewsOverdueSweep(everyMs = OVERDUE_TICK_MS): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void runOverdueTick().finally(() => { busy = false; });
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

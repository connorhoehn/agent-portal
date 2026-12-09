// An opening's health (the candidates lane, 8 December): one table-first read of how the hiring loop for one opening is
// going. Pure over the world the reader may see, plus the opening's spend rows read once.
//
//   stages    each stage the opening's applications pass through: how many are there now, the median days they have sat
//             in it, and how many left the loop from it (rejected or withdrawn straight after it)
//   panel     each person seated on the opening's rounds: rounds led and sat on, still to run, scorecards owed and late
//   money     what the opening has cost so far, split the way a person reads it: calls (listening), Milo (coach, speech,
//             tools) and code runs, from the spend ledger rows attributed to its rounds
//   flags     the plain sentences a hiring manager acts on: someone stuck too long, a person carrying most rounds, a
//             scorecard late
//
// Nothing here writes; the route answers it to the opening's readers (routes/interviews/openings.ts).

import type { ApplicationStage, Interview, InterviewsWorld, Opening } from './types.js';
import type { People } from './views.js';
import { INTERVIEWS_SOURCE, parseInterviewSourceId, callOfMeetingSourceId, type InterviewSpendPart } from './spend.js';

const DAY = 86_400_000;

/** The stages in the order the loop runs them; the closed ones last. */
const LOOP: readonly ApplicationStage[] = ['applied', 'screening', 'interviewing', 'debrief', 'offer', 'hired', 'on-hold', 'rejected', 'withdrawn'];
const OUT: ReadonlySet<ApplicationStage> = new Set(['rejected', 'withdrawn']);
const FINAL: ReadonlySet<ApplicationStage> = new Set(['hired', 'rejected', 'withdrawn']);
/** How long a candidate may sit in a stage before the health view says so. */
const STUCK_DAYS: Partial<Record<ApplicationStage, number>> = { applied: 5, screening: 7, interviewing: 14, debrief: 3, offer: 7 };
const UPCOMING: ReadonlySet<Interview['state']> = new Set(['assigned', 'accepted', 'ready', 'live']);
const HELD: ReadonlySet<Interview['state']> = new Set(['ended', 'scored', 'reviewed']);

export interface StageHealth {
  stage: ApplicationStage;
  now: number;
  /** Median whole days the people now in it have sat there; null when nobody is. */
  medianDays: number | null;
  /** The longest anyone now in it has sat there, with who. */
  longest: { name: string; days: number } | null;
  /** How many reached it at some point. */
  reached: number;
  /** How many left the loop (rejected or withdrawn) straight from it. */
  droppedFrom: number;
}

export interface PanelLoad {
  person: { id: string; name: string };
  led: number;
  satOn: number;
  upcoming: number;
  scorecardsOwed: number;
  /** Owed for more than two days since the round ended. */
  scorecardsLate: number;
}

export interface OpeningCost {
  callsUsd: number;
  miloUsd: number;
  runsUsd: number;
  totalUsd: number;
  /** Rows with no price yet (counted, not summed). */
  unpriced: number;
  roundsHeld: number;
  /** Total over rounds held, or null before any. */
  perRoundUsd: number | null;
  capUsd: number | null;
}

export interface OpeningHealth {
  opening: { id: string; title: string };
  candidates: number;
  active: number;
  hired: number;
  stages: StageHealth[];
  panel: PanelLoad[];
  cost: OpeningCost | null;
  flags: string[];
  asOf: string;
}

const days = (fromIso: string, nowMs: number): number => Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / DAY));
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const round2 = (n: number): number => Math.round(n * 100) / 100;

const PART_GROUP: Readonly<Record<InterviewSpendPart, 'calls' | 'milo' | 'runs'>> = { listening: 'calls', coach: 'milo', speech: 'milo', tools: 'milo', run: 'runs' };

/** The opening's spend split into calls, Milo and runs, from the ledger rows of its rounds. */
export async function openingCost(world: InterviewsWorld, opening: Opening): Promise<OpeningCost> {
  const { ledgerRowsForSource } = await import('../../providers/spend-ledger.js');
  const rows = await ledgerRowsForSource(INTERVIEWS_SOURCE);
  const apps = new Set(world.applications.filter((a) => a.openingId === opening.id).map((a) => a.id));
  const rounds = world.interviews.filter((i) => apps.has(i.applicationId));
  const ids = new Set(rounds.map((i) => i.id));
  const byCall = new Map(rounds.filter((i) => i.callId).map((i) => [i.callId!, i.id]));
  const sum = { calls: 0, milo: 0, runs: 0 };
  let unpriced = 0;
  for (const r of rows) {
    const door = parseInterviewSourceId(r.sourceId);
    let group: 'calls' | 'milo' | 'runs' | null = null;
    if (door) group = door.openingId === opening.id && ids.has(door.interviewId) ? PART_GROUP[door.part] : null;
    else {
      // A meeting-assistant row on one of this opening's calls: Milo in the call.
      const call = callOfMeetingSourceId(r.sourceId);
      group = call && byCall.has(call) ? 'milo' : null;
    }
    if (!group) continue;
    if (r.costUsd == null) unpriced += 1; else sum[group] += r.costUsd;
  }
  const total = sum.calls + sum.milo + sum.runs;
  const held = rounds.filter((i) => HELD.has(i.state)).length;
  return {
    callsUsd: round2(sum.calls), miloUsd: round2(sum.milo), runsUsd: round2(sum.runs), totalUsd: round2(total), unpriced,
    roundsHeld: held, perRoundUsd: held ? round2(total / held) : null, capUsd: opening.budgetCapUsd,
  };
}

/** The health of one opening as the reader's world holds it. `cost` is null for a reader who may not read its money. */
export function openingHealth(args: { world: InterviewsWorld; opening: Opening; people: People; nowMs: number; cost: OpeningCost | null }): OpeningHealth {
  const { world, opening, people, nowMs } = args;
  const apps = world.applications.filter((a) => a.openingId === opening.id);
  const candidateName = new Map(world.candidates.map((c) => [c.id, c.name]));
  const appIds = new Set(apps.map((a) => a.id));
  const rounds = world.interviews.filter((i) => appIds.has(i.applicationId));

  const stages: StageHealth[] = LOOP.map((stage) => {
    const here = apps.filter((a) => a.stage === stage);
    const sat = here.map((a) => ({ name: candidateName.get(a.candidateId) ?? 'A candidate', days: days(a.history.at(-1)?.at ?? a.appliedAt, nowMs) }));
    const longest = sat.reduce<{ name: string; days: number } | null>((m, s) => (!m || s.days > m.days ? s : m), null);
    let reached = 0;
    let droppedFrom = 0;
    for (const a of apps) {
      const path = [a.history.length ? null : 'applied', ...a.history.map((h) => h.stage)].filter(Boolean) as ApplicationStage[];
      if (path.includes(stage) || a.stage === stage) reached += 1;
      for (let k = 1; k < path.length; k += 1) if (path[k - 1] === stage && OUT.has(path[k]!) && !OUT.has(stage)) droppedFrom += 1;
    }
    return { stage, now: here.length, medianDays: median(sat.map((s) => s.days)), longest: FINAL.has(stage) ? null : longest, reached, droppedFrom };
  }).filter((s) => s.reached > 0 || s.now > 0 || !OUT.has(s.stage));

  const load = new Map<string, PanelLoad>();
  const of = (id: string): PanelLoad => {
    let l = load.get(id);
    if (!l) { l = { person: { id, name: people(id).name }, led: 0, satOn: 0, upcoming: 0, scorecardsOwed: 0, scorecardsLate: 0 }; load.set(id, l); }
    return l;
  };
  for (const i of rounds) {
    if (i.state === 'cancelled' || i.state === 'declined') continue;
    const seated = [i.leadId, ...i.panelIds];
    for (const id of seated) {
      const l = of(id);
      if (id === i.leadId) l.led += 1; else l.satOn += 1;
      if (UPCOMING.has(i.state)) l.upcoming += 1;
      if (i.state === 'ended') {
        const waived = (i.waivers ?? []).some((w) => w.userId === id);
        const inCard = world.scorecards.some((s) => s.interviewId === i.id && s.interviewerId === id);
        if (!inCard && !waived) {
          l.scorecardsOwed += 1;
          if (i.endedAt && nowMs - Date.parse(i.endedAt) > 2 * DAY) l.scorecardsLate += 1;
        }
      }
    }
  }
  const panel = [...load.values()].sort((a, b) => (b.led + b.satOn) - (a.led + a.satOn) || a.person.name.localeCompare(b.person.name));

  const flags: string[] = [];
  for (const s of stages) {
    const limit = STUCK_DAYS[s.stage];
    if (limit && s.longest && s.longest.days > limit) flags.push(`${s.longest.name} has been in ${STAGE_WORDS[s.stage]} for ${s.longest.days} days.`);
  }
  for (const p of panel) if (p.scorecardsLate) flags.push(`${p.person.name} owes ${p.scorecardsLate === 1 ? 'a scorecard' : `${p.scorecardsLate} scorecards`} more than two days after the round.`);
  const seats = panel.reduce((n, p) => n + p.led + p.satOn, 0);
  const top = panel[0];
  if (top && panel.length > 1 && seats >= 4 && (top.led + top.satOn) / seats > 0.5) flags.push(`${top.person.name} sits on ${top.led + top.satOn} of the ${seats} seats; spread the next rounds.`);
  const dropped = stages.reduce((n, s) => n + s.droppedFrom, 0);
  const worst = [...stages].sort((a, b) => b.droppedFrom - a.droppedFrom)[0];
  if (worst && worst.droppedFrom >= 2 && worst.droppedFrom / dropped >= 0.5) flags.push(`Most candidates who left did so after ${STAGE_WORDS[worst.stage]} (${worst.droppedFrom} of ${dropped}).`);
  if (args.cost?.capUsd != null && args.cost.totalUsd > args.cost.capUsd * 0.8) flags.push(`This opening has used ${Math.round((args.cost.totalUsd / args.cost.capUsd) * 100)}% of its budget.`);

  return {
    opening: { id: opening.id, title: opening.title },
    candidates: apps.length,
    active: apps.filter((a) => !FINAL.has(a.stage)).length,
    hired: apps.filter((a) => a.stage === 'hired').length,
    stages, panel, cost: args.cost, flags, asOf: new Date(nowMs).toISOString(),
  };
}

const STAGE_WORDS: Readonly<Record<ApplicationStage, string>> = {
  applied: 'Applied', screening: 'Screening', interviewing: 'Interviewing', debrief: 'Debrief', offer: 'Offer',
  hired: 'Hired', 'on-hold': 'On hold', rejected: 'Rejected', withdrawn: 'Withdrawn',
};

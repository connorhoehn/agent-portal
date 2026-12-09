// /api/interviews — the scorecard (docs/interviews-tenant-plan.md row I5.3; decisions 6, 14, 15, 20; contract D8).
// Mounted in routes/interviews.ts with one line, after the router's ViewInterviews gate.
//
//   GET  /interviews/:id/scorecard   the lead and each panel member: their own latest scorecard with its earlier
//                                    versions (or none), the competencies the round assesses with their anchors, whether they may
//                                    submit now, and the others' scorecards on the candidate only once their own is in
//                                    (scope.ts othersRevealed). The recruiter, the opening's hiring manager and the
//                                    admin read every submission as it arrives, and submit nothing.
//   POST /interviews/:id/scorecard   ConductInterview plus the seat: submit the first version, or correct it (a new
//                                    version, with `reason`, against `basedOn`, the latest version the page read).
//                                    Body `{ ratings: [{ competencyId, rating 1..4, note }], recommendation, summary,
//                                    reason?, basedOn }`. There is no field naming the author: it is always the
//                                    signed-in person, so nobody submits for someone else and Milo never writes one.
//
// Outside the viewer's scope (another round's interviewer, another opening's hiring manager) the interview is not
// found: 404, as phase 0 does. A submit from outside the seats is 404 too; a role without ConductInterview is
// refused at the action (403). A stale submit is 409 with the scorecard as it now reads. When every seated
// person's scorecard is in, the interview moves to `scored` (one compare-and-set write).

import { leadCardIn, miloAdvice, miloRecommendationShown, pooledRatings, MILO_ADVICE_RULE, type MiloAdvice, type StoredMiloAdvice } from '../../lib/interviews/milo-recommendation.js';
import { scorecardSubmitted } from '../../lib/interviews/result-bells.js';
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { asyncHandler, NotFoundError } from '../../lib/async-handler.js';
import { requireAction, resolveSession } from '../../lib/authz.js';
import { seatOf } from '../../lib/interviews/assign.js';
import { indexFor, param } from '../../lib/interviews/request.js';
import { ratingsAtRecap, readRecap } from '../../lib/interviews/recap/index.js';
import { blindOn, othersRevealed, reachOf } from '../../lib/interviews/scope.js';
import {
  NO_SCORECARD_HERE, SCORECARD_LIMITS, checkScorecard, scorecardCompetencies, isScoredNow, newScorecardVersion, redFlagsOfRound, stateRefusal, submitMove, versionsOf,
} from '../../lib/interviews/scorecard.js';
import { interviewsStore } from '../../lib/interviews/store-select.js';
import { loadWorld } from '../../lib/interviews/store.js';
import type { Interview, KitCompetency, KitRedFlag, Opening, RoundType, Scorecard, Seat } from '../../lib/interviews/types.js';
import type { ScorecardView, WorldIndex } from '../../lib/interviews/views.js';
import { interviewsNow } from '../../lib/interviews/clock.js';

export const scorecardsRouter = Router();
const conduct = requireAction('ConductInterview');

/** One scorecard by someone else, with the round it judges. */
export type OtherScorecard = ScorecardView & { interviewId: string; round: string };

/** D8: what GET /interviews/:id/scorecard answers. */
export interface ScorecardPageView {
  interview: {
    id: string; state: Interview['state']; endedAt: string | null; revision: number;
    round: { id: string; name: string; type: RoundType; minutes: number };
    candidate: { id: string; name: string };
    opening: { id: string; title: string };
    /** The viewer's seat; null for the recruiter, the hiring manager and the admin, who read and never submit. */
    seat: Seat | null;
    /** Who leads the round: their scorecard is the one Milo's recommendation waits for. */
    leadId: string;
  };
  /**
   * What this scorecard rates, with what each point of the scale means, in the kit's order (scorecard.ts
   * scorecardCompetencies): the round's competencies, plus any the viewer's own latest version rated outside them.
   */
  competencies: KitCompetency[];
  /** The ids of the competencies the round assesses (kit.ts competenciesOfRound), in the kit's order: each must be rated. */
  required: string[];
  /** A board round's red flags by group (its questions' answer key), for the "Red flags seen" checklist; empty otherwise. */
  redFlags: Array<{ group: KitRedFlag['group']; text: string }>;
  /** The viewer's own latest scorecard with the versions before it; null before they submit (and for readers). */
  mine: ScorecardView | null;
  /** Whether the viewer may submit (or correct) now, and if not, why in one sentence. */
  canSubmit: boolean;
  refusal: string | null;
  /** True while the others' scorecards are hidden because the viewer's own is not in yet. */
  othersHidden: boolean;
  /** The others' scorecards on this candidate's application that the viewer may read, this round first. */
  others: OtherScorecard[];
  limits: typeof SCORECARD_LIMITS;
  /** Whether the page shows Milo's recommendation: off unless INTERVIEWS_MILO_RECOMMENDATION is `on` (ledger C-9). */
  miloRecommends: boolean;
  /**
   * Milo's recommendation on the round's submitted scorecards as the viewer may read them (the server's rule, ledger C-9);
   * null while the setting is off, before the round ended, and while the viewer may not read the recap (a seated person
   * before their own scorecard is in, who asks POST .../scorecard/advice with their draft instead).
   */
  advice: MiloAdvice | null;
}

const READ_ONLY = 'Only the interviewers on this round fill in its scorecard.';

/** The page as `viewerId` reads it; null when the interview is outside their scope. */
function pageView(ix: WorldIndex, interviews: readonly Interview[], id: string): ScorecardPageView | null {
  const viewer = ix.viewer;
  const i = ix.world.interviews.find((x) => x.id === id);
  const app = i ? ix.applications.get(i.applicationId) : undefined;
  const opening = app ? ix.openings.get(app.openingId) : undefined;
  const candidate = app ? ix.candidates.get(app.candidateId) : undefined;
  if (!i || !app || !opening || !candidate) return null;
  const seat = seatOf(i, viewer.id);
  // An interviewer's scope is already their own seats; this keeps a reassigned-away interviewer out too.
  if (!seat && reachOf(viewer.role) === 'assigned') return null;
  const roundName = (iv: Interview) => opening.kit.rounds.find((r) => r.id === iv.roundId)?.name ?? 'Round';
  const mine = seat ? ix.scorecardViews(i.id, opening.kit.competencies).find((s) => s.interviewer.id === viewer.id) ?? null : null;
  // The world is scoped: an interviewer's holds the others' only once theirs is in (scope.ts othersRevealed).
  const othersHidden = reachOf(viewer.role) === 'assigned' && !othersRevealed(ix.world, viewer.id, app.id);
  const rounds = interviews.filter((x) => x.applicationId === app.id).sort((a, b) => (a.id === i.id ? -1 : b.id === i.id ? 1 : 0));
  const others = othersHidden ? [] : rounds.flatMap((iv) => ix.scorecardViews(iv.id, opening.kit.competencies)
    .filter((s) => s.interviewer.id !== viewer.id || iv.id !== i.id)
    .map((s) => ({ ...s, interviewId: iv.id, round: roundName(iv) })));
  const refusal = seat ? stateRefusal(i.state, mine !== null) : READ_ONLY;
  return {
    interview: {
      id: i.id, state: i.state, endedAt: i.endedAt, revision: i.revision,
      round: { id: i.roundId, name: roundName(i), type: i.type, minutes: i.minutes },
      candidate: { id: candidate.id, name: candidate.name },
      opening: { id: opening.id, title: opening.title },
      seat,
      leadId: i.leadId,
    },
    ...structuredClone(scorecardCompetencies(i, opening.kit, versionsOf(ix.world.scorecards, i.id, viewer.id))),
    // A board round's red flags (its questions' answer key): the checklist the scorecard offers; empty for any other round.
    redFlags: redFlagsOfRound(i, opening.kit),
    mine,
    canSubmit: refusal === null,
    refusal,
    othersHidden,
    others,
    limits: SCORECARD_LIMITS,
    miloRecommends: miloRecommendationShown(),
    advice: null,
  };
}

const ENDED: ReadonlySet<Interview['state']> = new Set(['ended', 'scored', 'reviewed']);

/** The round's competencies the rule weighs, by name, in the kit's order. */
const requiredOf = (opening: Opening, required: readonly string[]) => required.map((id) => ({ id, name: opening.kit.competencies.find((k) => k.id === id)?.name ?? id }));

/**
 * Milo's recommendation as the server gives it (ledger C-9): `ratings` against the round's recap, waiting for the lead's
 * scorecard (in among `cards`, or the lead's own draft when `draftingSeat` is the lead). The same call answers the page,
 * the draft preview and the version a submit keeps, so what is stored is what was shown.
 */
async function adviceOn(i: Interview, opening: Opening, required: readonly string[], ratings: Record<string, number[]>, cards: ReadonlyArray<Pick<Scorecard, 'interviewerId'>>, draftingSeat: Seat | null): Promise<MiloAdvice> {
  return miloAdvice({
    required: requiredOf(opening, required), ratings, recap: await readRecap({ interview: i, opening }),
    leadIn: leadCardIn({ leadId: i.leadId, draftingSeat, cards }),
  });
}

/**
 * The cards a drafter's advice is judged against (audit B-8): someone whose own scorecard is not in yet is judged on their
 * own ratings alone, as if theirs were the lead's, so the answer never says whether anyone else (the lead) has submitted.
 * Once their own is in, they may read the others, and the lead's gate applies as on the page.
 */
function drafterView(i: Interview, hasOwn: boolean, all: readonly Scorecard[], seat: Seat | null): { cards: ReadonlyArray<Pick<Scorecard, 'interviewerId'>>; seat: Seat | null } {
  return hasOwn ? { cards: all.filter((s) => s.interviewId === i.id), seat } : { cards: [{ interviewerId: i.leadId }], seat: 'lead' };
}

async function readPage(req: Request, id: string): Promise<ScorecardPageView | null> {
  const [ix, interviews] = await Promise.all([indexFor(req), interviewsStore().listInterviews()]);
  const view = pageView(ix, interviews, id);
  if (!view || !view.miloRecommends || !ENDED.has(view.interview.state)) return view;
  const i = ix.world.interviews.find((x) => x.id === id)!;
  const app = ix.applications.get(i.applicationId)!;
  const opening = ix.openings.get(app.openingId)!;
  // Only for a viewer who may read the recap: a seated person once their own scorecard is in, a reader not blind on it.
  if (view.interview.seat ? view.mine === null : blindOn(ix.world, ix.viewer.id, app.id)) return view;
  const cards = ix.scorecardsOf(i.id);
  return { ...view, advice: await adviceOn(i, opening, view.required, pooledRatings(cards), cards, null) };
}

/** A draft's ratings as the rule reads them: each rated competency of the round, one rating each. */
function draftRatingsOf(body: unknown, required: readonly string[]): Record<string, number[]> | null {
  const list = (body as { ratings?: unknown } | null)?.ratings;
  if (!Array.isArray(list) || list.length > 50) return null;
  const out: Record<string, number[]> = {};
  for (const r of list) {
    const { competencyId, rating } = (r ?? {}) as { competencyId?: unknown; rating?: unknown };
    if (typeof competencyId !== 'string' || !Number.isInteger(rating) || (rating as number) < 1 || (rating as number) > 4) return null;
    if (required.includes(competencyId)) out[competencyId] = [rating as number];
  }
  return out;
}

const NO_ADVICE_HERE = 'Milo has no recommendation to show here.';

// The decide step's preview (ledger C-9): the seated person's draft ratings, as their scorecard would keep them on submit.
// Only with the setting on, the round ended, and once they may read the recap (opened it, or their scorecard is in).
scorecardsRouter.post('/interviews/:id/scorecard/advice', conduct, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  if (!miloRecommendationShown()) throw new NotFoundError(NO_ADVICE_HERE);
  const world = await loadWorld(interviewsStore());
  const i = world.interviews.find((x) => x.id === param(req, 'id'));
  const seat = i ? seatOf(i, session.sub) : null;
  const app = i ? world.applications.find((a) => a.id === i.applicationId) : undefined;
  const opening = app ? world.openings.find((o) => o.id === app.openingId) : undefined;
  if (!i || !seat || !opening || !ENDED.has(i.state)) throw new NotFoundError(NO_ADVICE_HERE);
  const mine = versionsOf(world.scorecards, i.id, session.sub);
  if (!mine.length && !(await ratingsAtRecap(i.id, session.sub))) throw new NotFoundError(NO_ADVICE_HERE);
  const rates = scorecardCompetencies(i, opening.kit, mine);
  const ratings = draftRatingsOf(req.body, rates.required);
  res.setHeader('Cache-Control', 'no-store');
  if (!ratings) { res.status(400).json({ error: 'Send the draft ratings as a list of competencies rated 1 to 4.' }); return; }
  const judged = drafterView(i, mine.length > 0, world.scorecards, seat);
  res.json({ advice: await adviceOn(i, opening, rates.required, ratings, judged.cards, judged.seat) });
}));

scorecardsRouter.get('/interviews/:id/scorecard', asyncHandler(async (req, res) => {
  const view = await readPage(req, param(req, 'id'));
  if (!view) throw new NotFoundError(NO_SCORECARD_HERE);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ scorecard: view });
}));

/** Move the interview to `scored` once every seat's scorecard is in; a race re-reads and tries once more. */
async function scoreIfComplete(id: string): Promise<void> {
  const store = interviewsStore();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const world = await loadWorld(store);
    const i = world.interviews.find((x) => x.id === id);
    if (!i || !isScoredNow(i, world.scorecards)) return;
    const out = await store.markScored(i.id, i.revision);
    if (out.ok || out.reason === 'not-found') return;
  }
}

scorecardsRouter.post('/interviews/:id/scorecard', conduct, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const id = param(req, 'id');
  const store = interviewsStore();
  const world = await loadWorld(store);
  const i = world.interviews.find((x) => x.id === id);
  if (!i || !seatOf(i, session.sub)) throw new NotFoundError(NO_SCORECARD_HERE);
  const app = world.applications.find((a) => a.id === i.applicationId);
  const opening = app ? world.openings.find((o) => o.id === app.openingId) : undefined;
  if (!opening) throw new NotFoundError(NO_SCORECARD_HERE);

  res.setHeader('Cache-Control', 'no-store');
  const rates = scorecardCompetencies(i, opening.kit, versionsOf(world.scorecards, i.id, session.sub));
  const checked = checkScorecard(req.body, rates.competencies, rates.required, redFlagsOfRound(i, opening.kit).map((f) => f.text));
  if (!checked.ok) { res.status(400).json({ error: checked.fields[0]!.message, fields: checked.fields }); return; }
  const { reason, basedOn, ...input } = checked.value;

  const move = submitMove(i, session.sub, versionsOf(world.scorecards, i.id, session.sub), basedOn, reason !== null);
  if (!move.ok) {
    if (move.reason === 'no-seat') throw new NotFoundError(NO_SCORECARD_HERE);
    const status = move.reason === 'needs-reason' ? 400 : 409;
    res.status(status).json({ error: move.message, ...(move.reason === 'needs-reason' ? { fields: [{ field: 'reason', message: move.message }] } : {}), scorecard: await readPage(req, id) });
    return;
  }

  const atRecap = await ratingsAtRecap(i.id, session.sub);
  // What the decide step showed them (ledger C-9): the same advice on the ratings they submit, kept with the version.
  // Nothing while the setting is off or before they could read the recap, as nothing was shown.
  const seen = miloRecommendationShown() && (atRecap !== null || move.version > 1)
    ? await adviceOn(i, opening, rates.required, Object.fromEntries(input.ratings.filter((r) => rates.required.includes(r.competencyId)).map((r) => [r.competencyId, [r.rating]])),
      ...((v) => [v.cards, v.seat] as const)(drafterView(i, move.version > 1, world.scorecards, seatOf(i, session.sub))))
    : null;
  const row = newScorecardVersion({
    id: `sc-${randomUUID()}`, interviewId: i.id, authorId: session.sub, version: move.version, input, reason,
    at: interviewsNow().toISOString(),
    // RECAP STEP (row I5.2): the ratings as they stood when this person first opened the recap (E3), never the request's.
    ratingsAtRecap: atRecap,
    miloAdvice: seen ? { ...seen, rule: MILO_ADVICE_RULE } as StoredMiloAdvice : null,
  });
  const out = await store.addScorecardVersion(row);
  if (!out.ok) {
    res.status(409).json({ error: 'Your scorecard was submitted from another window. The page now shows what was saved.', scorecard: await readPage(req, id) });
    return;
  }
  // The draft has become the scorecard: it goes now (routes/interviews/private-notes.ts).
  await store.deleteScorecardDraft(i.id, session.sub);
  await scoreIfComplete(i.id);
  void scorecardSubmitted(i.id, session.sub, move.version); // the submitted / every-scorecard-in bells (I5.6)
  res.status(201).json({ scorecard: await readPage(req, id) });
}));

// Who sees which interviews rows (docs/interviews-tenant-plan.md, decision 2; row I0.5).
//
// Cedar decides that a role may read the tenant at all (ViewInterviews); it
// cannot see rows, so the row rule lives here, in one pure function both
// stores' rows pass through:
//
//   recruiter        everything in the tenant
//   interviewer      the interviews they lead or sit on the panel of, and
//                    through each its application, candidate and opening.
//                    Scorecards: their own, every version. The others' on a
//                    candidate's application (any round, every version) only
//                    once their own is in: `othersRevealed` (decision 14,
//                    row I5.3). Until then they read none of them.
//   hiring-manager   the openings they are hiring manager of, and everything
//                    that hangs off them: applications, candidates,
//                    interviews and their scorecards, as they arrive
//                    (decision 15)
//   admin            everything (the cross-tenant break-glass role)
//
// A seat follows every role the person holds in the tenant (ledger row C-7):
// a hiring manager who also holds `interviewer` and is seated on a round of
// another hiring manager's opening reads THAT round as its interviewer
// (`seatViewer`), so conducts and scores it without switching role, and reads
// nothing there an interviewer could not. Whatever their role, a person seated
// on a round of an application reads the other interviewers' scorecards on it
// only once their own is in (`blindScorecards`, decision C-15).
//   anything else    nothing (requireTenant and ViewInterviews refuse first)

import type { Interview, InterviewsWorld, Scorecard } from './types.js';

export interface Viewer {
  id: string;
  role: string;
}

/** Who reads an opening's money: its recruiters, its hiring manager (scope already narrows them to their own openings) and the admin. */
const MONEY_READERS: ReadonlySet<string> = new Set(['recruiter', 'hiring-manager', 'admin']);
export const mayReadOpeningMoney = (role: string): boolean => MONEY_READERS.has(role);

/**
 * Who reads an application's stage history, so the hiring decision and its reason (E4 #29): the recruiter, the
 * opening's hiring manager (scope narrows them to their own openings) and the admin. An interviewer never does,
 * even for a candidate they interviewed: the profile read sends them an empty history.
 */
export const mayReadStageHistory = (role: string): boolean => MONEY_READERS.has(role);

/**
 * Who reads a candidate's whole record on the profile (email, notes, the stored résumé id, when it was added): the
 * recruiter, the opening's hiring manager (scope narrows them to their own openings) and the admin. An interviewer
 * reads only what conducting their round needs: `profileCandidate` in views.ts.
 */
export const mayReadCandidateContact = (role: string): boolean => MONEY_READERS.has(role);

/**
 * The viewer a request about one interview reads it as (row C-7): a hiring manager seated on a round outside their
 * own openings (`seatedOn`, lib/interviews/seat.ts) reads that round as an interviewer; everyone else, and every
 * other round, keeps their own viewer.
 */
export function seatViewer(world: Pick<InterviewsWorld, 'openings' | 'applications' | 'interviews'>, viewer: Viewer, seatedOn: string | undefined): Viewer {
  if (viewer.role !== 'hiring-manager' || !seatedOn) return viewer;
  const i = world.interviews.find((x) => x.id === seatedOn);
  if (!i || (i.leadId !== viewer.id && !i.panelIds.includes(viewer.id))) return viewer;
  const app = world.applications.find((a) => a.id === i.applicationId);
  const opening = world.openings.find((o) => o.id === app?.openingId);
  return opening && opening.hiringManagerId === viewer.id ? viewer : { id: viewer.id, role: 'interviewer' };
}

export type Reach = 'everything' | 'assigned' | 'own-openings' | 'nothing';

export function reachOf(role: string): Reach {
  if (role === 'recruiter' || role === 'admin') return 'everything';
  if (role === 'interviewer') return 'assigned';
  if (role === 'hiring-manager') return 'own-openings';
  return 'nothing';
}

/** Rounds that did not go ahead owe nobody a scorecard. */
const NOT_HELD: ReadonlySet<Interview['state']> = new Set(['declined', 'cancelled']);

/**
 * Others hidden until yours is in (decision 14, row I5.3): may interviewer `viewerId` read the other interviewers'
 * scorecards on application `applicationId`? Only when they hold a seat on at least one of its rounds and their own
 * scorecard is in for EVERY round of it they sit on (declined and cancelled rounds aside). So a panel member who has
 * not submitted reads nobody's, and an interviewer with a later round still to run on the same candidate reads
 * nobody's until that one is in too: nothing they read can anchor a judgement they have yet to make.
 */
export function othersRevealed(world: Pick<InterviewsWorld, 'interviews' | 'scorecards'>, viewerId: string, applicationId: string): boolean {
  const mine = world.interviews.filter((i) => i.applicationId === applicationId && !NOT_HELD.has(i.state)
    && (i.leadId === viewerId || i.panelIds.includes(viewerId)));
  if (!mine.length) return false;
  return mine.every((i) => world.scorecards.some((s: Scorecard) => s.interviewId === i.id && s.interviewerId === viewerId));
}

/**
 * The blind rule for a seated viewer of any role (row C-7, decision C-15): on every application where `viewerId` holds
 * a seat on a round that went ahead, the other interviewers' scorecards stay hidden until `othersRevealed` (their own
 * is in for every such round). A recruiter, hiring manager or admin keeps the rest of their reach; only the anchoring
 * read is withheld. A person seated nowhere reads the scorecards unchanged.
 */
export function blindScorecards(world: Pick<InterviewsWorld, 'interviews' | 'scorecards'>, viewerId: string, scorecards: readonly Scorecard[]): Scorecard[] {
  const seatedApps = new Set(world.interviews.filter((i) => !NOT_HELD.has(i.state)
    && (i.leadId === viewerId || i.panelIds.includes(viewerId))).map((i) => i.applicationId));
  if (!seatedApps.size) return [...scorecards];
  const blind = new Set([...seatedApps].filter((a) => !othersRevealed(world, viewerId, a)));
  if (!blind.size) return [...scorecards];
  const blindRounds = new Set(world.interviews.filter((i) => blind.has(i.applicationId)).map((i) => i.id));
  return scorecards.filter((s) => s.interviewerId === viewerId || !blindRounds.has(s.interviewId));
}

/** Does `viewerId` sit on a round of `applicationId` whose others' scorecards are still hidden from them? */
export const blindOn = (world: Pick<InterviewsWorld, 'interviews' | 'scorecards'>, viewerId: string, applicationId: string): boolean =>
  world.interviews.some((i) => i.applicationId === applicationId && !NOT_HELD.has(i.state)
    && (i.leadId === viewerId || i.panelIds.includes(viewerId))) && !othersRevealed(world, viewerId, applicationId);

const EMPTY: InterviewsWorld = { openings: [], candidates: [], applications: [], interviews: [], scorecards: [] };

/** The part of `world` the viewer may read. Rows keep the store's order. */
export function visibleWorld(world: InterviewsWorld, viewer: Viewer): InterviewsWorld {
  const reach = reachOf(viewer.role);
  if (reach === 'everything') return { ...world, scorecards: blindScorecards(world, viewer.id, world.scorecards) };
  if (reach === 'nothing') return { ...EMPTY };

  if (reach === 'assigned') {
    const interviews = world.interviews.filter((i) => i.leadId === viewer.id || i.panelIds.includes(viewer.id));
    const appIds = new Set(interviews.map((i) => i.applicationId));
    const applications = world.applications.filter((a) => appIds.has(a.id));
    const candidateIds = new Set(applications.map((a) => a.candidateId));
    const openingIds = new Set(applications.map((a) => a.openingId));
    const interviewIds = new Set(interviews.map((i) => i.id));
    // Every round of the applications whose others' scorecards the viewer may read (row I5.3).
    const revealed = new Set([...appIds].filter((a) => othersRevealed(world, viewer.id, a)));
    const readable = new Set(world.interviews.filter((i) => revealed.has(i.applicationId)).map((i) => i.id));
    return {
      openings: world.openings.filter((o) => openingIds.has(o.id)),
      candidates: world.candidates.filter((c) => candidateIds.has(c.id)),
      applications,
      interviews,
      scorecards: world.scorecards.filter((s) => (interviewIds.has(s.interviewId) && s.interviewerId === viewer.id) || readable.has(s.interviewId)),
    };
  }

  // own-openings
  const openings = world.openings.filter((o) => o.hiringManagerId === viewer.id);
  const openingIds = new Set(openings.map((o) => o.id));
  const applications = world.applications.filter((a) => openingIds.has(a.openingId));
  const appIds = new Set(applications.map((a) => a.id));
  const candidateIds = new Set(applications.map((a) => a.candidateId));
  const interviews = world.interviews.filter((i) => appIds.has(i.applicationId));
  const interviewIds = new Set(interviews.map((i) => i.id));
  return {
    openings,
    candidates: world.candidates.filter((c) => candidateIds.has(c.id)),
    applications,
    interviews,
    scorecards: blindScorecards(world, viewer.id, world.scorecards.filter((s) => interviewIds.has(s.interviewId))),
  };
}

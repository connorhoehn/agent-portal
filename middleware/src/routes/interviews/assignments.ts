// /api/interviews assignment writes (docs/interviews-tenant-plan.md row I1.4; decisions 2, 16 and 20): assign a
// round, answer a seat, reassign. The reads (GET /interviews, /interviews/:id) are in routes/interviews.ts; this
// sub-router is mounted there with one line, after the router's ViewInterviews gate.
//
// The same six steps as the openings writes (routes/interviews/openings.ts), in the same order:
//
//   1. the mount        requireTenant('interviews'), the server flag, ViewInterviews (routes/interviews.ts)
//   2. the authority    assigning and reassigning: requireAction('AssignInterviews'), the recruiter's (and the
//                       cross-tenant admin's). Answering: requireAction('ConductInterview'), the interviewer's.
//                       Both are already registered (lib/authz.ts CAPABILITY_ACTIONS: "assign and schedule a
//                       round", "accept, prepare, run, score an assigned round"), so this row adds no action.
//                       Refused for everyone else on every id alike (403), so it confirms nothing.
//   3. the row          in the viewer's scope (lib/interviews/scope.ts via indexFor), else 404: an interviewer
//                       without a seat on the round never learns it exists.
//   4. the input        checked by lib/interviews/assign.ts: 400 with `{ error, fields }`, one plain sentence per field.
//                       Answering also needs the seat: the session's own, never one named in the body, so a
//                       recruiter cannot accept for anyone; a viewer who sees the round but holds no seat on it
//                       (the cross-tenant admin) is refused (403).
//   5. the write        a compare-and-set against the revision the page loaded (store.ts InterviewWrites): 409
//                       with the row as it now is when someone else wrote first.
//   6. the answer       the row as the read route shapes it, from a fresh read; then the bell (lib/social-notify.ts),
//                       never awaited by the answer and never carrying anything about the candidate. Assigning,
//                       re-seating and timing also answer `conflicts`: the seats already booked on another round
//                       at an overlapping time (lib/interviews/conflicts.ts, ledger row C-17), a warning only.
//
// The panel's notice (decision 5, its last sentence; lib/interviews/consent/panel-notice.ts): accepting a seat, lead or
// panel, is refused with 409 `{ needsNotice }` and changes nothing until the session's own person has acknowledged the
// CURRENT version of the candidate's notice; POST /interviews/:id/panel-notice keeps that acknowledgement, once per
// person and version. Declining never needs it. Rounds accepted under an earlier version stay accepted; GET
// /interviews/panel-notice (F2, row I6.4) lets My interviews ask such a person again, blocking nothing.

import { forgetCantMake } from '../../lib/interviews/cant-make.js';
import { Router, type Request, type Response } from 'express';
import { asyncHandler, NotFoundError } from '../../lib/async-handler.js';
import { requireAction, requireActionOr, resolveSession } from '../../lib/authz.js';
import { followsSeat } from '../../lib/interviews/seat.js';
import {
  answerSeat, applyReassignment, assignProblemsLine, checkAnswer, checkAssignment, checkReassignment, checkTime, interviewIdFor, newInterview, newlySeated, reasksSeats, timeProblemsLine, unseated,
} from '../../lib/interviews/assign.js';
import type { FieldProblem } from '../../lib/interviews/kit.js';
import { acknowledgedCurrent, checkAcknowledgement, panelNoticeOf, pendingRoundsOf } from '../../lib/interviews/consent/panel-notice.js';
import { panelNoticeStore } from '../../lib/interviews/consent/panel-notice-store.js';
import { indexFor, param } from '../../lib/interviews/request.js';
import { interviewsStore } from '../../lib/interviews/store-select.js';
import type { WriteResult } from '../../lib/interviews/store.js';
import { INTERVIEWS_TENANT, type Interview } from '../../lib/interviews/types.js';
import { UNKNOWN_ROUND, type WorldIndex } from '../../lib/interviews/views.js';
import { notifyInterviewDeclined, notifyInterviewSeated, notifyInterviewTimed, notifyInterviewUnseated } from '../../lib/social-notify.js';
import { listUsers } from '../../providers/identity.js';
import { interviewsNow } from '../../lib/interviews/clock.js';

export const assignmentsRouter = Router();
const assign = requireAction('AssignInterviews');
const conduct = requireAction('ConductInterview');

const NO_INTERVIEW = 'There is no interview here that you can open.';
const STALE = 'Someone else changed this round while you were looking at it. It now shows what was saved: check it, then make your change again.';
const OUT_OF_DATE = 'This page is out of date. Reload it and make the change again.';
const NEEDS_NOTICE = 'Read the notice about recording and transcripts before you accept. The interviewers are recorded too.';

/** The people who may sit on a round: holders of the interviewer role in this tenant. */
async function interviewers(): Promise<Array<{ id: string; name: string }>> {
  return (await listUsers())
    .filter((u) => (u.grants[INTERVIEWS_TENANT] ?? []).includes('interviewer'))
    .map((u) => ({ id: u.id, name: u.displayName }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The people a decline is told to: holders of the recruiter role in this tenant. */
async function recruiters(): Promise<string[]> {
  return (await listUsers()).filter((u) => (u.grants[INTERVIEWS_TENANT] ?? []).includes('recruiter')).map((u) => u.id);
}

function refuse(res: Response, what: 'assign' | 'reassign' | 'answer', fields: FieldProblem[]): void {
  res.status(400).json({ error: assignProblemsLine(what, fields.length), fields });
}

function revisionOf(req: Request): number | null {
  const r = (req.body as Record<string, unknown> | undefined)?.['revision'];
  return typeof r === 'number' && Number.isInteger(r) && r >= 1 ? r : null;
}

/** What a bell may say about a round: the opening's title and the round's name. Nothing about the candidate. */
function bellWords(ix: WorldIndex, i: Interview): { openingTitle: string; roundName: string } {
  const opening = ix.openings.get(ix.applications.get(i.applicationId)?.openingId ?? '');
  return { openingTitle: opening?.title ?? 'an opening', roundName: opening?.kit.rounds.find((r) => r.id === i.roundId)?.name ?? UNKNOWN_ROUND };
}

/**
 * Steps 5 and 6: the row as the viewer now reads it (null when the write took it out of their scope). A write that
 * seats people or sets a time (`withConflicts`) also answers the seats already booked elsewhere then (conflicts.ts):
 * the write has succeeded all the same.
 */
async function answerWrite(req: Request, res: Response, result: WriteResult<Interview>, status = 200, withConflicts = false): Promise<WorldIndex | null> {
  if (!result.ok && result.reason === 'not-found') throw new NotFoundError(NO_INTERVIEW);
  const ix = await indexFor(req);
  const now = ix.world.interviews.find((i) => i.id === result.row.id);
  const row = now ? ix.interviewRow(now) : null;
  res.setHeader('Cache-Control', 'no-store');
  if (!result.ok) { res.status(409).json({ error: STALE, interview: row }); return null; }
  const reasked = res.locals['reasked'] === undefined ? {} : { reasked: res.locals['reasked'] === true };
  res.status(status).json(withConflicts ? { interview: row, conflicts: now ? ix.conflictsOf(now) : [], ...reasked } : { interview: row });
  return ix;
}

/** Who the assign form may seat. */
assignmentsRouter.get('/interviewers', assign, asyncHandler(async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: await interviewers() });
}));

/** Assign a round. Body: `{ applicationId, roundId, leadId, panelIds }`. The new round has no time (row I1.5 sets it). */
assignmentsRouter.post('/interviews', assign, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const ix = await indexFor(req);
  const checked = checkAssignment(req.body, ix.world, new Set((await interviewers()).map((p) => p.id)));
  if (!checked.ok) { refuse(res, 'assign', checked.problems); return; }
  const store = interviewsStore();
  const app = ix.applications.get(checked.value.applicationId)!;
  const opening = ix.openings.get(app.openingId)!;
  const id = interviewIdFor(new Set((await store.listInterviews()).map((i) => i.id)));
  const created = await store.createInterview(newInterview(checked.value, opening, id, session.sub, interviewsNow().toISOString()));
  if (!created) { res.status(409).json({ error: 'Another round was assigned at the same moment. Try again.' }); return; }
  // The first round of an application that has not started interviewing moves it to Interviewing, in the history as the recruiter's move. A write that loses a race is left to whoever won it.
  if (app.stage === 'applied' || app.stage === 'screening') {
    await store.decideStage(app.id, { stage: 'interviewing', at: interviewsNow().toISOString(), by: session.sub, reason: 'A round was assigned.' }, app.history.length).catch(() => undefined);
  }
  const after = await answerWrite(req, res, { ok: true, row: created }, 201, true);
  if (after) void notifyInterviewSeated({ interviewId: created.id, ...bellWords(after, created), userIds: [created.leadId, ...created.panelIds], actorId: session.sub, reassigned: false });
}));

/** Answer the seat the session holds. Body: `{ revision, answer: 'accept' | 'decline', reason? }`. */
assignmentsRouter.post('/interviews/:id/answer', conduct, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const ix = await indexFor(req);
  const i = ix.world.interviews.find((x) => x.id === param(req, 'id'));
  if (!i) throw new NotFoundError(NO_INTERVIEW);
  const revision = revisionOf(req);
  if (revision === null) { res.status(400).json({ error: OUT_OF_DATE, fields: [] }); return; }
  const checked = checkAnswer(req.body);
  if (!checked.ok) { refuse(res, 'answer', checked.problems); return; }
  // Answered against the row as the page saw it: a page older than the row is told so before anything else.
  if (i.revision !== revision) { await answerWrite(req, res, { ok: false, reason: 'stale', row: i }); return; }
  const out = answerSeat(i, session.sub, checked.value, interviewsNow().toISOString());
  if (!out.ok) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(out.reason === 'no-seat' ? 403 : 409).json({ error: out.message, interview: ix.interviewRow(i) });
    return;
  }
  // The panel's notice: an Accept waits for the current version's acknowledgement; nothing is written until then.
  if (checked.value.answer === 'accept' && !(await acknowledgedCurrent(session.sub))) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(409).json({ error: NEEDS_NOTICE, needsNotice: panelNoticeOf(), interview: ix.interviewRow(i) });
    return;
  }
  const words = bellWords(ix, i);
  const written = await interviewsStore().answerSeat(i.id, out.change, revision);
  await answerWrite(req, res, written);
  if (written.ok && checked.value.answer === 'decline') {
    void recruiters().then((ids) => notifyInterviewDeclined({ interviewId: i.id, ...words, recruiterIds: ids, declinerId: session.sub, seat: out.seat }));
  }
}));

/**
 * F2: the panel's notice for the signed-in person, so My interviews can ask again after the notice changes (row I6.4).
 * `{ notice, acknowledged, pendingRounds, roundId }`: whether they acknowledged the CURRENT version, how many accepted,
 * not yet finished rounds they hold, and the first of them (the round the existing POST acknowledges against; null
 * when there is none). Declared here, above the `/interviews/:id` read in routes/interviews.ts, so the path is never
 * read as an id. It blocks nothing: the seats stay accepted.
 */
// Row C-7: a hiring manager or recruiter who also holds `interviewer` is asked too; their seats are their own, so they
// are read from every round, not only those their own role reaches.
const conductOrSeat = requireActionOr('ConductInterview', (req, res, next) => {
  const session = resolveSession(req);
  if (session && followsSeat(session)) { next(); return; }
  res.status(403).json({ error: 'Forbidden', action: 'ConductInterview', role: session?.role, tenant: session?.tenant });
});

assignmentsRouter.get('/interviews/panel-notice', conductOrSeat, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const pending = pendingRoundsOf(await interviewsStore().listInterviews(), session.sub);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ notice: panelNoticeOf(), acknowledged: await acknowledgedCurrent(session.sub), pendingRounds: pending.length, roundId: pending[0] ?? null });
}));

/**
 * Acknowledge the panel's notice on the way to accepting a seat on this round. Body: `{ version }`, the notice version
 * the page showed. Always for the session's own person: the body names nobody, so a recruiter or a hiring manager
 * (who hold no ConductInterview) cannot post one, and an interviewer cannot post one for a colleague. The round must
 * be in scope (404) and the person must hold a seat on it (403), as answering does. A version that is not the
 * current one is 409 with the current notice. A second acknowledgement of the same version keeps the first.
 */
assignmentsRouter.post('/interviews/:id/panel-notice', conduct, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const ix = await indexFor(req);
  const i = ix.world.interviews.find((x) => x.id === param(req, 'id'));
  if (!i) throw new NotFoundError(NO_INTERVIEW);
  res.setHeader('Cache-Control', 'no-store');
  if (i.leadId !== session.sub && !i.panelIds.includes(session.sub)) {
    res.status(403).json({ error: 'You do not have a seat on this round, so there is no notice for you to read here.' });
    return;
  }
  const checked = checkAcknowledgement(req.body);
  if (!checked.ok) {
    if (checked.reason === 'invalid') { res.status(400).json({ error: checked.message, fields: [{ path: 'version', message: checked.message }] }); return; }
    res.status(409).json({ error: checked.message, needsNotice: panelNoticeOf() });
    return;
  }
  const kept = await panelNoticeStore().acknowledge({ userId: session.sub, noticeVersion: checked.version, acknowledgedAt: interviewsNow().toISOString(), interviewId: i.id });
  res.status(kept.created ? 201 : 200).json({ acknowledgement: { version: kept.row.noticeVersion, at: kept.row.acknowledgedAt } });
}));

/** Change who sits on a round. Body: `{ revision, leadId, panelIds }`. */
assignmentsRouter.put('/interviews/:id/panel', assign, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const ix = await indexFor(req);
  const i = ix.world.interviews.find((x) => x.id === param(req, 'id'));
  if (!i) throw new NotFoundError(NO_INTERVIEW);
  const revision = revisionOf(req);
  if (revision === null) { res.status(400).json({ error: OUT_OF_DATE, fields: [] }); return; }
  if (i.revision !== revision) { await answerWrite(req, res, { ok: false, reason: 'stale', row: i }); return; }
  const checked = checkReassignment(req.body, i, new Set((await interviewers()).map((p) => p.id)));
  if (!checked.ok) { refuse(res, 'reassign', checked.problems); return; }
  const written = await interviewsStore().reassign(i.id, applyReassignment(i, checked.value), revision);
  const after = await answerWrite(req, res, written, 200, true);
  if (after && written.ok) {
    void notifyInterviewSeated({ interviewId: i.id, ...bellWords(after, i), userIds: newlySeated(i, checked.value), actorId: session.sub, reassigned: true });
    // Someone who declined the seat asked to be off it: only the people taken off unasked are told (CA-27).
    void notifyInterviewUnseated({ interviewId: i.id, ...bellWords(after, i), userIds: unseated(i, checked.value).filter((p) => !i.declines.some((d) => d.userId === p)), actorId: session.sub });
  }
}));

/** Set, change or clear a round's time (row I1.5). Body: `{ revision, scheduledAt: ISO instant | null }`. Does not move the state. */
assignmentsRouter.put('/interviews/:id/time', assign, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const ix = await indexFor(req);
  const i = ix.world.interviews.find((x) => x.id === param(req, 'id'));
  if (!i) throw new NotFoundError(NO_INTERVIEW);
  const revision = revisionOf(req);
  if (revision === null) { res.status(400).json({ error: OUT_OF_DATE, fields: [] }); return; }
  if (i.revision !== revision) { await answerWrite(req, res, { ok: false, reason: 'stale', row: i }); return; }
  const checked = checkTime(req.body, i);
  if (!checked.ok) { res.status(400).json({ error: timeProblemsLine(checked.problems.length), fields: checked.problems }); return; }
  // Another day asks every seat again (ledger C-29, CA-9); the same day keeps the acceptances and tells the seats.
  const reask = reasksSeats(i, checked.value.scheduledAt);
  const written = await interviewsStore().setTime(i.id, checked.value.scheduledAt, revision, reask);
  if (written.ok) res.locals['reasked'] = reask;
  // A new time answers the candidate's "I can't make this time": the store cleared it, and the window starts afresh (cant-make.ts).
  if (written.ok) forgetCantMake(i.id);
  const after = await answerWrite(req, res, written, 200, true);
  if (after && written.ok && checked.value.scheduledAt !== i.scheduledAt && (checked.value.scheduledAt !== null || i.scheduledAt !== null)) {
    void notifyInterviewTimed({ interviewId: i.id, ...bellWords(after, i), userIds: [i.leadId, ...i.panelIds], actorId: session.sub, changed: i.scheduledAt !== null, cleared: checked.value.scheduledAt === null, reask });
  }
}));

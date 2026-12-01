// /api/interviews — waiving a scorecard a seat owes (ledger C-29, gap audit 2026-11-30 CA-5). Mounted in
// routes/interviews.ts with one line, after the router's ViewInterviews gate. The rules are lib/interviews/waive.ts.
//
//   POST /interviews/:id/waive    the recruiter (AssignInterviews): one seat on an ended round stops owing its scorecard.
//                                 Body `{ interviewerId, reason, revision }`. When nobody owes any more, the round moves on
//                                 to `scored`, as the last scorecard in would move it.
//
// No new action: who owes a scorecard on a round is arranging the round (AssignInterviews, "assign and schedule a
// round"), as cancelling it is. Anyone without it, and anyone outside the tenant (the mount's requireTenant), reads the
// not-found (lib/interviews/gate.ts); outside the viewer's scope the round is not found (404). A seat that does not owe:
// 409 with a sentence. A stale revision: 409 with the round as it now is. The waiver (who, by whom, when, why) is kept
// on the round and shown on the debrief; it is the trail.

import { Router } from 'express';
import { asyncHandler, NotFoundError } from '../../lib/async-handler.js';
import { resolveSession } from '../../lib/authz.js';
import { interviewsNow } from '../../lib/interviews/clock.js';
import { interviewsAction } from '../../lib/interviews/gate.js';
import { indexFor, param } from '../../lib/interviews/request.js';
import { interviewsStore } from '../../lib/interviews/store-select.js';
import { checkWaive, stateAfterWaivers, waiveMove } from '../../lib/interviews/waive.js';

export const waiveRouter = Router();

const NO_INTERVIEW = 'There is no interview here that you can open.';
const STALE = 'Someone else changed this round while you were looking at it. Reload and try again.';

const assign = interviewsAction('AssignInterviews', NO_INTERVIEW);

waiveRouter.post('/interviews/:id/waive', assign, asyncHandler(async (req, res) => {
  const session = resolveSession(req)!;
  const ix = await indexFor(req);
  const i = ix.world.interviews.find((x) => x.id === param(req, 'id'));
  if (!i) throw new NotFoundError(NO_INTERVIEW);
  res.setHeader('Cache-Control', 'no-store');
  const checked = checkWaive(req.body);
  if (!checked.ok) {
    res.status(400).json({ error: checked.problems.length === 1 ? checked.problems[0]!.message : 'Some answers need another look.', fields: checked.problems });
    return;
  }
  const { interviewerId, reason, revision } = checked.value;
  if (i.revision !== revision) { res.status(409).json({ error: STALE, interview: { id: i.id, state: i.state, revision: i.revision } }); return; }
  const cards = ix.world.scorecards.filter((s) => s.interviewId === i.id);
  const out = waiveMove(i, interviewerId, cards);
  if (!out.ok) { res.status(out.status).json({ error: out.message, interview: { id: i.id, state: i.state, revision: i.revision } }); return; }
  const waivers = [{ userId: interviewerId, by: session.sub, at: interviewsNow().toISOString(), reason }];
  const written = await interviewsStore().waiveScorecards(i.id, waivers, stateAfterWaivers(i, waivers, cards), revision);
  if (!written.ok) {
    if (written.reason === 'not-found') throw new NotFoundError(NO_INTERVIEW);
    res.status(409).json({ error: STALE, interview: { id: written.row.id, state: written.row.state, revision: written.row.revision } });
    return;
  }
  res.json({ interview: { id: written.row.id, state: written.row.state, revision: written.row.revision, waived: interviewerId } });
}));

// A seat follows every role a person holds in the tenant (ledger row C-7). A hiring manager or recruiter who also
// holds `interviewer` is seated like anyone in the assign form's list (routes/interviews/assignments.ts); this lets
// them conduct and score that round without switching role.
//
// On a request about one interview (`/interviews/:id…`), when the session works in a role other than `interviewer`,
// holds `interviewer` in the tenant AND holds a seat (lead or panel) on that interview, the request's session carries
// `seatedOn: <id>`. Two things read it, and nothing else:
//   - authz.ts SEAT_ACTIONS: ConductInterview, refused to the session's own role, is asked again as `interviewer`;
//   - request.ts indexFor (scope.ts seatViewer): a hiring manager seated on another manager's opening reads that
//     round as its interviewer, and nothing there an interviewer could not.
// Every other action, round and read is decided on the session's single role as before. The marked session is a new
// object for this request only; the cookie never carries it.

import type { NextFunction, Request, Response } from 'express';
import { INTERVIEWS_TENANT, type Interview } from './types.js';
import { interviewsStore } from './store-select.js';
import { interviewOfLobby } from './lobby.js';

/** The role whose seat this follows. */
export const SEAT_ROLE = 'interviewer';

/** Does `person` hold a seat (lead or panel) on `interview`? */
export const holdsSeat = (interview: Pick<Interview, 'leadId' | 'panelIds'>, person: string): boolean =>
  interview.leadId === person || interview.panelIds.includes(person);

/** Would a session in `role` with these grants have its seat followed? Not an interviewer (already one), not the admin. */
export function followsSeat(session: { role: string; tenant: string; grants?: Readonly<Record<string, readonly string[]>> }): boolean {
  return session.tenant === INTERVIEWS_TENANT && session.role !== SEAT_ROLE && session.role !== 'admin'
    && (session.grants?.[INTERVIEWS_TENANT] ?? []).includes(SEAT_ROLE);
}

/** Express middleware, mounted at `/interviews/:id` after the ViewInterviews gate. */
export async function markSeat(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const session = req.session;
    const id = String(req.params['id'] ?? '');
    if (session && id && followsSeat(session)) {
      const interview = await interviewsStore().getInterview(id);
      if (interview && holdsSeat(interview, session.sub)) req.session = { ...session, seatedOn: id };
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * The interview whose call this is, when `session` would have its seat followed (followsSeat) and LEADS that round; null
 * otherwise (ledger C-7). Only the lead: the interview's Milo policy lets nobody else invite Milo, turn its voice on or
 * add time (lib/interviews/milo-policy.ts inviteRefusal), so marking a panel seat here would grant nothing.
 */
export async function ledRoundOfCall(session: { sub: string; role: string; tenant: string; grants?: Readonly<Record<string, readonly string[]>> }, lobby: string | null): Promise<string | null> {
  const id = lobby ? interviewOfLobby(lobby) : null;
  if (!id || !followsSeat(session)) return null;
  const interview = await interviewsStore().getInterview(id).catch(() => null);
  return interview && interview.leadId === session.sub ? interview.id : null;
}

/**
 * Express middleware for an interview's call (`/api/calls/:callId/assistant/{invite,voice,extend}`): a hiring manager or
 * recruiter who also holds `interviewer` and leads that round is marked seated on it, so InviteMeetingAssistant (authz.ts
 * SEAT_ACTIONS) is asked again as `interviewer`: they invite Milo into the round they lead, and no other call.
 */
export function markCallLead(lobbyOf: (callId: string) => Promise<string | null>) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const session = req.session;
      const callId = String(req.params['callId'] ?? '');
      if (session && callId && followsSeat(session)) {
        const led = await ledRoundOfCall(session, await lobbyOf(callId));
        if (led) req.session = { ...session, seatedOn: led };
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

// Who may answer an agent question that names its decider (ledger PL-1, audit PA-12).
//
// A consult may name the person it waits on ("escalated to Sienna Garcia, the
// release manager, who decides it"). Such a question is answered by that
// person, or by a role Work's decision rule already lets stand in for any
// decider (lib/decision-authority.ts DECIDE_OVERRIDE_ROLES: org-leader, admin),
// whichever inbox it is answered from (Work's Lab card or Pipelines' Approvals).
// A question that names no decider keeps its route's own rule.
//
// Conservative like decision-authority: a caller whose person cannot be
// resolved is not the decider.

import type { Session } from './session.js';
import { DECIDE_OVERRIDE_ROLES, decisionActor } from './decision-authority.js';

export interface ConsultDecider { personId: string; name: string }

export type ConsultAnswerVerdict = { ok: true } | { ok: false; error: string; waitingOn: ConsultDecider };

const overrides = DECIDE_OVERRIDE_ROLES as readonly string[];

export async function mayAnswerConsult(decider: ConsultDecider | null | undefined, session: Session | null | undefined): Promise<ConsultAnswerVerdict> {
  if (!decider) return { ok: true };
  const refuse: ConsultAnswerVerdict = { ok: false, waitingOn: decider, error: `This question waits on ${decider.name}, who decides it.` };
  if (!session?.sub) return refuse;
  if (overrides.includes(session.role) || (session.grants?.['orgiq'] ?? []).some((r) => overrides.includes(r))) return { ok: true };
  const actor = await decisionActor(session);
  return actor.personId === decider.personId ? { ok: true } : refuse;
}

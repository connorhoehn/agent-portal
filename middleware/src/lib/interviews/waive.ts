// Waiving a scorecard a seat owes (ledger C-29, gap audit 2026-11-30 CA-5). Pure rules; the route
// (routes/interviews/waive.ts) decides who is asking (AssignInterviews, the recruiter's) and the store appends the waiver
// against the round's revision.
//
//   waive     an ended round, a seat on it whose scorecard is not in and not yet waived; a reason is required.
//   close     an application that closes (hired, rejected, withdrawn, not moving forward): every seat still owing on its
//             ended rounds is waived with the closing as the reason, by whoever closed it.
//
// A seat that no longer owes is neither due on the round, nor on the seat's desk, nor rung by the overdue reminder. When
// no seat on an ended round owes any more, the round moves on to `scored`, as the last scorecard in would move it.

import type { Checked, FieldProblem } from './kit.js';
import { seatedOf } from './scorecard.js';
import type { WriteResult } from './store.js';
import type { ApplicationStage, Interview, InterviewState, Scorecard, ScorecardWaiver } from './types.js';

export const WAIVE_LIMITS = { reasonMin: 10, reasonMax: 1000 } as const;

/** The seats a waiver lets off. */
export const waivedSeats = (i: Pick<Interview, 'waivers'>): Set<string> => new Set((i.waivers ?? []).map((w) => w.userId));

/** The seats on a round that still owe a scorecard: seated, nothing submitted, not waived. Any state; callers decide which rounds owe. */
export function owingSeats(i: Pick<Interview, 'id' | 'leadId' | 'panelIds' | 'waivers'>, cards: readonly Pick<Scorecard, 'interviewId' | 'interviewerId'>[]): string[] {
  const authors = new Set(cards.filter((s) => s.interviewId === i.id).map((s) => s.interviewerId));
  const waived = waivedSeats(i);
  return [...new Set(seatedOf(i))].filter((p) => !authors.has(p) && !waived.has(p));
}

/** Where the round goes once these waivers are on it: `scored` when nobody owes any more, otherwise where it is. */
export function stateAfterWaivers(i: Pick<Interview, 'id' | 'leadId' | 'panelIds' | 'state'>, waivers: readonly ScorecardWaiver[], cards: readonly Pick<Scorecard, 'interviewId' | 'interviewerId'>[]): InterviewState {
  if (i.state !== 'ended') return i.state;
  return owingSeats({ ...i, waivers: [...waivers] }, cards).length ? 'ended' : 'scored';
}

export type WaiveMove = { ok: true } | { ok: false; status: 404 | 409; message: string };

/** May the scorecard `userId` owes on this round be waived now? */
export function waiveMove(i: Interview, userId: string, cards: readonly Scorecard[]): WaiveMove {
  if (!seatedOf(i).includes(userId)) return { ok: false, status: 409, message: 'That person does not sit on this round, so they owe no scorecard on it.' };
  if (i.state !== 'ended') return { ok: false, status: 409, message: 'Only a round that has ended and is waiting for scorecards has one to waive.' };
  if (waivedSeats(i).has(userId)) return { ok: false, status: 409, message: 'This scorecard was already waived.' };
  if (cards.some((s) => s.interviewId === i.id && s.interviewerId === userId)) return { ok: false, status: 409, message: 'This scorecard is in, so there is nothing to waive.' };
  return { ok: true };
}

export interface WaiveInput { interviewerId: string; reason: string; revision: number }
const BODY_KEYS: ReadonlySet<string> = new Set(['interviewerId', 'reason', 'revision']);

/** The body of POST /interviews/:id/waive: `{ interviewerId, reason, revision }`. Who waived it is the signed-in person. */
export function checkWaive(input: unknown): Checked<WaiveInput> {
  const body = input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const problems: FieldProblem[] = [];
  const extra = Object.keys(body).filter((k) => !BODY_KEYS.has(k));
  if (extra.length) problems.push({ path: extra[0]!, message: 'A waiver carries only whose scorecard, why, and what you read.' });
  const who = body['interviewerId'];
  if (typeof who !== 'string' || !who.trim()) problems.push({ path: 'interviewerId', message: 'Choose whose scorecard to waive.' });
  const reason = typeof body['reason'] === 'string' ? body['reason'].trim().replace(/\s+/g, ' ') : '';
  if (reason.length < WAIVE_LIMITS.reasonMin) problems.push({ path: 'reason', message: 'Say why in a sentence. Your reason is shown on the debrief.' });
  else if (reason.length > WAIVE_LIMITS.reasonMax) problems.push({ path: 'reason', message: `Keep the reason under ${WAIVE_LIMITS.reasonMax} characters.` });
  const revision = body['revision'];
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) problems.push({ path: 'revision', message: 'This page is out of date. Reload it and try again.' });
  if (problems.length) return { ok: false, problems };
  return { ok: true, value: { interviewerId: (who as string).trim(), reason, revision: revision as number } };
}

/** Stages that close an application for good or until it is reopened: owed scorecards close with it. */
export const CLOSING_STAGES: ReadonlySet<ApplicationStage> = new Set(['hired', 'rejected', 'withdrawn']);

const CLOSED_BECAUSE: Readonly<Partial<Record<ApplicationStage, string>>> = {
  hired: 'Closed with the application: the candidate was hired.',
  rejected: 'Closed with the application: the candidate is not moving forward.',
  withdrawn: 'Closed with the application: the candidate withdrew.',
};

/** The waivers that close an application's owed scorecards when it moves to `stage`: one per owing seat per ended round. */
export function closingWaivers(stage: ApplicationStage, rounds: readonly Interview[], cards: readonly Scorecard[], by: string, at: string): Array<{ interview: Interview; waivers: ScorecardWaiver[] }> {
  const reason = CLOSED_BECAUSE[stage];
  if (!reason) return [];
  return rounds.filter((i) => i.state === 'ended').flatMap((interview) => {
    const owing = owingSeats(interview, cards);
    return owing.length ? [{ interview, waivers: owing.map((userId) => ({ userId, by, at, reason, closed: true })) }] : [];
  });
}

/**
 * Close the owed scorecards of an application that just moved to `stage` (the stage moves, the hiring manager's reject
 * and withdraw call this after their own write). A round someone changed meanwhile is read again once; one that still
 * fails is left owing, and the next close or a recruiter's waiver takes it. Never throws.
 */
export async function closeOwedScorecards(
  store: { waiveScorecards(id: string, waivers: ScorecardWaiver[], state: InterviewState, revision: number): Promise<WriteResult<Interview>> },
  stage: ApplicationStage, rounds: readonly Interview[], cards: readonly Scorecard[], by: string, at: string,
): Promise<string[]> {
  const closed: string[] = [];
  for (const { interview, waivers } of closingWaivers(stage, rounds, cards, by, at)) {
    try {
      let r = await store.waiveScorecards(interview.id, waivers, stateAfterWaivers(interview, waivers, cards), interview.revision);
      if (!r.ok && r.reason === 'stale') {
        const again = closingWaivers(stage, [r.row], cards, by, at)[0];
        if (again) r = await store.waiveScorecards(r.row.id, again.waivers, stateAfterWaivers(r.row, again.waivers, cards), r.row.revision);
      }
      if (r.ok) closed.push(interview.id);
    } catch (err) {
      console.warn(`[interviews] closing owed scorecards on ${interview.id} failed: ${(err as Error).message}`);
    }
  }
  return closed;
}

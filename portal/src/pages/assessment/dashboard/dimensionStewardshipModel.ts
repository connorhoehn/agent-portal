// What a dimension's N/A request and its evidence let the signed-in person do
// (AT-4, audits AS-5, AS-25, AS-33, AS-35). Pure, so the page and its tests
// read one rule; the server enforces the same rules and refuses in a plain
// sentence when the page is stale.

import { fmtDate, type TeamEvidenceItem, type TeamException } from '../types.ts';

export interface Viewer {
  sub: string | null;
  canScore: boolean;
  canDecide: boolean;
}

/** The exception a dimension shows: the pending one, else the latest decided one. */
export function currentException(exceptions: TeamException[], dimensionId: string): TeamException | null {
  const forDim = exceptions.filter((e) => e.dimension_id === dimensionId);
  return forDim.find((e) => e.status === 'requested') ?? forDim.at(-1) ?? null;
}

/** AT-9: the mark a dimension carries in the dimension list while its N/A
 *  request is pending or after it was denied; none once approved (the
 *  dimension is then N/A and its row says so). */
export type RailNaMark = { label: string; tone: 'info' | 'warning'; title: string };
export function railNaMark(exceptions: TeamException[], dimensionId: string): RailNaMark | null {
  const ex = currentException(exceptions, dimensionId);
  if (ex?.status === 'requested') return { label: 'N/A asked', tone: 'info', title: 'An N/A request is waiting for a lead' };
  if (ex?.status === 'denied') return { label: 'N/A denied', tone: 'warning', title: 'A lead denied the N/A request' };
  return null;
}

/** Text as a sentence: one closing full stop, never two. */
function asSentence(text: string): string {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

function requester(ex: TeamException): string {
  if (ex.requested_by_name) return ex.requested_by_name;
  if (ex.requested_by?.startsWith('agent:')) return 'a scoring run';
  return ex.requested_by || 'someone before requesters were recorded';
}

function decider(ex: TeamException): string {
  return ex.approved_by_name || ex.approved_by || 'a lead';
}

/** The sentence the dimension shows about its N/A request, or null when there is none. */
export function exceptionSentence(ex: TeamException | null): string | null {
  if (!ex) return null;
  const when = (iso?: string | null) => (iso ? ` on ${fmtDate(iso)}` : '');
  const why = ex.decision_reason ? ` Reason: ${asSentence(ex.decision_reason)}` : '';
  if (ex.status === 'requested') {
    return `N/A requested by ${requester(ex)}${when(ex.requested_at)}: ${asSentence(ex.reason)} Waiting for a lead to decide.`;
  }
  if (ex.status === 'denied') {
    return `N/A denied by ${decider(ex)}${when(ex.approved_at)}. The dimension stays in scope. Asked by ${requester(ex)}: ${asSentence(ex.reason)}${why}`;
  }
  return `Not applicable, approved by ${decider(ex)}${when(ex.approved_at)}. Asked by ${requester(ex)}: ${asSentence(ex.reason)}${why}`;
}

export type DecisionAccess =
  | { kind: 'decide' }
  | { kind: 'own-request'; note: string }
  | { kind: 'not-a-lead'; note: string };

/** May this viewer approve, deny or change the decision on `ex`? */
export function decisionAccess(ex: TeamException, viewer: Viewer): DecisionAccess {
  if (!viewer.canDecide) return { kind: 'not-a-lead', note: 'A lead assessor or the program lead decides this.' };
  if (ex.requested_by && viewer.sub && ex.requested_by === viewer.sub) {
    return { kind: 'own-request', note: 'You asked for this, directly or through a run you started, so another lead or the program lead decides it.' };
  }
  return { kind: 'decide' };
}

/** May this viewer ask for N/A on the dimension now? */
export function mayRequest(ex: TeamException | null, viewer: Viewer): boolean {
  return viewer.canScore && (!ex || ex.status === 'denied');
}

/** Whether the viewer may correct an evidence item: its author, while it stands and the dimension is undecided. */
export function mayCorrect(item: TeamEvidenceItem, viewer: Viewer, decided: boolean): boolean {
  return viewer.canScore && !item.withdrawn_at && !decided && !!item.captured_by_sub && item.captured_by_sub === viewer.sub;
}

/** Whether the viewer may withdraw an evidence item: its author or a lead, while it stands. */
export function mayWithdraw(item: TeamEvidenceItem, viewer: Viewer): boolean {
  if (!viewer.canScore || item.withdrawn_at) return false;
  return viewer.canDecide || (!!item.captured_by_sub && item.captured_by_sub === viewer.sub);
}

/** "Withdrawn by Jonas Lindqvist on 1 Dec 2026: reason." */
export function withdrawnSentence(item: TeamEvidenceItem): string | null {
  if (!item.withdrawn_at) return null;
  return `Withdrawn by ${item.withdrawn_by ?? 'someone'} on ${fmtDate(item.withdrawn_at)}: ${asSentence(item.withdrawn_reason ?? '')} It no longer counts toward the grade.`;
}

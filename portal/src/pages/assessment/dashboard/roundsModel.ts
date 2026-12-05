// AT-2 (audit AS-2, AS-3): how a team's round and its publications read on
// the team page and the Dashboard. Pure, so the words are tested.

import type { AssessmentRound, TeamPublication } from '../types';
import { lifecycleDate } from './teamLifecycleModel.ts';

/** "Round 2 · Open" or "Round 1 · Signed off" — the header chip and the Dashboard cell. */
export function roundChipLabel(round: AssessmentRound | undefined): string {
  if (!round) return '';
  return `Round ${round.number} · ${round.signed_off_at ? 'Signed off' : 'Open'}`;
}

/** The sentence under the chip: who opened it, or who signed it off and that it is locked. */
export function roundLine(round: AssessmentRound | undefined): string {
  if (!round) return '';
  if (round.signed_off_at) {
    return `Round ${round.number} was signed off by ${round.signed_off_by ?? 'a lead'} on ${lifecycleDate(round.signed_off_at)} and is locked: its scores, evidence and exceptions cannot change.`;
  }
  const opened = `Round ${round.number} opened ${lifecycleDate(round.opened_at)} by ${round.opened_by}`;
  return round.reason ? `${opened}: ${round.reason}` : `${opened}.`;
}

export function isLocked(round: AssessmentRound | undefined): boolean {
  return !!round?.signed_off_at;
}

/**
 * Which round a piece of evidence is from, on the Evidence tab. A round counts
 * evidence captured since it opened (round 1 counts everything); evidence from
 * before does not count in this round's publications until it is recorded
 * again (the server's snapshot uses the same rule).
 */
/**
 * Which round a ledger entry counts in. A new round counts what was captured
 * after it opened, and an earlier entry once a person has confirmed it still
 * holds (AT-8: confirming carries it forward instead of recording it again).
 */
export function evidenceRound(
  capturedAt: string, round: AssessmentRound | undefined, provenanceId?: string,
): { label: string; counts: boolean; note: string | null } {
  if (!round || round.number === 1 || capturedAt >= round.opened_at) return { label: `Round ${round?.number ?? 1}`, counts: true, note: null };
  const confirmed = provenanceId ? round.confirmed?.find((c) => c.provenance_id === provenanceId) : undefined;
  if (confirmed) {
    return { label: `Round ${round.number}`, counts: true, note: `Carried from an earlier round; confirmed by ${confirmed.confirmed_by}, ${lifecycleDate(confirmed.confirmed_at)}.` };
  }
  return { label: `Before round ${round.number}`, counts: false, note: `Not counted in round ${round.number} until someone confirms it still holds.` };
}

/** AT-8: an earlier entry may be confirmed for the round while the round is open and the entry does not count yet. */
export function mayConfirmForRound(capturedAt: string, round: AssessmentRound | undefined, provenanceId: string): boolean {
  return !!round && !round.signed_off_at && !evidenceRound(capturedAt, round, provenanceId).counts;
}

export const PUBLICATION_KIND_LABELS: Record<TeamPublication['kind'], string> = {
  report: 'Report',
  sign_off: 'Signed off',
  round_closed: 'Round closed unsigned',
};

/** "Level 3", "N/A" or "Not assessed" for one frozen dimension. */
export function frozenLevel(level: number | null, isNa: boolean): string {
  if (isNa) return 'N/A';
  return level === null ? 'Not assessed' : `Level ${level}`;
}

/** The in-place confirmation sentence for publishing, with or without sign-off. */
export function publishConfirmLine(teamName: string, round: AssessmentRound | undefined, signOff: boolean): string {
  const n = round?.number ?? 1;
  return signOff
    ? `Publish ${teamName}'s result as it stands and sign off round ${n}? The round locks: nobody can change its scores, evidence or exceptions until a lead starts round ${n + 1}.`
    : `Publish ${teamName}'s result as it stands? The report is kept as published; later scoring does not change it.`;
}

/** The in-place confirmation for starting the next round: what carries and what does not. */
export function nextRoundConfirmLine(teamName: string, round: AssessmentRound | undefined): string {
  const n = round?.number ?? 1;
  const kept = round?.signed_off_at
    ? `Round ${n} stays as signed off.`
    : `Round ${n} was not signed off, so its result is kept in the history as "Round closed unsigned".`;
  return `Start round ${n + 1} for ${teamName}? ${kept} Scores start unassessed with round ${n}'s levels shown as the previous result; evidence stays on file but counts again only when recorded in the new round. Open questions close and exceptions clear.`;
}

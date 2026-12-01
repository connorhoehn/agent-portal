// The words for a team's lifecycle acts (AT-3): what a reset changes, said in
// the scorecard's own terms before it runs, and the "Previous result" a reset
// leaves on the team. Pure, so the confirmation and the scorecard line are
// tested without rendering.

import type { PreviousResult } from '../types';

/** "1 Dec 2026" — the day, as the server's history entry says it. */
export function lifecycleDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Everything a reset changes, one line each, for the confirmation: what goes,
 * what is kept and who is told. `openQuestions` is the scorecard's own count.
 */
export function resetConfirmLines(input: { openQuestions: number; lead: string }): string[] {
  const q = input.openQuestions;
  const lead = input.lead.trim();
  return [
    "Every dimension's score returns to unassessed, and the workflow goes back to step 1.",
    'The scores as they stand now are kept on the scorecard as the previous result.',
    'The change history and the evidence stay; the history gains an entry saying you reset it, and when.',
    q > 0
      ? `The ${q} open follow-up question${q === 1 ? '' : 's'} and any open review tasks are closed, with the reset as the reason.`
      : 'Any open review tasks are closed, with the reset as the reason.',
    "The team's exceptions, approved or pending, are cleared with the scores they excused; the history entry says how many.",
    lead ? `${lead}, the team's lead, is told.` : 'The team has no lead to tell.',
  ];
}

/** "15 assessed, 2 N/A" — the previous result in one phrase. */
export function previousResultCounts(prev: PreviousResult): string {
  const assessed = prev.dimensions.filter((d) => !d.is_na && d.level !== null).length;
  const na = prev.dimensions.filter((d) => d.is_na).length;
  return [`${assessed} of ${prev.dimensions.length} assessed`, na ? `${na} N/A` : null].filter(Boolean).join(', ');
}

/** "Previous result: 15 of 17 assessed, 2 N/A · reset by Jonas Lindqvist, 1 Dec 2026". */
export function previousResultLine(prev: PreviousResult): string {
  return `Previous result: ${previousResultCounts(prev)} · reset by ${prev.reset_by}, ${lifecycleDate(prev.reset_at)}`;
}

/** Each dimension's previous level, "L3", "N/A" or "—", keyed by dimension id. */
export function previousLevels(prev: PreviousResult): Array<{ dimensionId: string; label: string }> {
  return prev.dimensions.map((d) => ({
    dimensionId: d.dimension_id,
    label: d.is_na ? 'N/A' : d.level === null ? '—' : `L${d.level}`,
  }));
}

export type TeamActionKey = 'deck' | 'lead' | 'reset' | 'archive';

/**
 * Which items the scorecard's actions menu offers (AT-3): Reset and Archive
 * only with ManageTeamLifecycle (the lead assessor and the program lead), so
 * an assessor's menu has neither.
 */
export function teamActionKeys(caps: { canDeck: boolean; canScore: boolean; canLifecycle: boolean }): TeamActionKey[] {
  return [
    ...(caps.canDeck ? ['deck' as const] : []),
    ...(caps.canScore ? ['lead' as const] : []),
    ...(caps.canLifecycle ? ['reset' as const, 'archive' as const] : []),
  ];
}

// The request "Clear selected" sends on Submissions. It lives on its own, with
// no imports, so the middleware's route test can load this exact function and
// send its output to the real route (routes/__tests__/assessment-clear-contract.test.ts):
// the page once sent `{ items, reset_assessments }` to a route that reads
// `targets` and `reset`, and every Clear failed with a 400 (AS-1).

export const CLEAR_SUBMISSIONS_PATH = '/api/assessment/submissions/clear';

export interface ClearTarget {
  team_id: string;
  envelope_id: string;
}

export interface ClearSubmissionsBody {
  targets: ClearTarget[];
  /** Also return each cleared team's scores to unassessed. */
  reset: boolean;
}

/** Just enough of a list row (SubmissionRevisionGroup) to name what Clear removes. */
export interface ClearableSubmission {
  teamId: string;
  current: { envelope_id: string };
  superseded: ReadonlyArray<{ envelope_id: string }>;
}

/**
 * Every revision of each chosen submission. A row is one submission with its
 * earlier revisions folded under it; clearing only the newest revision left
 * the row on the list, showing the revision before it.
 */
export function clearTargetsFor(rows: ReadonlyArray<ClearableSubmission>): ClearTarget[] {
  return rows.flatMap((row) => [row.current, ...row.superseded].map((rev) => ({ team_id: row.teamId, envelope_id: rev.envelope_id })));
}

export function clearSubmissionsBody(targets: ClearTarget[], reset = true): ClearSubmissionsBody {
  return { targets, reset };
}

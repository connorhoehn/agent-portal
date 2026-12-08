import { StatStrip } from '@connorhoehn/ui-components/shared';
import { relativeTime } from '../../lib/relativeTime';
import { useCapabilities } from '../../lib/capabilities';

interface Props {
  /** Pre-formatted by ScoresPage.tsx's `showingLabel` — "56 people" when
   *  nothing is hidden, "Showing the first 14 of 56 people" once a filter or
   *  the page cap narrows what's shown, so this card never claims an
   *  org-wide count it isn't actually looking at. */
  peopleScoredLabel: string;
  avgComposite: number;
  topScore: number;
  departmentCount: number;
  mostRecentScoredAt: string | null;
}

// A single-row StatStrip, not a 4-tile grid plus its own freshness caption —
// that used to be two stacked blocks above the table (see DEFECTS.md #3).
// Freshness folds into the strip as one more item instead of a line of its
// own.
export function StatCards({ peopleScoredLabel, avgComposite, topScore, departmentCount, mostRecentScoredAt }: Props) {
  const { can, ready } = useCapabilities();
  /**
   * "run the scoring agent" is only an instruction if you can run it.
   *
   * Scores is visible to org-leader AND hr-admin, but `ManageIngest` — which
   * `POST /api/agents/:id/invoke` requires for the scoring agent — is held by
   * hr-admin alone. So half this surface's audience was being handed a chore
   * it cannot do, with no hint of who can. `TrendLine.tsx` already names this
   * exact trap in its own props doc ("the scoring agent is ManageIngest-gated,
   * so for most readers it is a chore they cannot even do") and handles it;
   * this sibling never got the same treatment.
   */
  const staleHint = !ready
    ? undefined
    : can('ManageIngest')
      ? 'run the scoring agent'
      : 'no scoring run yet — an HR admin can start one';
  return (
    <StatStrip
      aria-label="Scoring summary"
      variant="line"
      items={[
        // The value already names the noun ("59 people", "Showing the first 14
        // of 56 people"), so the label is the verb: "59 people scored", not
        // "59 people people scored" (walk, 9 November).
        { label: 'scored', value: peopleScoredLabel },
        { label: 'avg composite', value: String(avgComposite) },
        { label: 'top score', value: String(topScore) },
        { label: 'departments', value: String(departmentCount) },
        {
          label: 'updated',
          // relativeTime(null) is '' — an empty value after "updated". No
          // scoring run yet is a fact to state, not a blank.
          // W-13 (WB-24): people with scores were scored; "never" beside "59 people scored" contradicted itself.
          // Scores without a recorded time (the offline seed carries none) say so, and only no scores at all is "never".
          value: mostRecentScoredAt ? relativeTime(mostRecentScoredAt) : topScore > 0 ? 'time not recorded' : 'never',
          ...(mostRecentScoredAt === null && topScore <= 0 && staleHint ? { title: staleHint } : {}),
        },
      ]}
    />
  );
}

// The N/A exceptions dialog's layout and decision, apart from React so
// node:test can hold them (portal/src/pages/assessment/__tests__/exceptionsModel.test.ts).

/**
 * The Reason column's layout. A run-opened reason runs to about 250
 * characters; drawn on one unwrapped line it pushed Status, Decided and the
 * Approve/Deny actions past the dialog's edge (AS-24). The table's rows grow
 * to their content (a fixed-height row keeps every cell on one line), the
 * reason wraps to at most this many lines and is cut (the Text `clamp`, whose
 * full text is its tooltip), and the column keeps a readable width rather than
 * being squeezed to a word per line.
 */
export const EXCEPTION_ROW_HEIGHT = 'content' as const;
export const EXCEPTION_REASON_CLAMP = 2;
export const EXCEPTION_REASON_MIN_WIDTH = '16rem';

export type ExceptionDecision = 'approved' | 'denied';

export type SendJson = (url: string, method: 'PATCH', body: { status: ExceptionDecision }) => Promise<unknown>;

/**
 * Records a lead's decision, then refreshes the dialog's list AND whatever
 * shows the team behind it. Refreshing only the list left the scorecard
 * without its "Not applicable" group until a reload (AS-34).
 */
export async function decideException(
  send: SendJson,
  teamId: string,
  dimensionId: string,
  status: ExceptionDecision,
  refreshes: ReadonlyArray<(() => void) | undefined>,
): Promise<void> {
  await send(
    `/api/assessment/teams/${encodeURIComponent(teamId)}/exceptions/${encodeURIComponent(dimensionId)}`,
    'PATCH',
    { status },
  );
  for (const refresh of refreshes) refresh?.();
}

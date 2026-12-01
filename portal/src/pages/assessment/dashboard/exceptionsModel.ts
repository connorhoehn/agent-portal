// The N/A exceptions dialog's layout and decision, apart from React so
// node:test can hold them (portal/src/pages/assessment/__tests__/exceptionsModel.test.ts).

/**
 * The Reason column's layout. A run-opened reason runs to about 250
 * characters; drawn on one unwrapped line it pushed Status, Decided and the
 * Approve/Deny actions past the dialog's edge (AS-24). The column takes its
 * share of the width and wraps to two lines before it is cut; the full text
 * is the cell's tooltip.
 */
export const EXCEPTION_REASON_LAYOUT = { truncate: true, wrap: 'two-lines' } as const;

// The Work roles that open every run: the Runs list's gate, the façade's read gate, and where a run's
// trail starts (ledger S-13). Anyone else on Work opens only a queue job they read, so their run trail
// starts at My work, a page they may open, not at the Runs list they would be refused.
export const RUN_ROLES = ['hr-admin', 'sme', 'program-owner', 'org-leader'] as const;

/** Whether this role opens every run (admin included). */
export function opensEveryRun(role: string | null | undefined): boolean {
  return role === 'admin' || (RUN_ROLES as readonly string[]).includes(role ?? '');
}

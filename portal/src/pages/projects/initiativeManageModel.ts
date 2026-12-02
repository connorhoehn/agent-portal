// Ledger W-4 (audit WP-6): what the initiative page offers for managing the
// initiative itself. The server decides (middleware lib/initiative-manage.ts);
// the read's `manage` says what this person may do; the page shows exactly that.

export interface InitiativeClosure { at: string; byName: string; reason: string }
export interface InitiativeManageGrant { edit: boolean; close: boolean }

export interface ManageInput {
  status: string | null;
  manage?: InitiativeManageGrant;
  closure?: InitiativeClosure | null;
}

export interface InitiativeManageView {
  /** Rename and rewrite the summary in place. */
  rename: boolean;
  close: boolean;
  reopen: boolean;
  closed: boolean;
}

export function initiativeManageView(p: ManageInput): InitiativeManageView {
  const closed = p.status === 'closed';
  const grant = p.manage ?? { edit: false, close: false };
  return {
    rename: grant.edit && !closed,
    close: grant.close && !closed,
    reopen: grant.close && closed,
    closed,
  };
}

/** "Closed by Vera Green on Dec 1, 2026: Folded into Platform". */
export function closedLine(c: InitiativeClosure | null | undefined): string {
  if (!c) return 'Closed';
  const when = Number.isNaN(Date.parse(c.at)) ? '' : ` on ${new Date(c.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  return `Closed${c.byName ? ` by ${c.byName}` : ''}${when}${c.reason ? `: ${c.reason}` : ''}`;
}

// Which of a work item's fields this viewer may change (ledger W-5), the same
// rule the server applies (middleware lib/work-item-edit.ts): someone who can
// edit the initiative's work changes every field; the item's own assignee, in
// any role, changes the fields of their own work the initiative read lists
// (`workEdit.assigneeFields`); anyone else reads.

export interface WorkEditGrant {
  /** The viewer's own person, or null when the session has none. */
  personId: string | null;
  /** The fields an item's assignee may change whatever their role. */
  assigneeFields: string[];
}

export const ROLE_READ_ONLY_REASON = 'Your role cannot edit work items';
export const ASSIGNEE_ONLY_REASON = 'As the assignee you change this item\'s status, priority and text; its points, sprint and owner are set by the initiative\'s people who dispatch work';

/**
 * The read-only reason for `field`, or undefined when the viewer may change it.
 * `canEdit` is the board's write gate (DispatchAgentRun on this initiative).
 */
export function itemFieldReadOnly(o: {
  canEdit: boolean;
  readOnlyReason?: string | undefined;
  assigneeId: string | null | undefined;
  workEdit?: WorkEditGrant | null | undefined;
}): (field: string) => string | undefined {
  const mine = !!o.workEdit?.personId && o.assigneeId === o.workEdit.personId;
  return (field) => {
    if (o.canEdit) return undefined;
    if (mine) return o.workEdit!.assigneeFields.includes(field) ? undefined : ASSIGNEE_ONLY_REASON;
    return o.readOnlyReason ?? ROLE_READ_ONLY_REASON;
  };
}

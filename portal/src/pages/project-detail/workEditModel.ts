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

/**
 * W-13 (WP-14): the statuses an item's status menu offers — its own and the moves the server allows from
 * it (`ALLOWED_TRANSITIONS` in middleware/src/providers/work-items.ts). A done item is not offered
 * Cancelled, which the server always refuses; it reopens to In progress.
 */
const NEXT_STATUSES: Readonly<Record<string, readonly string[]>> = {
  open: ['in_progress', 'cancelled'],
  in_progress: ['in_review', 'done', 'open', 'cancelled'],
  in_review: ['in_progress', 'done', 'cancelled'],
  done: ['in_progress'],
  cancelled: ['open'],
};
export function statusChoices<T extends { value: string }>(current: string, options: readonly T[]): T[] {
  const next = NEXT_STATUSES[current];
  if (!next) return [...options];
  return options.filter((o) => o.value === current || next.includes(o.value));
}

// Ledger W-4 (audit WP-7): what the sprint header offers for managing a
// sprint. The server decides (PATCH /api/sprints/:id: ManageSprints and the
// initiative's own people); the list read's `manage` says what this person
// may do; the page shows exactly that. A completed sprint is a record.

export interface SprintManageInput { status: string; manage?: { edit: boolean } }
export interface SprintManageView { edit: boolean; start: boolean; complete: boolean }

export function sprintManageView(s: SprintManageInput): SprintManageView {
  const edit = (s.manage?.edit ?? false) && s.status !== 'done';
  return { edit, start: edit && s.status === 'planned', complete: edit && s.status === 'active' };
}

/** The server's date rule, said before the request goes out. */
export function datesError(startsOn: string, endsOn: string): string | null {
  if (!startsOn || !endsOn) return 'Choose both dates.';
  if (Date.parse(endsOn) <= Date.parse(startsOn)) return 'The end date must be after the start date.';
  return null;
}

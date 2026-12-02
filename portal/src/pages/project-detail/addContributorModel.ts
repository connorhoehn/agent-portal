// Ledger W-4 (audit WP-10): the Contributors tab's "Add contributor", drawn
// from GET /api/graph/projects/:id/add-contributor. Membership is an Access
// request; the server lists whom this person may file for (each with the
// request form prefilled) and says who can when that is not everyone.

export interface AddContributorAnswer {
  scope: 'none' | 'self' | 'reports' | 'anyone';
  accessRole: string | null;
  href: string | null;
  people: Array<{ userId: string; personId: string | null; name: string; href: string }>;
  role: string;
  note: string | null;
}

export interface AddContributorView {
  /** Whether the person can open a request at all. */
  canOpen: boolean;
  options: Array<{ value: string; label: string }>;
  /** The prefilled form for the chosen person, or null. */
  target: string | null;
  note: string | null;
}

export function addContributorView(answer: AddContributorAnswer, chosen: string): AddContributorView {
  const options = answer.people.map((p) => ({ value: p.userId, label: p.name }));
  const person = answer.people.find((p) => p.userId === chosen) ?? null;
  // Everyone this person may file for is already on it: say so before who else can.
  const full = answer.scope !== 'none' && options.length === 0;
  const note = full ? ['Everyone you can request it for is already on this initiative.', answer.note].filter(Boolean).join(' ') : answer.note;
  return { canOpen: answer.scope !== 'none' && options.length > 0, options, target: person?.href ?? null, note };
}

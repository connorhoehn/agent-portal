// Ledger W-4 (audit WP-8): raising a decision from the page. The form's
// fields become the body POST /api/graph/decisions takes; the route checks
// the decider is on the initiative and the work item is on it too.

export interface RaiseForm { title: string; context: string; options: string[]; deciderId: string }

export const EMPTY_RAISE: RaiseForm = { title: '', context: '', options: [], deciderId: '' };

/** What stops the form being sent, said plainly; null when it can go. */
export function raiseProblem(f: RaiseForm): string | null {
  if (!f.title.trim()) return 'Say what needs deciding.';
  if (f.options.filter((o) => o.trim()).length === 1) return 'Give at least two options, or none.';
  return null;
}

export function raiseBody(initiativeId: string, f: RaiseForm, workItemId: string | null): Record<string, unknown> {
  const options = f.options.map((o) => o.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return {
    initiativeId, statement: f.title.replace(/\s+/g, ' ').trim(), state: 'waiting', source: 'manual',
    ...(f.context.trim() ? { context: f.context.trim() } : {}),
    ...(options.length > 1 ? { options } : {}),
    ...(f.deciderId ? { deciderId: f.deciderId } : {}),
    ...(workItemId ? { workItemId } : {}),
  };
}

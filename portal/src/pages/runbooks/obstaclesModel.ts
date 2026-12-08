// Runbooks → Recurring obstacles: the walls different runs keep hitting (GET /api/run-reports/recurring-obstacles),
// and the way from one to "write a runbook for this" (the Library's New runbook form, opened with its fields filled).
import { RUNBOOKS, type NewRunbookDraft } from './runbooksModel.ts';

export const obstaclesHref = () => `${RUNBOOKS}/obstacles`;

export interface RecurringObstacle {
  key: string;
  text: string;
  scope: { kind: 'repo' | 'initiative'; ref: string };
  runs: number;
  workItems: number;
  failedRuns: number;
  firstSeen: string;
  lastSeen: string;
  runRefs: string[];
  initiativeIds: string[];
  /** W-13 (WB-39): the newest run's work item, carried into the proposal so it has an area. */
  workItemId?: string | null;
}
export interface RecurringObstaclesResponse { obstacles: RecurringObstacle[]; windowDays: number; since: string; runsRead: number }

export const WINDOW_OPTIONS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
] as const;

export function obstaclesQuery(f: { initiative: string; repo: string; days: string }): string {
  const p = new URLSearchParams();
  if (f.initiative) p.set('initiative', f.initiative);
  if (f.repo) p.set('repo', f.repo);
  if (f.days) p.set('days', f.days);
  const q = p.toString();
  return q ? `?${q}` : '';
}

/** "orgiq-auth-service" from "org/orgiq-auth-service". */
export const repoName = (repo: string): string => repo.replace(/\.git$/, '').split('/').pop() ?? repo;

/** The Library URL that opens the New runbook form for this obstacle: description and scope filled in. */
export function writeRunbookHref(o: Pick<RecurringObstacle, 'text' | 'scope' | 'workItemId'>): string {
  const p = new URLSearchParams({ new: '1', description: o.text, scopeKind: o.scope.kind, scopeRef: o.scope.ref });
  if (o.workItemId) p.set('workItem', o.workItemId);
  return `${RUNBOOKS}?${p.toString()}`;
}

/**
 * W-13 (WB-39): the same form from one failed run's Report tab, so a wall hit once can become a
 * runbook without waiting for a second run to hit it. Null when the run did not fail or belongs to
 * no initiative (a runbook needs somewhere to apply).
 */
export function runWriteRunbookHref(r: { outcome: string; initiativeId: string | null; workItemId: string | null; obstacles: string[]; summary?: string | null }): string | null {
  if (r.outcome !== 'failed' || !r.initiativeId) return null;
  const text = r.obstacles[0] ?? r.summary ?? '';
  return writeRunbookHref({ text, scope: { kind: 'initiative', ref: r.initiativeId }, workItemId: r.workItemId });
}

/** The form's starting values from the Library URL's query; null when the URL does not ask for the form. */
export function draftFromParams(p: URLSearchParams): Partial<NewRunbookDraft> | null {
  if (p.get('new') !== '1') return null;
  const out: Partial<NewRunbookDraft> = {};
  const description = p.get('description');
  if (description) out.description = description.replace(/\s+/g, ' ').trim().slice(0, 300);
  const kind = p.get('scopeKind');
  if (kind === 'repo' || kind === 'initiative') out.scopeKind = kind;
  const ref = p.get('scopeRef');
  if (ref) out.scopeRef = ref.slice(0, 200);
  const workItem = p.get('workItem');
  if (workItem) out.workItemId = workItem.slice(0, 200);
  return out;
}

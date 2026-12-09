// /api/run-reports — one page of run reports across every executor, newest first
// (docs/learning-loop-design.md "Pages", Runs; docs/learning-loop-handoff.md E2).
//
//   GET /api/run-reports?executor=&initiative=&outcome=&debrief=&cursor=&limit=
//
//   executor    one or more of fleet, governed, microvm, local, mock, comma separated
//   initiative  an initiative id
//   outcome     done, failed, cancelled or needs-review
//   debrief     a debrief state (skipped, requested, filed, nothing-to-keep, lint-failed, refused,
//               expired) or `none` for a run with no debrief record
//   GET /api/run-reports/recurring-obstacles?initiative=&repo=&days=
//               obstacles two or more different runs hit, grouped by plain normalised text within a
//               repository or initiative (lib/run-reports/recurring-obstacles.ts); `days` defaults to 30.
//
//   q           text: every term appears in the summary, obstacles, learned text, failure code or run ref
//               (case-insensitive substrings, at most 200 characters)
//
//   cursor/limit  the store's page (limit capped at 200)
//
// Answers `{ reports: RunReport[], next: string | null }`: the stored rows as they are, filtered and
// paged, each with `booked` (lib/run-reports/booked.ts) when the ledger holds a row for it. A bad filter value is a 400, never an empty list. The Runs page joins the
// names (work item, bot, initiative) from the reads it already has.
//
// Same door as /api/runs (routes/runs.ts): mounted under requireTenant('orgiq') with the bots read
// gate (org-leader, hr-admin, program-owner, and anyone holding ManageBots). One report is read by
// ref at GET /api/runs/:ref/report (routes/session-briefs.ts).

import { Router, type Request, type Response } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { readForRolesElseAction, resolveSession } from '../lib/authz.js';
import { withBooked } from '../lib/run-reports/booked.js';
import { RUN_EXECUTORS, RUN_OUTCOMES, RUN_REPORT_READ_ACTION, RUN_REPORT_READ_ROLES, type DebriefState, type RunExecutor, type RunOutcome } from '../lib/run-reports/types.js';
import { MAX_REPORT_SEARCH_CHARS, type ListRunReportsQuery, RunReportStore } from '../lib/run-reports/store.js';
import { groupRecurringObstacles } from '../lib/run-reports/recurring-obstacles.js';
import type { RunReport } from '../lib/run-reports/types.js';
import { clock } from '../mock/core/clock.js';
import {
  answerRunTextUnavailable, readableReports, runTextForRequest, RunTextUnavailableError, type RunTextReader,
} from '../lib/run-text.js';
import { readablePage } from '../lib/run-reports/readable-page.js';

const DEBRIEF_STATES: readonly string[] = ['none', 'skipped', 'requested', 'filed', 'nothing-to-keep', 'lint-failed', 'refused', 'expired'];

export interface RunReportsDeps {
  /** The run report store (lib/run-reports/store-select.ts); injected by suites. */
  reports?: () => RunReportStore | Promise<RunReportStore>;
  /** The repository an initiative works in (providers/projects.ts by default); injected by suites. */
  repoOf?: (initiativeId: string) => Promise<string | null>;
  /**
   * S-13: the rule for this request's signed-in person (lib/run-text.ts). A machine job's report is
   * left out of the list before any filter, search or page is computed, and its obstacles out of the
   * grouping, for anyone else; a rule that cannot be asked answers 503. Required: suites pass their own.
   */
  runTextFor: (req: Request) => Promise<RunTextReader>;
}

const DEFAULT_WINDOW_DAYS = 30;
const MAX_WINDOW_DAYS = 365;
/** Most reports read for one grouping: 200 a page, so ten pages. */
const MAX_REPORTS_GROUPED = 2000;

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** The query a request asks for, or a ValidationError naming the value that is not one. */
export function parseRunReportsQuery(q: Record<string, unknown>): ListRunReportsQuery {
  const out: ListRunReportsQuery = {};
  const executor = text(q['executor']);
  if (executor) {
    const list = executor.split(',').map((x) => x.trim()).filter(Boolean);
    const bad = list.find((x) => !(RUN_EXECUTORS as readonly string[]).includes(x));
    if (bad) throw new ValidationError(`executor "${bad}" is not one of ${RUN_EXECUTORS.join(', ')}`);
    out.executors = list as RunExecutor[];
  }
  const initiative = text(q['initiative']);
  if (initiative) out.initiativeId = initiative;
  const workItem = text(q['workItem']);
  if (workItem) out.workItemId = workItem;
  const runbook = text(q['runbook']);
  if (runbook) out.runbookId = runbook;
  const outcome = text(q['outcome']);
  if (outcome) {
    if (!(RUN_OUTCOMES as readonly string[]).includes(outcome)) throw new ValidationError(`outcome "${outcome}" is not one of ${RUN_OUTCOMES.join(', ')}`);
    out.outcome = outcome as RunOutcome;
  }
  const debrief = text(q['debrief']);
  if (debrief) {
    if (!DEBRIEF_STATES.includes(debrief)) throw new ValidationError(`debrief "${debrief}" is not one of ${DEBRIEF_STATES.join(', ')}`);
    out.debrief = debrief as DebriefState | 'none';
  }
  // A bot page asks for the reports of its own firings: a comma list of run refs (a bot run's job id).
  const runRefs = text(q['runRefs']);
  if (runRefs) out.runRefs = runRefs.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 200);
  const search = text(q['q'])?.trim();
  if (search) {
    if (search.length > MAX_REPORT_SEARCH_CHARS) throw new ValidationError(`q is at most ${MAX_REPORT_SEARCH_CHARS} characters`);
    out.q = search;
  }
  const cursor = text(q['cursor']);
  if (cursor) out.cursor = cursor;
  const n = Number(q['limit']);
  if (Number.isInteger(n) && n > 0) out.limit = Math.min(n, 200);
  return out;
}

export function createRunReportsRouter(deps: RunReportsDeps): Router {
  const router = Router();
  const gate = readForRolesElseAction([...RUN_REPORT_READ_ROLES], RUN_REPORT_READ_ACTION);
  const store = async (): Promise<RunReportStore> =>
    deps.reports ? deps.reports() : (await import('../lib/run-reports/store-select.js')).runReportStore();

  // A rule that could not be asked is a 503 with a retry hint, never a short list that looks complete.
  const textRoute = (fn: (req: Request, res: Response) => Promise<void>) => asyncHandler(async (req, res) => {
    try { await fn(req, res); } catch (err) {
      if (err instanceof RunTextUnavailableError) { answerRunTextUnavailable(res); return; }
      throw err;
    }
  });

  router.get('/', gate, textRoute(async (req, res) => {
    const query = parseRunReportsQuery(req.query);
    // The reports this person may read, filtered, searched and paged over only those (S-13), with what the
    // ledger booked for each and whom it charged (P-15).
    const page = await readablePage(await store(), query, await deps.runTextFor(req));
    res.json({ reports: await withBooked(page.items, resolveSession(req)), next: page.next });
  }));

  router.get('/recurring-obstacles', gate, textRoute(async (req, res) => {
    const reads = await deps.runTextFor(req);
    const initiative = text(req.query['initiative']);
    const repo = text(req.query['repo']);
    const rawDays = req.query['days'];
    const days = rawDays === undefined || rawDays === '' ? DEFAULT_WINDOW_DAYS : Number(rawDays);
    if (!Number.isInteger(days) || days < 1 || days > MAX_WINDOW_DAYS) throw new ValidationError(`days must be a whole number from 1 to ${MAX_WINDOW_DAYS}`);
    const since = new Date(clock.now().getTime() - days * 86_400_000).toISOString();
    const s = await store();
    const reports: RunReport[] = [];
    let cursor: string | undefined;
    do {
      const page = await s.listReports({ ...(initiative ? { initiativeId: initiative } : {}), limit: 200, ...(cursor ? { cursor } : {}) });
      let older = false;
      for (const r of await readableReports(page.items, reads)) { if (r.endedAt >= since) reports.push(r); }
      older = page.items.some((r) => r.endedAt < since);
      cursor = older ? undefined : (page.next ?? undefined);   // newest first: past the window, stop reading
    } while (cursor && reports.length < MAX_REPORTS_GROUPED);
    const repoOf = deps.repoOf ?? (async (id: string) => (await (await import('../providers/projects.js')).getProject(id))?.repoFullName ?? null);
    const repos = new Map<string, string | null>();
    for (const id of new Set(reports.map((r) => r.initiativeId).filter((x): x is string => !!x))) repos.set(id, await repoOf(id));
    const obstacles = groupRecurringObstacles(reports, {
      repoOf: (id) => repos.get(id) ?? null,
      ...(initiative ? { initiativeId: initiative } : {}), ...(repo ? { repo } : {}),
    });
    res.json({ obstacles, windowDays: days, since, runsRead: reports.length });
  }));
  return router;
}

export const runReportsRouter: Router = createRunReportsRouter({
  // S-13 in production (lib/run-text.ts): fails closed; a store that errors answers 503.
  runTextFor: runTextForRequest,
});

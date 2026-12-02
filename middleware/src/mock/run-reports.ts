// The run report mock floor (docs/learning-loop-design.md §1): a registered
// fixture RowsRunReportStore (lib/run-reports/store-rows.ts) reads and writes,
// so `POST /api/__mock/reset` takes back every report a simulated run stored.
// The default world holds the seeded scheduled run's report and a few demo reports of earlier
// auth-service runs, so the Runs list, the initiative's Learning tab and the Recurring obstacles
// view have something to show; the other scenarios start empty: a report exists only because a run ended.
import type { RunReport } from '../lib/run-reports/types.js';
import type { RunReportRowSources } from '../lib/run-reports/store-rows.js';
import { clock, defineFixture } from './core/index.js';
import { FROZEN_RUN, seedBriefs } from './runbooks.seed.js';
import { seededWorkItems } from './work-items.js';

/**
 * auth-dep-watch's firing of today (mock/bots.ts job-auth-maint-1, Auth Migration): done, 238 s. Its
 * frozen brief offered two runbooks (runbooks.seed.ts seedBriefs); it followed the CSRF-gate one and
 * did not use the tenant cutover one, as their application rows say. Hand-written, so marked simulated.
 */
export function seededReports(): RunReport[] {
  const brief = seedBriefs()[0]!;
  const offered = brief.sections.filter((x) => x.kind === 'runbook' && x.ref).map((x) => ({ id: x.ref!, version: x.version ?? null }));
  const ended = clock.hoursAgo(3 - FROZEN_RUN.seconds / 3600, { keepWithinToday: true });
  return [{
    runRef: FROZEN_RUN.runRef, workItemId: null, initiativeId: 'p-auth-migration', executor: 'fleet', model: null,
    startedAt: clock.hoursAgo(3, { keepWithinToday: true }), endedAt: ended, outcome: 'done', failureCode: null,
    summary: 'Bumped the JWT library in the token verifier; the OIDC conformance suite is green.',
    changes: { files: [], changeRequestId: null },
    verification: [{ command: 'npm test', passed: true }], obstacles: [],
    runbooksOffered: offered, runbooksUsed: offered.slice(0, 1).map((r) => ({ ...r, source: 'observed' as const })),
    cost: { billedUsd: null, reportedUsd: null, basis: 'simulated' }, kept: [],
    selfReport: 'ok', learned: '', briefId: brief.id, createdAt: ended,
  }];
}

const CSRF_WALL = 'The required CSRF check failed on the pull request, and the evaluator named the lines it judged as weakening the check.';
const CALLBACK_WALL = 'The tenant\'s origin was missing from its Cognito app client\'s callback list, so the hosted-UI redirect still resolved to the old domain.';

/**
 * Demo reports of auth-service runs that hit the same two walls (the CSRF check, the callback list),
 * worded a little differently each time, across different work items. Their cost basis is
 * `simulated`, so the Runs list marks them "Demo data". The run refs are the sessions the seeded
 * runbooks already name (mock/runbooks.seed.ts), so the runbook pages and these reports agree.
 */
export function demoAuthReports(): RunReport[] {
  const make = (runRef: string, workItemId: string, hoursAgo: number, outcome: 'done' | 'failed', summary: string, obstacles: string[]): RunReport => {
    const endedAt = clock.hoursAgo(hoursAgo);
    return {
      runRef, workItemId, initiativeId: 'p-auth-migration', executor: 'fleet', model: null,
      startedAt: new Date(Date.parse(endedAt) - 20 * 60_000).toISOString(), endedAt, outcome,
      failureCode: outcome === 'failed' ? 'exit_1' : null, summary,
      changes: { files: [], changeRequestId: null }, verification: [], obstacles,
      runbooksOffered: [], runbooksUsed: [], cost: { billedUsd: 0, reportedUsd: null, basis: 'simulated' }, kept: [],
      selfReport: 'ok', briefId: null, createdAt: endedAt,
    };
  };
  return [
    make('sess-auth-03', 'wi-auth-e1-b4', 30, 'failed', 'Stopped at the pull request: the required check stayed red.', [CSRF_WALL]),
    make('sess-auth-04', 'wi-auth-e2-s1', 20, 'done', 'Added the new tenant origin and its single-logout route.', [CSRF_WALL.replace(/\.$/, ''), 'The staging login page was slow to warm up.']),
    make('sess-auth-05', 'wi-auth-e1-s3', 14, 'done', 'Re-minted the session cookie on tenant and role switch.', [CSRF_WALL.toLowerCase()]),
    make('sess-auth-06', 'wi-auth-e2-s2', 7, 'failed', 'The cutover rehearsal failed at the flip.', [CALLBACK_WALL, CSRF_WALL]),
    make('sess-auth-07', 'wi-auth-e2-s1', 5, 'failed', 'Rehearsed the second tenant; the flip failed the same way.', [CALLBACK_WALL.replace(/\.$/, '')]),
  ];
}

/** How many older queue runs the default world holds: more than the Runs page's first page (200) with the reports above. */
const OLDER_QUEUE_RUNS = 230;
/** The newest an older queue run may be: past the 30-day activity window and the Runs list's first page. */
const MIN_DAYS_BACK = 35;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * Older queue runs (ledger A-9): the work people queued on their own stories and tasks over the five months before
 * this one, so the Runs list has more than one page and "Load older runs" has something to load. Each names its work
 * item and the item's assignee from the seeded cast; none hit a wall (no obstacles), so the Recurring obstacles view
 * and the Auth Migration and Observability stories are untouched (neither initiative gets one). Only finished work
 * carries a failed or cancelled one, so no open item's brief opens with a months-old attempt. All are a month or
 * more old (35 days at least), so this month's and the last 30 days' spend and the Runs list's first page are
 * unchanged, and they are demo data (`simulated`). A run never predates its item: each falls between the item's
 * creation and 35 days back (and not after the item was finished), so an item created in the last five weeks or so has
 * none. Deterministic: the n-th run's item, day and outcome follow from n.
 */
export function olderQueueReports(): RunReport[] {
  const now = Date.parse(clock.nowIso());
  // The span of time a run on each item may end in: after the item was created (with room for the run itself) and
  // at least 35 days back, and no later than the item was finished. An item whose span is under a day hosts none.
  const items = seededWorkItems()
    .filter((w) => w.type !== 'epic' && w.assigneeName && !['p-auth-migration', 'p-observability'].includes(w.projectId))
    .map((w) => {
      const newest = Math.min(now - MIN_DAYS_BACK * DAY, w.completedAt ? Date.parse(w.completedAt) : Infinity) - 2 * HOUR;
      const oldest = Date.parse(w.createdAt) + 2 * HOUR;
      return { ...w, newest, oldest };
    })
    .filter((w) => w.newest - w.oldest >= DAY)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (items.length === 0) return [];
  const said: Array<(title: string, first: string) => { outcome: 'done' | 'failed' | 'cancelled'; summary: string }> = [
    (t, f) => ({ outcome: 'done', summary: `Drafted a first pass at "${t}" and left it for ${f} to review.` }),
    (t, f) => ({ outcome: 'done', summary: `Tightened the tests around "${t}"; the suite is green and ${f} merged the change.` }),
    (t, f) => ({ outcome: 'done', summary: `Wrote up the open questions on "${t}" as comments for ${f}.` }),
    (t, f) => ({ outcome: 'failed', summary: `Stopped partway through "${t}": the build failed on a flaky integration test, so ${f} re-queued it.` }),
    (t, f) => ({ outcome: 'done', summary: `Updated the docs for "${t}" after ${f}'s review notes.` }),
    (t, f) => ({ outcome: 'cancelled', summary: `${f} cancelled the run on "${t}" to change the brief before it finished.` }),
    (t, f) => ({ outcome: 'done', summary: `Refactored the module behind "${t}" with no change in behaviour; ${f} approved it.` }),
  ];
  return Array.from({ length: OLDER_QUEUE_RUNS }, (_, n) => {
    const item = items[n % items.length]!;
    const round = Math.floor(n / items.length);
    const first = item.assigneeName!.split(' ')[0]!;
    // A run that failed or was cancelled is an earlier attempt every later brief on that item shows
    // (lib/run-brief.ts previousAttempts), so those land only on work that has since been finished. On open work
    // the turn moves to the next phrasing that finished, which keeps a demo's "first attempt" (the cold-start bug,
    // the walks' dispatches) a first attempt.
    let pick = (n * 3 + round) % said.length;
    let said1 = said[pick]!(item.title, first);
    while (item.status !== 'done' && said1.outcome !== 'done') { pick = (pick + 1) % said.length; said1 = said[pick]!(item.title, first); }
    const { outcome, summary } = said1;
    // Somewhere in the item's span, spread by n; the span already keeps it 35 days back and after the item's creation.
    const endedAt = new Date(item.newest - ((n * 61) % 97) / 97 * (item.newest - item.oldest)).toISOString();
    return {
      runRef: `job-q-${item.id.replace(/^wi-/, '')}-${round + 1}`, workItemId: item.id, initiativeId: item.projectId,
      executor: 'fleet', model: null,
      startedAt: new Date(Date.parse(endedAt) - (12 + (n % 5) * 6) * 60_000).toISOString(), endedAt, outcome,
      failureCode: outcome === 'failed' ? 'exit_1' : null, summary,
      changes: { files: [], changeRequestId: null }, verification: [], obstacles: [],
      runbooksOffered: [], runbooksUsed: [], cost: { billedUsd: 0, reportedUsd: null, basis: 'simulated' }, kept: [],
      selfReport: 'ok', briefId: null, createdAt: endedAt,
    } satisfies RunReport;
  });
}

export const runReportsFixture = defineFixture<RunReport>({
  key: 'run-reports',
  scenarios: { default: () => [...seededReports(), ...demoAuthReports(), ...olderQueueReports()], empty: () => [] },
});

export const fixtureRunReportSources: RunReportRowSources = {
  reports: () => runReportsFixture.rows(),
};

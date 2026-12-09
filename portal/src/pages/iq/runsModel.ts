// The Runs list and the run page (docs/learning-loop-design.md "Pages"): the wire shape of a run
// report as the portal reads it (middleware lib/run-reports/types.ts) and the words every run
// surface shares. Pure: no React, so node:test loads it.

export type RunExecutor = 'fleet' | 'governed' | 'microvm' | 'local' | 'mock';
export type RunOutcome = 'done' | 'failed' | 'cancelled' | 'needs-review';
export type DebriefState = 'skipped' | 'requested' | 'filed' | 'nothing-to-keep' | 'lint-failed' | 'refused' | 'expired';

export interface RunReportDebrief {
  state: DebriefState;
  reasonText: string | null;
  answer: { kind: string; reason: string; runbookId: string | null } | null;
  proposalId: string | null;
  proposalKind: 'new' | 'edit' | null;
  convertedFrom: string | null;
  problems: string[];
  lint: Array<{ rule: string; severity: 'error' | 'warning'; path: string; message: string }>;
  simulated: boolean;
}

export interface RunReportRow {
  runRef: string;
  workItemId: string | null;
  initiativeId: string | null;
  executor: RunExecutor;
  startedAt: string | null;
  endedAt: string;
  outcome: RunOutcome;
  failureCode: string | null;
  summary: string;
  changes: { files: Array<{ path: string; added: number | null; removed: number | null }>; changeRequestId: string | null };
  verification: Array<{ command: string; passed: boolean }>;
  /** 'untrusted': the repository was not trusted on the machine that ran it, so nothing was tested. */
  testsNotRun?: 'untrusted' | null;
  obstacles: string[];
  runbooksOffered: Array<{ id: string; version: number | null }>;
  runbooksUsed: Array<{ id: string; version: number | null; source: 'observed' | 'lab-applied' }>;
  cost: { billedUsd: number | null; reportedUsd: number | null; basis: 'billed' | 'reported' | 'simulated' | 'unknown' };
  selfReport: 'ok' | 'missing' | 'malformed';
  learned?: string;
  runbookAccounts?: Array<{ id: string; followed: 'yes' | 'partly' | 'no'; wrongStep: number | null; note: string | null }>;
  debrief?: RunReportDebrief | null;
  /** What the ledger booked for the run and whom it charged (P-15); absent when the ledger has no row. */
  booked?: RunBooked;
  /** The bot that made the run (W-8), deleted ones included; absent for a run no bot made. */
  bot?: RunBot;
}

/** GET /api/run-reports' `bot` and GET /api/runs/:ref/booked's (middleware lib/run-reports/booked.ts runBots). */
export interface RunBot { id: string; name: string; deleted: boolean }

/** A run's bot as Runs prints it: its name, marked when the bot has since been deleted. */
export function runBotLabel(bot: RunBot | null | undefined): string | null {
  if (!bot) return null;
  return bot.deleted ? `${bot.name} (deleted)` : bot.name;
}

/** GET /api/run-reports' `booked` (middleware lib/run-reports/booked.ts). `usd` is null when unknown or withheld. */
export interface RunBooked {
  usd: number | null;
  withheld: boolean;
  dispatchedBy: { id: string; name: string | null } | null;
  botId: string | null;
  trigger: string | null;
}

/** The run ref a /iq/runs/:id id names (`job:abc` and `abc` are the same run), or null for a run no report can exist for. */
export function runRefOf(id: string | undefined): string | null {
  if (!id) return null;
  if (id.startsWith('job:')) return id.slice(4) || null;
  return id.includes(':') ? null : id;
}

/**
 * The façade's id for a run page's id. A bare ref goes as it is: the façade finds it whatever its source (a queue job
 * is `job:<ref>`, a governed run `project-run:<ref>`), which the portal cannot tell from the ref (ledger W-2: guessing
 * `job:` left every governed run's page reading 404). A prefixed id is the façade's own.
 */
export const facadeIdOf = (id: string): string => id;

/** Where a run's change review has got to, in the words the run's outcome chip uses. */
const CHANGE_OUTCOME: Record<string, { label: string; tone: 'success' | 'danger' | 'neutral' | 'warning' }> = {
  approved: { label: 'Approved', tone: 'success' },
  delivering: { label: 'Delivering', tone: 'neutral' },
  delivered: { label: 'Delivered', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'danger' },
  blocked: { label: 'Blocked', tone: 'danger' },
  failed: { label: 'Change failed', tone: 'danger' },
};

/**
 * The outcome a run shows. A run that ended "Needs review" was written once, when its change was captured; the
 * change's review goes on after (ledger W-2, audit WB-8), so its current state is what the run shows once a person
 * or the gates have decided it. Anything else, and a change still waiting, keeps the run's own outcome.
 */
export function shownOutcome(outcome: RunOutcome, changeStatus?: string | null): { label: string; tone: 'success' | 'danger' | 'neutral' | 'warning' } {
  const decided = outcome === 'needs-review' && changeStatus ? CHANGE_OUTCOME[changeStatus] : undefined;
  return decided ?? { label: OUTCOME_LABEL[outcome], tone: OUTCOME_TONE[outcome] };
}

/** A change's page: the review page every reader of the change opens (App.tsx `changes/:id`). */
export const changeHref = (changeId: string): string => `/admin/changes/${encodeURIComponent(changeId)}`;

export const EXECUTOR_FILTERS = [
  { value: '', label: 'All' },
  { value: 'fleet', label: 'Queue' },
  { value: 'local', label: 'Your machine' },
  { value: 'governed,mock', label: 'Bot' },
  { value: 'microvm', label: 'MicroVM' },
] as const;

export const OUTCOME_FILTERS = [
  { value: '', label: 'All' },
  { value: 'done', label: 'Done' },
  { value: 'needs-review', label: 'Needs review' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

export const DEBRIEF_FILTERS = [
  { value: '', label: 'All' },
  { value: 'filed', label: 'Filed a runbook' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'none', label: 'Not asked' },
] as const;

export const EXECUTOR_WORD: Record<RunExecutor, string> = {
  fleet: 'Queue', governed: 'Bot', mock: 'Bot', microvm: 'MicroVM', local: 'Your machine',
};

export const OUTCOME_LABEL: Record<RunOutcome, string> = {
  done: 'Done', failed: 'Failed', cancelled: 'Cancelled', 'needs-review': 'Needs review',
};
export const OUTCOME_TONE: Record<RunOutcome, 'success' | 'danger' | 'neutral' | 'warning'> = {
  done: 'success', failed: 'danger', cancelled: 'neutral', 'needs-review': 'warning',
};

/** Where a run's debrief stands, in a few words for a table cell; '' when none was decided. */
export const DEBRIEF_WORD: Record<DebriefState, string> = {
  skipped: 'Skipped', requested: 'Asked', filed: 'Filed a runbook', 'nothing-to-keep': 'Nothing to keep',
  'lint-failed': 'Failed lint', refused: 'Refused', expired: 'Expired',
};
export const debriefWords = (r: Pick<RunReportRow, 'debrief'>): string => (r.debrief ? DEBRIEF_WORD[r.debrief.state] : '');

/**
 * Who ran it: the person the ledger charged (the dispatcher) when it names one; else the bot's name when the
 * façade knows one (a bot that fired on a schedule); else "Your machine" or the executor's word.
 */
export function whoRan(executor: RunExecutor, botName: string | null | undefined, booked?: RunBooked | null): string {
  // A bot's run that a person started from the bot (W-8): both, the bot first, as the run is the bot's.
  if (botName && booked?.dispatchedBy?.name) return `${botName}, run by ${booked.dispatchedBy.name}`;
  if (booked?.dispatchedBy?.name) return booked.dispatchedBy.name;
  if (executor === 'local') return EXECUTOR_WORD.local;
  return botName ? botName : EXECUTOR_WORD[executor];
}

/**
 * The booked figure beside a simulated run's "Demo data" mark: the ledger did book it, but the run was a fixture,
 * so the words say it is an example. Null when nothing was booked or the figure is withheld.
 */
export function exampleFigure(booked: RunBooked | null | undefined, usd: (n: number) => string): string | null {
  return booked?.usd != null ? `${usd(booked.usd)} example` : null;
}
export const EXAMPLE_FIGURE_HINT = 'Booked to the ledger by a simulated run: an example figure, not a bill.';

/** A simulated run (the mock): its report and any runbook it filed are hand-written. */
export const isSimulated = (r: Pick<RunReportRow, 'cost' | 'debrief'>): boolean =>
  r.cost.basis === 'simulated' || r.debrief?.simulated === true;

/** The cost cell: money only when it was billed; a local run says it was reported, not billed. */
export function costWords(cost: RunReportRow['cost'], usd: (n: number) => string, booked?: RunBooked | null): string {
  if (cost.basis === 'simulated') return booked?.usd != null ? `${usd(booked.usd)} example (demo data)` : 'Demo data';
  // The ledger's figure wins over the report's: it is what budgets count.
  if (cost.basis === 'billed' && booked?.usd != null) return usd(booked.usd);
  if (cost.basis === 'reported') return cost.reportedUsd != null ? `${usd(cost.reportedUsd)} reported, not billed` : 'Reported, not billed';
  if (cost.basis === 'billed' && cost.billedUsd != null) return usd(cost.billedUsd);
  return '—';
}

/** A run that did not report: its summary block was missing or unreadable. */
export function didNotReport(r: Pick<RunReportRow, 'selfReport'>): string | null {
  if (r.selfReport === 'missing') return 'This run did not report. It ended without the summary it was asked for, so what is shown here is only what the platform recorded.';
  if (r.selfReport === 'malformed') return 'This run did not report. The summary it sent could not be read, so what is shown here is only what the platform recorded.';
  return null;
}

/** `needs_gpu_pool` → `needs gpu pool`. */
export const failureWords = (code: string | null): string | null => (code ? code.replace(/_/g, ' ') : null);

/** The façade names a step by its machinery; the page uses plain words. */
export function stepWords(label: string): string {
  return label.replace(/^Claimed by a box$/i, 'Picked up').replace(/\bbox\b/gi, 'computer');
}
/** A step's detail naming the machine by id is dropped. */
export const stepDetail = (detail: string | null | undefined): string | null => (!detail || /^box\s/i.test(detail) ? null : detail);

/** The learned dot: a proposal was filed. */
export const learnedDot = (r: Pick<RunReportRow, 'debrief'>): boolean => r.debrief?.state === 'filed';

/** The query string a Runs list filter state makes (`executor`, `initiative`, `outcome`, `debrief`, and the
 * work item and runbook a link can carry). */
export function reportsQuery(f: { executor: string; initiative: string; outcome: string; debrief: string; workItem?: string; runbook?: string; q?: string }, cursor?: string): string {
  const p = new URLSearchParams();
  if (f.q?.trim()) p.set('q', f.q.trim().slice(0, 200));
  if (f.workItem) p.set('workItem', f.workItem);
  if (f.runbook) p.set('runbook', f.runbook);
  if (f.executor) p.set('executor', f.executor);
  if (f.initiative) p.set('initiative', f.initiative);
  if (f.outcome) p.set('outcome', f.outcome);
  if (f.debrief) p.set('debrief', f.debrief);
  p.set('limit', '100');
  if (cursor) p.set('cursor', cursor);
  return `?${p.toString()}`;
}

/** The Runs list's URL for a filter (what the rails link to). */
export function runsListHref(f: Partial<{ executor: string; initiative: string; outcome: string; debrief: string; workItem: string; runbook: string }>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  const q = p.toString();
  return `/iq/runs${q ? `?${q}` : ''}`;
}

/**
 * Whether a run's page offers Retry: the run failed or was cancelled and the façade says it is a queue job, the one
 * kind `POST /api/work/jobs/:id/requeue` can clone. A job that died before it could report has no outcome, so the job's
 * own status counts too (the route keys off the job's status). Bot firings, project runs and assessment runs
 * show nothing rather than a button that would be refused.
 */
export const canRetryRun = (outcome: RunOutcome | undefined, sourceTable: string | undefined, jobStatus?: string): boolean =>
  (outcome === 'failed' || outcome === 'cancelled' || jobStatus === 'failed' || jobStatus === 'cancelled') && sourceTable === 'agent_jobs';

/**
 * Whether the run page offers Retry: a retryable queue job whose row says this viewer may requeue it. `mayRequeue` is
 * the requeue route's own rule (middleware lib/job-authority.ts, on GET /api/work/jobs/:id); a capability guess
 * offered Retry to a program owner the route refuses on a job with no initiative.
 */
export const retryOffered = (mayRequeue: boolean | undefined, outcome: RunOutcome | undefined, sourceTable: string | undefined, jobStatus?: string): boolean =>
  mayRequeue === true && canRetryRun(outcome, sourceTable, jobStatus);

/** A bot run's queue job id is its run report's run ref: the join the initiative Agents tab and the bot page share. */
export const reportsByRunRef = (reports: readonly RunReportRow[]): Map<string, RunReportRow> =>
  new Map(reports.map((r) => [r.runRef, r] as const));

export interface BotRunSummary {
  /** Firings started inside the window. */
  firings: number;
  /** Of those, the ones that have a run report. */
  reported: number;
  done: number;
  failed: number;
  /** Runbook proposals the reported runs filed. */
  proposals: number;
  /** Money billed across the reported runs, or null when no report carries a billed figure. */
  billedUsd: number | null;
}

/** The last-30-days line of a bot's page. Only reports whose cost was billed add to the money. */
export function botRunSummary(
  firings: ReadonlyArray<{ jobId: string | null; startedAt: string }>,
  reports: ReadonlyMap<string, RunReportRow>,
  sinceMs: number,
  parse: (ts: string) => number,
): BotRunSummary {
  const out: BotRunSummary = { firings: 0, reported: 0, done: 0, failed: 0, proposals: 0, billedUsd: null };
  for (const f of firings) {
    if (parse(f.startedAt) < sinceMs) continue;
    out.firings += 1;
    const r = f.jobId ? reports.get(f.jobId) : undefined;
    if (!r) continue;
    out.reported += 1;
    if (r.outcome === 'done') out.done += 1;
    if (r.outcome === 'failed') out.failed += 1;
    if (r.debrief?.state === 'filed' && r.debrief.proposalId) out.proposals += 1;
    if (r.cost.basis === 'billed' && r.cost.billedUsd != null) out.billedUsd = (out.billedUsd ?? 0) + r.cost.billedUsd;
  }
  return out;
}

/**
 * W-13 (WB-23): the Runs list narrowed to "Your machine" and nothing else, so an empty answer means no
 * machine has run anything here yet — the page then points at Computers instead of "no run matches".
 */
export function isMachineRunsOnly(filters: Readonly<Record<string, string>>, query: string): boolean {
  return filters['executor'] === 'local' && !query.trim()
    && Object.entries(filters).every(([k, v]) => k === 'executor' || !v);
}

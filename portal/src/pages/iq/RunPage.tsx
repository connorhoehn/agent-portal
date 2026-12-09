// /iq/runs/:id — one run, whichever executor ran it (docs/learning-loop-design.md "Pages"; lane E1).
// Four sections from the run's own records: Brief (the frozen text the run was given), Report (what it
// handed back), Runbooks (what it was given and what it said of each) and Learned (the proposal it
// produced, or why there was no debrief). A run the façade projects with steps adds a fifth, Steps.
// The id is a run ref (a local job's id, a bot run's job) or the façade's `job:<ref>`.
//
// A run that is a queue job is one page with its job (ledger S-13): the job's Summary, Activity, Outputs and Changes
// tabs, Cancel and review, and the Run assistant docked below; /iq/work/:jobId redirects here. Who may open it: the
// four automation roles open every run; anyone else on Work opens a queue job they read (GET /api/work/jobs/:id),
// the job's own readers and no one wider, and sees `refused` for any other run. Only the automation roles read the
// façade (its gate is the bots read gate).
//
// Reads: GET /api/runs/:ref/report, GET /api/runs/:ref/brief, and the façade's run and steps
// (GET /api/runs/:id, /steps). A run with no report yet says so; a run whose report block was missing
// or unreadable says it did not report. Mock runs carry `simulated` and show "Demo data".

import { useState, type ReactNode } from 'react';
import { writeJson } from '../../lib/writeJson';
import { toastError, toastPending, toastSuccess } from '../../lib/toastStore';
import { useLocation, useParams, useSearchParams } from 'react-router';
import {
  Banner, Button, Chip, DataTable, DemoDataMark, DetailPage, DetailSection, EmptyState, Inline, KeyValue, LoadingState, MetaLine, Stack, T,
  type DataTableColumn, type DetailPageTab,
} from '@connorhoehn/ui-components/shared';
import { ReadOnlyDocument } from '../../components/documents/ReadOnlyDocument';
import { PipelineRunEvents, PipelineRunSteps, usePipelineRun } from '../../components/runs/PipelineRunParts';
import { isNotFoundError } from '../../components/notFound';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { opensEveryRun } from '../../lib/runRoles';
import { usd } from '../../lib/format';
import { relativeTime } from '../../lib/relativeTime';
import { RecordLink } from '../decisions/RecordLink';
import { useSession } from '../../lib/auth';
import { callScopeKey } from '../../components/shell/callShellModel';
import { usePublishPageTabs } from '../../lib/voice/pageContext';
import { usePeopleNames } from '../../hooks/usePageCalls';
import { JobConversation } from '../work/JobConversation';
import { JobStatusPill } from '../work/workShared';
import { DEVBOX_ROLES } from '../work/automateNav';
import { QueueJobActions, queueJobLine, queueJobTabs, useQueueJob } from '../work/QueueJobRun';
import { workItemHref } from '../project-detail/overviewModel';
import { briefReadingMarkdown } from '../runbooks/runbookTitles';
import { runbookSaid } from '../runbooks/runbooksModel';
import { runWriteRunbookHref } from '../runbooks/obstaclesModel';
import type { Brief, BriefOffer } from '../runbooks/types';
import { useRunbookNames } from '../runbooks/useRunbookNames';
import type { Names } from '../runbooks/runbookNames';
import {
  EXECUTOR_WORD, retryOffered, changeHref, OUTCOME_LABEL, OUTCOME_TONE, costWords, didNotReport, facadeIdOf, failureWords, isSimulated, runRefOf, runsListHref, shownOutcome, stepDetail, stepWords, whoRan, runBotLabel, type RunBot,
  type RunReportRow, type RunBooked, EXAMPLE_FIGURE_HINT, exampleFigure,
} from './runsModel';

const DEMO_SENTENCE = 'This run was simulated. Its report, and any runbook it filed, are hand-written demo data.';

/** The roles that open every run (the Runs list's gate, the façade's read gate). */
export { RUN_ROLES } from '../../lib/runRoles';

export default function RunPage({ refused }: { refused: ReactNode }) {
  const { id } = useParams();
  const { session } = useSession();
  // useFetch retains data while a new URL loads. A new actor or route owns a fresh reader and job tail, so the
  // previous run cannot appear during that wait.
  return <RunContent key={JSON.stringify([callScopeKey(session), id])} refused={refused} />;
}

function RunContent({ refused }: { refused: ReactNode }) {
  const { id } = useParams();
  const { session } = useSession();
  const nameOf = usePeopleNames();
  const { pathname } = useLocation();
  const automation = opensEveryRun(session?.role);
  const [params, setParams] = useSearchParams();
  const ref = runRefOf(id);
  const facadeId = id ? facadeIdOf(id) : null;
  const names = useRunbookNames();
  // The work board names a work item; the bare id is only the fallback for one the board does not hold.
  const board = useFetch<Array<{ id: string; title: string }>>('/api/graph/work?limit=200', 0, { share: true });
  const workItemName = (itemId: string): string => (Array.isArray(board.data) ? board.data : []).find((w) => w.id === itemId)?.title ?? itemId;
  const reportFeed = useFetch<{ report: RunReportRow }>(ref ? `/api/runs/${encodeURIComponent(ref)}/report` : null, 0);
  const briefFeed = useFetch<{ brief: Brief }>(ref ? `/api/runs/${encodeURIComponent(ref)}/brief` : null, 0);
  // What the ledger booked for the run and whom it charged (P-15); the report itself is immutable, this is not.
  const bookedFeed = useFetch<{ booked: RunBooked | null; bot?: RunBot | null }>(ref ? `/api/runs/${encodeURIComponent(ref)}/booked` : null, 0);
  const booked = bookedFeed.data?.booked ?? null;
  const facade = usePipelineRun('/api/runs', automation ? facadeId : null);
  // The queue row of a queue job: its live parts, and what this viewer may do to it (mayRequeue, mayCancel) by the
  // routes' own rules. A ref that is not a queue job answers 404 here.
  const q = useQueueJob(ref);
  const job = q.job;
  const report = reportFeed.data?.report ?? null;
  // The change this run produced: its title names the link, and its current state the outcome (ledger W-2). A reader
  // who may not read it (not its dispatcher, not a review role) gets a 404 and the link keeps a plain label.
  const changeId = report?.changes.changeRequestId ?? null;
  const changeFeed = useFetch<{ change: { id: string; title: string; status: string } }>(changeId ? `/api/sdlc/changes/${encodeURIComponent(changeId)}` : null, 0);
  const change = changeFeed.data?.change ?? null;
  // A run with no queue record (a fleet or local run) is named for the work item it was about, as the Runs list names it.
  const itemTitle = report?.workItemId ? (Array.isArray(board.data) ? board.data : []).find((w) => w.id === report.workItemId)?.title : undefined;
  const heading = job?.title ?? facade.run?.context.title ?? itemTitle ?? runBotLabel(bookedFeed.data?.bot) ?? undefined;
  const title = heading ?? 'Run';
  useCrumbLabel(id, heading);
  const [retried, setRetried] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const defaultTab = report || !job ? 'report' : 'summary';
  const jobTabIds = job ? ['summary', 'activity', 'outputs', 'changes'] : [];
  const tab = params.get('tab') ?? defaultTab;
  // G49: the run's tabs for the voice ("open activity" is this page's tab).
  usePublishPageTabs({ path: pathname, tabs: [...jobTabIds, 'report', 'brief', 'runbooks', 'learned'], tab });

  if (!id) return <LoadingState label="Loading run…" />;
  const jobWaiting = ref !== null && q.isLoading && !job && !q.error;
  const waiting = (ref !== null && reportFeed.isLoading && !reportFeed.data && !reportFeed.error) || (facade.loading && !facade.run && !facade.error) || jobWaiting;
  if (waiting) return <LoadingState label="Loading run…" />;
  // Outside the automation roles the page is the queue job's, for the people who read the job.
  // F-4: a job read that failed (a 5xx, a dropped connection) is a failure with a retry, not a refusal;
  // only a read the server refused or could not find is the no-access page.
  if (!automation && !job && q.error && !isNotFoundError(q.error) && !/\b403\b|forbidden|not allowed|no access/i.test(q.error)) {
    return (
      <DetailPage title="Run" gutter="page" data-testid="run-page-unavailable">
        <UnavailableNotice error={q.error} what="this run" source="Runs are read from the job queue" onRetry={() => q.refresh()} />
      </DetailPage>
    );
  }
  if (!automation && !job) return <>{refused}</>;
  const nothing = !report && !facade.run && !job;
  if (nothing) {
    const missing = isNotFoundError(reportFeed.error) || isNotFoundError(facade.error) || reportFeed.error === null;
    return (
      <DetailPage title="Run" gutter="page" data-testid="run-page-missing">
        {missing
          ? <EmptyState align="start" title="Run not found" description="No run with this reference. It may have been pruned, or belong to another workspace." />
          : <UnavailableNotice error={reportFeed.error ?? facade.error ?? ''} what="this run" source="Runs are read from the run reports and the job queue" onRetry={() => { reportFeed.refresh(); facade.refresh(); }} />}
      </DetailPage>
    );
  }

  const hasSteps = facade.steps.length > 0;
  // Retry is the Findings failed view's requeue route. It is offered when the queue row says this viewer may requeue
  // (mayRequeue, from the route's own rule in lib/job-authority.ts); the server still decides the spend (routes/work.ts).
  const canRetry = ref !== null && retryOffered(job?.mayRequeue, report?.outcome, job ? 'agent_jobs' : facade.run?.context.table, facade.run?.status ?? job?.status);
  async function retry() {
    if (!ref) return;
    setRetrying(true);
    const tid = toastPending('Retrying run', title);
    const res = await writeJson<{ id: string }>(`/api/work/jobs/${encodeURIComponent(ref)}/requeue`, 'POST');
    setRetrying(false);
    if (!res.ok || !res.data) { toastError(tid, 'Retry failed', res.error ?? 'unknown error'); return; }
    toastSuccess(tid, 'Back on the queue', 'the next idle worker picks it up');
    setRetried(res.data.id);
  }
  // A queue job that died before it could report has no outcome of its own; the queue's status says how it ended.
  const jobStatus = facade.run?.status ?? job?.status;
  const endedWithoutReport: 'failed' | 'cancelled' | null = !report && (jobStatus === 'failed' || jobStatus === 'cancelled') ? jobStatus : null;
  const setTab = (next: string) => setParams((prev) => { const p = new URLSearchParams(prev); if (next === defaultTab) p.delete('tab'); else p.set('tab', next); return p; }, { replace: true });
  const simulated = report ? isSimulated(report) : false;
  // The bot that made the run by its own name (W-8), a deleted one marked; the façade's title when the route has none.
  const botName = runBotLabel(bookedFeed.data?.bot) ?? (facade.run?.context.kind === 'bot' ? facade.run.context.title : null);
  const jobTabs = queueJobTabs(q, DEVBOX_ROLES.includes(session?.role ?? ''));
  const tabs: DetailPageTab[] = [
    ...jobTabs.slice(0, 2),
    { id: 'report', label: 'Report', testId: 'run-tab-report', content: <ReportSection report={report} changeStatus={change?.status ?? null} endedWithoutReport={endedWithoutReport} missing={reportFeed.error} who={report ? whoRan(report.executor, botName) : null} booked={booked} onRetry={reportFeed.refresh} /> },
    ...jobTabs.slice(2),
    { id: 'brief', label: 'Brief', testId: 'run-tab-brief', content: <BriefSection feed={briefFeed} /> },
    { id: 'runbooks', label: 'Runbooks', testId: 'run-tab-runbooks', content: <RunbooksSection report={report} offer={briefFeed.data?.brief.offer ?? null} names={names} /> },
    { id: 'learned', label: 'Learned', testId: 'run-tab-learned', content: <LearnedSection report={report} names={names} simulated={simulated} /> },
    ...(hasSteps ? [{ id: 'steps', label: 'Steps', testId: 'run-tab-steps', content: <StepsSection steps={facade.steps} eventsUrl={facade.eventsUrl} /> }] : []),
  ];

  const page = (
    <DetailPage
      title={title}
      gutter="page"
      data-testid="run-page"
      badge={report ? (
        <Inline gap="xs" align="center" wrap>
          <Chip tone={shownOutcome(report.outcome, change?.status).tone} size="xs" data-testid="run-outcome">{shownOutcome(report.outcome, change?.status).label}</Chip>
          {simulated && exampleFigure(booked, (n) => usd(n)) && <T size="xs" tone="secondary" title={EXAMPLE_FIGURE_HINT} data-testid="run-example-figure">{exampleFigure(booked, (n) => usd(n))}</T>}
          <DemoDataMark show={simulated} sentence={DEMO_SENTENCE} data-testid="run-demo-data" />
        </Inline>
      ) : endedWithoutReport ? (
        <Chip tone={OUTCOME_TONE[endedWithoutReport]} size="xs" data-testid="run-outcome">{OUTCOME_LABEL[endedWithoutReport]}</Chip>
      ) : job ? <JobStatusPill status={job.status} /> : undefined}
      meta={report || retried || job ? (
        <Stack gap="xs">
          {job && <MetaLine size="xs" tone="tertiary" items={[queueJobLine(job, nameOf)]} data-testid="run-job-line" />}
          {retried && (
            <Banner variant="success" data-testid="run-retried">
              A new attempt is queued. It will appear as its own run, and its brief carries this attempt&apos;s outcome.{' '}
              <RecordLink to={`/iq/runs/${encodeURIComponent(retried)}`} data-testid="run-retried-link">Open the new attempt</RecordLink>
            </Banner>
          )}
          {report && <MetaLine size="xs" tone="tertiary" items={[whoRan(report.executor, botName, booked), `ended ${relativeTime(report.endedAt)}`]} />}
          {report && <Inline gap="md" align="center" wrap data-testid="run-links">
            {report.initiativeId && <RecordLink to={`/iq/projects/${encodeURIComponent(report.initiativeId)}`} data-testid="run-initiative-link"><T size="xs">{names.initiative(report.initiativeId)}</T></RecordLink>}
            {report.workItemId && report.initiativeId && <RecordLink to={workItemHref(report.initiativeId, report.workItemId)} data-testid="run-work-item-link"><T size="xs">{`Work item: ${workItemName(report.workItemId)}`}</T></RecordLink>}
            {report.workItemId && !report.initiativeId && <T size="xs" tone="tertiary">{`Work item: ${workItemName(report.workItemId)}`}</T>}
            {changeId && <RecordLink to={changeHref(changeId)} data-testid="run-change-link"><T size="xs">{change?.title ? `Change: ${change.title}` : 'The change this run produced'}</T></RecordLink>}
            {report.workItemId && <RecordLink to={runsListHref({ workItem: report.workItemId })} data-testid="run-item-runs-link"><T size="xs">Other runs of this work item</T></RecordLink>}
          </Inline>}
        </Stack>
      ) : undefined}
      actions={canRetry || job ? (
        <Inline gap="sm" wrap>
          {job && <QueueJobActions q={q} />}
          {canRetry && <Button size="sm" variant="secondary" disabled={retrying || retried !== null} onClick={() => { void retry(); }} data-testid="run-retry">Retry</Button>}
        </Inline>
      ) : undefined}
      tabs={tabs}
      tabsLabel="Run sections"
      tabsOverflow="menu"
      activeTab={tabs.some((t) => t.id === tab) ? tab : defaultTab}
      onTabChange={setTab}
    />
  );
  if (!job) return page;
  // A queue job docks its Run assistant across the content column, below the scrolling record.
  return (
    <Stack gap="none" className="h-full min-h-0" data-testid="run-detail">
      <Stack gap="none" className="min-h-0 flex-1 overflow-auto" data-testid="run-detail-scroll">{page}</Stack>
      <JobConversation key={`${callScopeKey(session)}:${job.id}`} job={job} />
    </Stack>
  );
}

// ── Brief ────────────────────────────────────────────────────────────────────

function BriefSection({ feed }: { feed: ReturnType<typeof useFetch<{ brief: Brief }>> }) {
  const [copied, setCopied] = useState(false);
  if (feed.error && /no brief|404|NO_BRIEF/i.test(feed.error)) {
    return <EmptyState align="start" title="No brief was frozen for this run" description="Runs that started before briefs existed were given none." data-testid="run-brief-none" />;
  }
  if (feed.error) return <UnavailableNotice error={feed.error} what="this run's brief" source="Briefs are read from the runbook store" onRetry={feed.refresh} />;
  if (!feed.data) return <LoadingState label="Loading brief…" />;
  const { brief } = feed.data;
  return (
    <Stack gap="sm" data-testid="run-brief">
      <Inline justify="between" align="center" gap="md" wrap>
        <T size="xs" tone="secondary">{`The text this run was given · ${brief.used_tokens.toLocaleString('en-US')} of ${brief.budget_tokens.toLocaleString('en-US')} tokens · saved ${relativeTime(brief.assembled_at)}`}</T>
        <Button size="sm" variant="secondary" data-testid="run-brief-copy"
          onClick={() => { void navigator.clipboard?.writeText(brief.markdown).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => undefined); }}>
          {copied ? 'Copied' : 'Copy markdown'}
        </Button>
      </Inline>
      <ReadOnlyDocument markdown={briefReadingMarkdown(brief.markdown)} testId="run-brief-document" />
    </Stack>
  );
}

// ── Report ───────────────────────────────────────────────────────────────────

const FILE_COLUMNS: DataTableColumn<RunReportRow['changes']['files'][number]>[] = [
  { key: 'path', header: 'File', render: (f) => <T size="sm" className="break-all">{f.path}</T> },
  { key: 'added', header: 'Added', numeric: true, render: (f) => (f.added == null ? '—' : `+${f.added}`) },
  { key: 'removed', header: 'Removed', numeric: true, render: (f) => (f.removed == null ? '—' : `−${f.removed}`) },
];
const CHECK_COLUMNS: DataTableColumn<RunReportRow['verification'][number]>[] = [
  { key: 'command', header: 'Check', render: (v) => <T size="sm" className="break-all">{v.command}</T> },
  { key: 'passed', header: 'Result', width: '96px', render: (v) => <Chip tone={v.passed ? 'success' : 'danger'} size="xs">{v.passed ? 'Passed' : 'Failed'}</Chip> },
];
const OBSTACLE_COLUMNS: DataTableColumn<{ text: string }>[] = [
  { key: 'text', header: 'What got in the way', render: (o) => <T size="sm" wrap>{o.text}</T> },
];

function ReportSection({ report, changeStatus, endedWithoutReport, missing, who, booked, onRetry }: { report: RunReportRow | null; changeStatus: string | null; endedWithoutReport: 'failed' | 'cancelled' | null; missing: string | null; who: string | null; booked: RunBooked | null; onRetry: () => void }) {
  if (!report) {
    if (endedWithoutReport && (isNotFoundError(missing) || !missing)) {
      return <EmptyState align="start" title={endedWithoutReport === 'failed' ? 'This run failed before it reported' : 'This run was cancelled before it reported'} description="The queue records how it ended; the Steps tab shows where it stopped." data-testid="run-report-none" />;
    }
    return isNotFoundError(missing) || !missing
      ? <EmptyState align="start" title="This run has not reported" description="It is still running, or it ended before reports existed." data-testid="run-report-none" />
      : <UnavailableNotice error={missing} what="this run's report" source="Reports are read from the run report store" onRetry={onRetry} />;
  }
  const noReport = didNotReport(report);
  const why = failureWords(report.failureCode);
  const writeHref = runWriteRunbookHref(report);
  return (
    <Stack gap="md" data-testid="run-report">
      {noReport && <Banner variant="warning" layout="callout" data-testid="run-did-not-report">{noReport}</Banner>}
      {report.summary && (
        <DetailSection as="h2" first title="Summary" data-testid="run-summary"><T size="sm" wrap>{report.summary}</T></DetailSection>
      )}
      <DetailSection as="h2" first={!report.summary} title="The run">
        <KeyValue layout="grid" aria-label="Run facts" items={[
          { label: 'Outcome', value: shownOutcome(report.outcome, changeStatus).label },
          ...(why ? [{ label: 'Why it stopped', value: why }] : []),
          { label: 'Ran on', value: who ?? EXECUTOR_WORD[report.executor] },
          { label: 'Ended', value: relativeTime(report.endedAt) },
          ...(booked?.dispatchedBy ? [{ label: 'Dispatched by', value: booked.dispatchedBy.name ?? 'A person' }] : []),
          { label: 'Cost', value: costWords(report.cost, (n) => usd(n, report.cost.basis === 'simulated' ? undefined : { precision: 4 }), booked), muted: report.cost.basis === 'unknown' },
        ]} />
      </DetailSection>
      {report.changes.files.length > 0 && (
        <DetailSection as="h2" title="Changed files" hint={`${report.changes.files.length}`} data-testid="run-changes">
          <DataTable narrow data={report.changes.files} columns={FILE_COLUMNS} keyField={(f) => f.path} staticRows="The files this run changed." />
        </DetailSection>
      )}
      {report.testsNotRun === 'untrusted' && (
        <DetailSection as="h2" title="Verification" hint="none" data-testid="run-verification-untrusted">
          <Banner variant="warning">Unverified: the repository is not trusted on the computer that ran this, so the run could not run commands. It edited files, the worker committed them, and the repository's tests were not run. Review the change, and run its tests yourself before accepting it.</Banner>
        </DetailSection>
      )}
      {report.verification.length > 0 && (
        <DetailSection as="h2" title="Verification" hint={`${report.verification.length}`} data-testid="run-verification">
          <DataTable narrow data={report.verification} columns={CHECK_COLUMNS} keyField={(v) => v.command} staticRows="The checks this run said it ran." />
        </DetailSection>
      )}
      {report.obstacles.length > 0 && (
        <DetailSection as="h2" title="Obstacles" hint={`${report.obstacles.length}`} data-testid="run-obstacles">
          <DataTable narrow data={report.obstacles.map((text) => ({ text }))} columns={OBSTACLE_COLUMNS} keyField={(o) => o.text} staticRows="What got in the way, as the run wrote it." />
        </DetailSection>
      )}
      {/* W-13 (WB-39): a single failed run can start a runbook, without waiting for a second run to hit the same wall. */}
      {writeHref && (
        <RecordLink to={writeHref} data-testid="run-write-runbook"><T size="sm">Write a runbook from this run</T></RecordLink>
      )}
    </Stack>
  );
}

// ── Runbooks ─────────────────────────────────────────────────────────────────

interface RunbookRow { id: string; title: string; reason: string | null; said: string; wrongStep: string; note: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }

export function runbookRows(report: RunReportRow, offer: BriefOffer | null, names: Pick<Names, 'runbook'>): RunbookRow[] {
  const accounts = new Map((report.runbookAccounts ?? []).map((a) => [a.id, a]));
  const loaded = new Set(report.runbooksUsed.map((u) => u.id));
  return report.runbooksOffered.map((o) => {
    const given = offer?.runbooks.find((r) => r.id === o.id);
    const acct = accounts.get(o.id);
    const { label: said, tone } = runbookSaid(acct?.followed ?? null, loaded.has(o.id));
    return {
      id: o.id, title: given?.title ?? names.runbook(o.id), reason: given?.reason ?? null,
      said, tone, wrongStep: acct?.wrongStep != null ? `Step ${acct.wrongStep}` : '—', note: acct?.note ?? '—',
    };
  });
}

function RunbooksSection({ report, offer, names }: { report: RunReportRow | null; offer: BriefOffer | null; names: Names }) {
  if (!report) return <EmptyState align="start" title="Nothing to show yet" description="This run has not reported." />;
  const rows = runbookRows(report, offer, names);
  if (rows.length === 0) {
    return (
      <EmptyState align="start" title="This run was given no runbook" data-testid="run-runbooks-none"
        description={offer?.none_reason ?? 'Nothing in the library matched this work.'} />
    );
  }
  const columns: DataTableColumn<RunbookRow>[] = [
    { key: 'title', header: 'Runbook', render: (r) => <RecordLink to={`/iq/runbooks/${encodeURIComponent(r.id)}`}><T size="sm">{r.title}</T></RecordLink> },
    { key: 'reason', header: 'Why it was given', wrap: 'prose', maxWidth: '26rem', render: (r) => <T size="sm" tone={r.reason ? 'primary' : 'tertiary'}>{r.reason ?? '—'}</T> },
    { key: 'said', header: 'What the run did with it', width: '176px', render: (r) => <Chip tone={r.tone} size="xs">{r.said}</Chip> },
    { key: 'note', header: 'Why, or where it departed', wrap: 'prose', maxWidth: '22rem', render: (r) => <T size="sm">{[r.wrongStep, r.note].filter((x) => x !== '—').join(' · ') || '—'}</T> },
  ];
  return (
    <Stack gap="sm" data-testid="run-runbooks">
      <DataTable narrow data={rows} columns={columns} keyField={(r) => r.id} staticRows="The runbooks this run was given, and what it said of each." />
    </Stack>
  );
}

// ── Learned ──────────────────────────────────────────────────────────────────

const LINT_COLUMNS: DataTableColumn<NonNullable<RunReportRow['debrief']>['lint'][number]>[] = [
  { key: 'rule', header: 'Rule', render: (l) => l.rule },
  { key: 'path', header: 'Where', render: (l) => <T size="sm" className="break-all">{l.path}</T> },
  { key: 'message', header: 'What is wrong', render: (l) => <T size="sm" wrap>{l.message}</T> },
];

function LearnedSection({ report, names, simulated }: { report: RunReportRow | null; names: Names; simulated: boolean }) {
  if (!report) return <EmptyState align="start" title="Nothing to show yet" description="This run has not reported." />;
  const d = report.debrief ?? null;
  const learned = report.learned?.trim() ?? '';
  return (
    <Stack gap="md" data-testid="run-learned">
      {simulated && <Banner variant="info" layout="callout" data-testid="run-learned-demo"><Inline gap="sm" align="center" wrap><DemoDataMark sentence={null} data-testid="run-learned-demo-mark" /><T size="sm">{DEMO_SENTENCE}</T></Inline></Banner>}
      <DetailSection as="h2" first title="What the run learned" data-testid="run-learned-sentence">
        <T size="sm" wrap tone={learned ? 'primary' : 'secondary'}>{learned || 'The run did not name anything worth keeping.'}</T>
      </DetailSection>
      <DetailSection as="h2" title="The debrief" data-testid="run-debrief">
        <Stack gap="sm">
          {!d && <T size="sm" tone="secondary">No debrief was decided for this run.</T>}
          {d?.state === 'filed' && (
            <Stack gap="xs">
              <T size="sm" wrap>{d.proposalKind === 'edit'
                ? `Filed as an edit of ${names.runbook(d.convertedFrom ?? d.answer?.runbookId ?? null)}.`
                : 'Filed as a new runbook for review.'}</T>
              {d.proposalId && <RecordLink to={`/iq/runbooks/proposals/${encodeURIComponent(d.proposalId)}`} data-testid="run-proposal-link"><T size="sm">Open the proposal</T></RecordLink>}
            </Stack>
          )}
          {d?.state === 'skipped' && <T size="sm" wrap data-testid="run-debrief-reason">{d.reasonText ?? 'The run was not debriefed.'}</T>}
          {d?.state === 'nothing-to-keep' && <T size="sm" wrap>{d.answer?.reason ? `The session kept nothing: ${d.answer.reason}` : 'The session kept nothing.'}</T>}
          {d?.state === 'lint-failed' && (
            <Stack gap="sm">
              <T size="sm" wrap>The runbook it wrote did not pass the checks, so it was not filed.</T>
              <DataTable narrow data={d.lint} columns={LINT_COLUMNS} keyField={(l) => `${l.rule}:${l.path}`} staticRows="What the checks found." />
            </Stack>
          )}
          {d?.state === 'refused' && (
            <Stack gap="xs">
              <T size="sm" wrap>The folder it wrote was refused, so nothing was filed.</T>
              {d.problems.map((p) => <T key={p} size="sm" tone="secondary" wrap>{p}</T>)}
            </Stack>
          )}
          {d?.state === 'requested' && <T size="sm" wrap>Waiting for the debrief.</T>}
          {d?.state === 'expired' && <T size="sm" wrap>The debrief did not come back in time, so nothing was filed.</T>}
        </Stack>
      </DetailSection>
    </Stack>
  );
}

// ── Steps ────────────────────────────────────────────────────────────────────

function StepsSection({ steps, eventsUrl }: { steps: ReturnType<typeof usePipelineRun>['steps']; eventsUrl: string | null }) {
  const plain = steps.map((s) => ({ ...s, label: stepWords(s.label), detail: stepDetail(s.detail) }));
  return (
    <Stack gap="md" data-testid="run-steps">
      <DetailSection as="h2" first title="Steps" hint={`${plain.length}`}><PipelineRunSteps steps={plain} /></DetailSection>
      <DetailSection as="h2" title="Events"><PipelineRunEvents eventsUrl={eventsUrl} title="EVENTS" /></DetailSection>
    </Stack>
  );
}

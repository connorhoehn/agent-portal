// A queue job's live parts, for its run page (/iq/runs/:id, ledger S-13): what was asked, which worker took it,
// what it did while it ran, and what it produced, with cancel and review. The run page shows them beside the run's
// report, brief, runbooks and what was learned; /iq/work/:jobId redirects there.
//
// The queue used to be a dead list — a status pill, a title, and a box id you
// could not click. Watching a run meant knowing to open Devbox, knowing which
// box, and getting there before the run ended. This page is the click-through:
// live activity while the job is running, and a durable transcript afterwards.
//
// Two sources, deliberately:
//   running  → SSE tail of the box's fleet log, filtered to this job's segment
//   finished → the transcript persisted on the job by the dispatcher
// The fleet log is an in-memory ring buffer, so it cannot be trusted to still
// hold a run you review an hour later. The transcript can.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  Button, Chip, ConfirmButton, DataTable, EmptyState, ErrorState, Inline, KeyValue, LoadingState, MetaLine, PageSection,
  Stack, StatStrip, WorkflowStepper, type DetailPageTab,
} from '@connorhoehn/ui-components/shared';
import { useCapabilities } from '../../lib/capabilities';
import { useFetch } from '../../hooks/useFetch';
import { durationLabel, relativeTime } from '../../lib/relativeTime';
import { cancelledLine } from './jobVerbs';
import { toastPending, toastSuccess, toastError } from '../../lib/toastStore';
import { JobStatusPill, LIVE_STATUSES, T, type JobToolCall, type LabConsult } from './workShared';
import { sessionAnswersUrl } from '../computers/SessionAnswers';
import { usd } from '../../lib/format';
import { BOTS_ROLES, DEVBOX_ROLES } from './automateNav';
import { useSession } from '../../lib/auth';
import { RecordLink } from '../decisions/RecordLink';
import { kindLabel } from '../../lib/pipelineRuns';

// F-5: words for what a person reads on the run page, never the raw enum.
const TRIGGER_WORDS: Record<string, string> = { cron: 'Its schedule', manual: 'A person', webhook: 'A webhook', event: 'An event' };
const ACTIVITY_WORDS: Record<string, string> = { error: 'Error', tool: 'Tool', text: 'Said', thinking: 'Thought', status: 'Status' };
const PRIORITY_WORDS = (p: number): string => (p >= 8 ? 'High' : p <= 2 ? 'Low' : 'Normal');
const CHANGE_KIND_WORDS = (k: string): string => k.replace(/[_:-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
import { jobTimingSteps } from './jobTiming';
import { callScopeKey } from '../../components/shell/callShellModel';

interface ActivityEntry {
  t: 'text' | 'tool' | 'error';
  name?: string;
  detail: string;
  ts: string;
}

export interface QueueJob {
  id: string;
  kind: string;
  title: string;
  payload: Record<string, unknown>;
  status: string;
  priority: number;
  boxId: string | null;
  sessionId: string | null;
  attempts: number;
  maxAttempts: number;
  result: {
    summary?: string; turns?: number; costUsd?: number;
    toolCalls?: number; durationMs?: number; transcript?: ActivityEntry[];
    toolCallList?: JobToolCall[];
    /** Who cancelled the job and when (ledger W-6). */
    cancelledBy?: string; cancelledAt?: string;
  } | null;
  /** Whether this viewer may cancel the job now (ledger W-6/W-14): the shared rule in middleware lib/job-authority.ts. */
  mayCancel?: boolean;
  /** Whether this viewer may put it back on the queue (the requeue route's own rule, lib/job-authority.ts). */
  mayRequeue?: boolean;
  error: string | null;
  createdBy: string | null;
  createdAt: string;
  claimedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  botId: string | null;
  botName: string | null;
  botTrigger: string | null;
  /** A job on another person's paired machine: the server left out its prompt and output (middleware lib/machine-jobs.ts). */
  textHidden?: boolean;
}

/** What a viewer who may not read a machine job's text sees in its place. */
const MACHINE_TEXT_HIDDEN = "This job runs on another person's computer. Only that person, whoever asked for the job, and org leaders can read its task and output.";

/**
 * Turn a raw Claude Code stream event into an activity line.
 * Returns null for frames that carry no reviewer-visible meaning.
 */
function toEntries(ev: Record<string, unknown>): ActivityEntry[] {
  const ts = new Date().toISOString();
  const type = String(ev['type'] ?? '');

  if (type === 'assistant') {
    const content = ((ev['message'] as { content?: unknown[] })?.content ?? []) as Record<string, unknown>[];
    const out: ActivityEntry[] = [];
    for (const block of content) {
      if (block['type'] === 'tool_use') {
        const input = block['input'] as Record<string, unknown> | undefined;
        const target = input?.['command'] ?? input?.['file_path'] ?? input?.['path']
          ?? input?.['pattern'] ?? input?.['prompt'] ?? input;
        out.push({
          t: 'tool',
          name: String(block['name'] ?? 'tool'),
          detail: typeof target === 'string' ? target : JSON.stringify(target ?? ''),
          ts,
        });
      } else if (block['type'] === 'text') {
        const text = String(block['text'] ?? '').trim();
        if (text) out.push({ t: 'text', detail: text, ts });
      }
    }
    return out;
  }
  if (type === 'devbox_error') {
    return [{ t: 'error', detail: String(ev['error'] ?? 'computer error'), ts }];
  }
  return [];
}

/** No heartbeat for this long means the tail is dead, whatever the socket says. */
const STALL_AFTER_MS = 60_000;
const WATCHDOG_EVERY_MS = 10_000;

/**
 * Why a local worker last turned this queued job away (`payload.claimRefusal`,
 * routes/local-compute.ts): the run controls' own reason, and when it is tried
 * again. Null when nothing refused it.
 */
function claimRefusalLine(payload: Record<string, unknown>): string | null {
  const r = payload['claimRefusal'];
  if (!r || typeof r !== 'object') return null;
  const { reason, until } = r as { reason?: unknown; until?: unknown };
  if (typeof reason !== 'string' || !reason) return null;
  const when = typeof until === 'string' && Number.isFinite(Date.parse(until))
    ? ` Tried again after ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
    : '';
  return `Held back: ${reason.replace(/\.?$/, '.')}${when}`;
}

/**
 * One queue job, read and followed: the row (polled while it is a job), its live activity tail, what it produced and
 * the verbs on it. `jobId` null reads nothing; a ref that is not a queue job answers `job` null with a 404 `error`.
 */
export function useQueueJob(jobId: string | null) {
  const { session } = useSession();
  // Review rides /api/work (ManageDevbox); Cancel follows the row's mayCancel (W-14).
  const { can, ready } = useCapabilities();
  const canManage = ready && can('ManageDevbox');
  // Poll fast once the ref is known to be a job, so status transitions land quickly; the SSE tail carries the
  // activity, this carries the state machine. A ref that is not a job is asked once.
  const [isJob, setIsJob] = useState(false);
  const { data: job, error, isLoading, refresh } = useFetch<QueueJob>(jobId ? `/api/work/jobs/${encodeURIComponent(jobId)}` : null, isJob ? 5_000 : 0);
  useEffect(() => { if (job) setIsJob(true); }, [job]);
  // Ledger W-14: a question is tied to the computer session that asked it; when this run has a session that asked
  // something that was answered, the page links to that session's answers.
  const { data: sessionAnswers } = useFetch<{ consults: LabConsult[] }>(job?.sessionId ? sessionAnswersUrl(job.sessionId) : null, 30_000);
  const answered = sessionAnswers?.consults ?? [];

  // What this job produced downstream: graph proposals carry the jobId that raised them, so the run page can point
  // at its own output instead of ending at a transcript.
  const { data: proposalsData, error: proposalsError, degraded: proposalsDegraded, isLoading: proposalsLoading, refresh: refreshProposals } = useFetch<{ proposals: Array<{ id: string; jobId: string | null; kind: string; status: string; rationale: string | null }> }>(
    job ? '/api/work/proposals' : null, 30_000);
  const changes = (proposalsData?.proposals ?? []).filter((p) => p.jobId === jobId);

  const [live, setLive] = useState<ActivityEntry[]>([]);
  const [tailState, setTailState] = useState<'idle' | 'open' | 'retrying' | 'unavailable'>('idle');
  const [cancelling, setCancelling] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const isLive = !!job && LIVE_STATUSES.has(job.status);
  const stored = job?.result?.transcript ?? [];
  const tailScope = JSON.stringify([callScopeKey(session), jobId, job?.id ?? null, job?.boxId ?? null, isLive]);
  const latestTailScope = useRef(tailScope); latestTailScope.current = tailScope;

  // Live tail of the worker's own event log, scoped to this job. The box log
  // is shared by every run that box has done, so we gate on the job_started /
  // job_finished markers the dispatcher writes with our jobId — otherwise a
  // previous run's output would appear as if it were ours.
  useEffect(() => {
    setLive([]); setTailState('idle');
    if (!session || !job?.boxId || job.id !== jobId || !isLive) return;
    let es: EventSource | null = null;
    let inOurJob = false;
    let lastSeen = Date.now();
    let disposed = false;
    const current = (stream?: EventSource) => !disposed && latestTailScope.current === tailScope && (!stream || es === stream);
    const close = () => { const previous = es; es = null; previous?.close(); };

    const open = () => {
      if (!current()) return;
      // Retire the old connection before replacing it; late callbacks keep
      // their own stream identity and cannot become the replacement's output.
      close();
      const stream = new EventSource(`/api/devbox/boxes/${encodeURIComponent(job.boxId!)}/tail`);
      es = stream;
      inOurJob = false;
      lastSeen = Date.now();
      setTailState('open');

      // The server heartbeats every 25s (middleware lib/sse.ts) so that a quiet
      // stream can be told apart from a dead one. Without this listener the
      // watchdog below would tear down a perfectly healthy idle tail.
      stream.addEventListener('heartbeat', () => { if (!current(stream)) return; lastSeen = Date.now(); setTailState('open'); });

      stream.onmessage = (msg) => {
        if (!current(stream)) return;
        lastSeen = Date.now();
        let ev: Record<string, unknown>;
        try { const parsed: unknown = JSON.parse(msg.data); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
          ev = parsed as Record<string, unknown>; } catch { return; }

        const type = String(ev['type'] ?? '');
        if (type === 'job_started') {
          inOurJob = ev['jobId'] === job.id;
          if (inOurJob) setLive([]);   // replayed buffer may hold an earlier attempt
          return;
        }
        if (type === 'job_finished') {
          if (ev['jobId'] === job.id) { inOurJob = false; void refresh(); }
          return;
        }
        if (!inOurJob) return;

        const entries = toEntries(ev);
        if (entries.length) setLive((prev) => [...prev, ...entries]);
      };
      // EventSource hides the HTTP status, but not the outcome: the browser
      // gives up and closes on a 404 (the box is no longer registered — its log
      // died with a middleware restart), whereas a transient blip goes back to
      // CONNECTING and retries on its own. Saying "retrying" for a log that is
      // never coming back is the kind of lie that costs someone ten minutes.
      stream.onerror = () => {
        if (!current(stream)) return;
        setTailState(stream.readyState === EventSource.CLOSED ? 'unavailable' : 'retrying');
      };
    };

    // A stream can die without the socket breaking — Vite's dev proxy keeps
    // the browser side open after the upstream goes away, so `onerror` never
    // fires and this page would sit on 'open' forever showing a transcript
    // that stopped growing. Missing heartbeats is the only evidence, so a
    // drought means rebuild. Reconnecting is safe here: the server replays the
    // box's buffer, and `inOurJob` is re-derived from the replayed
    // job_started marker rather than carried across.
    const watchdog = window.setInterval(() => {
      if (current() && Date.now() - lastSeen > STALL_AFTER_MS) open();
    }, WATCHDOG_EVERY_MS);

    open();
    return () => {
      disposed = true;
      window.clearInterval(watchdog);
      close();
      setTailState('idle');
    };
  }, [tailScope, job?.boxId, job?.id, jobId, isLive, refresh]);

  // Follow the tail as it grows, but only while live — nobody wants a stored
  // transcript yanking itself to the bottom on every poll.
  useEffect(() => {
    if (isLive && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [live, isLive]);

  const activity = useMemo<ActivityEntry[]>(
    () => (isLive && live.length ? live : stored),
    [isLive, live, stored],
  );

  async function review(decision: 'accept' | 'reject') {
    if (!job) return;
    const tid = toastPending(decision === 'accept' ? 'Accepting work' : 'Rejecting work', job.title);
    try {
      const res = await fetch(`/api/work/jobs/${job.id}/review`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toastSuccess(tid, decision === 'accept' ? 'Accepted' : 'Rejected');
      void refresh();
    } catch (err) { toastError(tid, 'Review failed', (err as Error).message); }
  }

  async function cancel() {
    if (!job) return;
    setCancelling(true);
    const tid = toastPending('Cancelling job', job.title);
    try {
      const res = await fetch(`/api/work/jobs/${job.id}`, { method: 'DELETE', credentials: 'include' });
      if (!res.ok) throw new Error((await res.json() as { error?: string }).error ?? `HTTP ${res.status}`);
      toastSuccess(tid, 'Cancelled');
      void refresh();
    } catch (err) { toastError(tid, 'Cancel failed', (err as Error).message); }
    finally { setCancelling(false); }
  }

  return {
    job: job ?? null, error, isLoading, refresh, canManage, answered, activity, isLive, tailState, scrollRef,
    changes, proposals: { error: proposalsError || proposalsDegraded || null, loading: proposalsLoading && !proposalsData, refresh: refreshProposals },
    cancel, cancelling, review,
  };
}

export type QueueJobState = ReturnType<typeof useQueueJob>;

/** Who queued the job, which attempt this is, and who cancelled it, as one line under the run's title. */
export function queueJobLine(job: QueueJob, nameOf: (id: string) => string): string {
  const cancelled = cancelledLine(job, nameOf, relativeTime);
  return `${job.botName ? `${job.botTrigger === 'cron' ? 'Scheduled' : 'Dispatched'} by ${job.botName}` : `Queued by ${job.createdBy ? nameOf(job.createdBy.replace(/ \(requeue of .*\)$/, '')) : 'unknown'}`} · Attempt ${job.attempts} of ${job.maxAttempts}${cancelled ? ` · ${cancelled}` : ''}`;
}

/** The job's header actions: its computer, its work item, its bot, the answers on its session, Cancel and review. */
export function QueueJobActions({ q }: { q: QueueJobState }) {
  const navigate = useNavigate();
  const { session } = useSession();
  const job = q.job;
  if (!job) return null;
  const canOpenAutomation = BOTS_ROLES.includes(session?.role ?? '');
  const canOpenWorker = DEVBOX_ROLES.includes(session?.role ?? '');
  const answered = q.answered;
  return <Inline gap="sm" wrap>
    {job.boxId && canOpenWorker && <Button size="sm" variant="secondary" onClick={() => navigate(`/iq/computers?computer=${encodeURIComponent(job.boxId!)}`)}>Open computer ↗</Button>}
    {typeof job.payload.initiativeId === 'string' && <Button size="sm" variant="secondary" onClick={() => navigate(`/iq/projects/${encodeURIComponent(String(job.payload.initiativeId))}${typeof job.payload.workItemId === 'string' ? `?${new URLSearchParams({ tab: 'work', item: job.payload.workItemId })}` : ''}`)}>{typeof job.payload.workItemId === 'string' ? 'Open work item' : 'Open initiative'} ↗</Button>}
    {job.botId && canOpenAutomation && <Button size="sm" variant="secondary" onClick={() => navigate(`/admin/bots/${encodeURIComponent(job.botId!)}`)}>Open bot ↗</Button>}
    {answered.length > 0 && (answered[0]!.boxId ?? job.boxId) && <Button size="sm" variant="secondary" data-testid="job-session-answers-link"
      onClick={() => navigate(`/iq/computers?computer=${encodeURIComponent((answered[0]!.boxId ?? job.boxId)!)}`)}>
      {answered.length === 1 ? '1 answered question' : `${answered.length} answered questions`} on its session ↗</Button>}
    {/* Ledger W-14: who may cancel is the shared rule (the row's mayCancel); the page confirms in place. */}
    {job.mayCancel && <ConfirmButton size="sm" variant="secondary" label="Cancel" question={`Cancel this ${job.status} run? It stops and cannot be undone.`}
      confirmLabel="Cancel run" cancelLabel="Keep it" tone="destructive" actionKind="cancel" busy={q.cancelling}
      onConfirm={() => q.cancel()} data-testid="job-cancel" />}
    {q.canManage && job.status === 'awaiting_review' && <>
      <Button size="sm" variant="primary" onClick={() => void q.review('accept')}>Accept</Button>
      <Button size="sm" variant="secondary" onClick={() => void q.review('reject')}>Reject</Button>
    </>}
  </Inline>;
}

/** The job's own tabs on its run page: Summary, Activity, Outputs and Changes. */
export function queueJobTabs(q: QueueJobState, canOpenWorker: boolean): DetailPageTab[] {
  const job = q.job;
  if (!job) return [];
  const prompt = String(job.payload['prompt'] ?? '');
  const tools = job.result?.toolCallList ?? [];
  const activity = q.activity;
  const activityUnavailable = !q.isLive && activity.length === 0 && job.status !== 'queued';
  return [
    { id: 'summary', label: 'Summary', testId: 'run-tab-summary', content: <Stack gap="lg" className="max-w-4xl">
      <PageSection size="sm" title="Outcome">
        <T size="sm" wrap tone={job.error ? 'danger' : 'primary'}>
          {job.textHidden ? MACHINE_TEXT_HIDDEN : job.error ?? job.result?.summary ?? (job.status === 'queued' ? (claimRefusalLine(job.payload) ?? 'Waiting for a worker.') : q.isLive ? 'This run is in progress.' : 'No outcome recorded.')}
        </T>
      </PageSection>
      <PageSection size="sm" title="Timing">
        <WorkflowStepper steps={jobTimingSteps(job)} size="compact" aria-label="Run timing" data-testid="job-timing" />
      </PageSection>
      <StatStrip variant="line" aria-label="Run metrics" items={[
        { label: 'Duration', value: durationLabel(job.result?.durationMs) },
        { label: 'Cost', value: job.result?.costUsd == null ? '—' : usd(job.result.costUsd, { precision: 2 }) },
        { label: 'Turns', value: job.result?.turns ?? '—' },
        { label: 'Started by', value: TRIGGER_WORDS[job.botTrigger ?? ''] ?? 'A person' },
      ]} />
      <PageSection size="sm" title="Task"><T size="sm" wrap tone="secondary" className="whitespace-pre-wrap">{job.textHidden ? MACHINE_TEXT_HIDDEN : prompt || 'No prompt recorded.'}</T></PageSection>
      <PageSection size="sm" title="Details">
        <Stack gap="sm">
          <KeyValue layout="row" items={[
            { label: 'Kind of run', value: kindLabel(job.kind.split(':')[0] ?? job.kind) },
            { label: 'Priority', value: PRIORITY_WORDS(job.priority) },
            { label: 'Ran on', value: job.boxId ? (canOpenWorker ? 'One of your machines' : 'A worker machine') : 'Not claimed yet', muted: !job.boxId },
          ]} />
          <Inline gap="md" wrap>
            {job.boxId && canOpenWorker && <RecordLink to={`/iq/computers?computer=${encodeURIComponent(job.boxId)}`}>Open the machine it ran on</RecordLink>}
            {typeof job.payload.findingId === 'string' && <RecordLink to="/iq/work/findings">Open the finding it came from</RecordLink>}
          </Inline>
        </Stack>
      </PageSection>
    </Stack> },
    { id: 'activity', label: 'Activity', testId: 'run-tab-activity', content: <Stack gap="sm">
      {q.isLive && <MetaLine size="sm" tone="secondary" items={[q.tailState === 'unavailable' ? 'Worker log unavailable' : q.tailState === 'retrying' ? 'Reconnecting…' : 'Live activity']} />}
      {activityUnavailable ? <EmptyState align="start" title="Activity unavailable" body="This run predates activity recording, or its worker log has expired." />
        : <Stack ref={q.scrollRef} gap="none">
          <DataTable narrow frameless data={activity.map((entry, i) => ({ ...entry, key: `${entry.ts}-${i}` }))} keyField={(e) => e.key}
            columns={[
              { key: 'what', header: 'What', width: '10rem', render: (e) => <Chip size="xs" tone={e.t === 'error' ? 'danger' : 'neutral'}>{ACTIVITY_WORDS[e.t] ?? (e.name ? 'Tool' : 'Event')}</Chip> },
              { key: 'detail', header: 'Detail', wrap: 'prose', maxWidth: '48rem', render: (e) => (e.name ? `${e.name}: ${e.detail}` : e.detail) },
            ]}
            staticRows="Each line is one thing the run did, in order."
            emptyMessage={job.status === 'queued' ? 'Waiting for an idle worker.' : 'Waiting for the first output…'} />
        </Stack>}
    </Stack> },
    { id: 'outputs', label: 'Outputs', badge: tools.length || undefined, testId: 'run-tab-outputs', content: <Stack gap="lg">
      {job.result?.summary && <PageSection size="sm" title="Recorded result"><T size="sm" wrap className="whitespace-pre-wrap">{job.result.summary}</T></PageSection>}
      {tools.length > 0 && <PageSection size="sm" title="Recorded tool results">
        <DataTable narrow frameless data={tools.map((tool, i) => ({ ...tool, key: `${i}-${tool.name}` }))} keyField={(t) => t.key}
          columns={[
            { key: 'tool', header: 'Tool', render: (t) => t.name },
            { key: 'done', header: 'Result', width: '9rem', render: (t) => <Chip size="xs" tone={t.done ? 'success' : 'neutral'}>{t.done ? 'Completed' : 'Not completed'}</Chip> },
          ]}
          staticRows="The tools the run called, in order." emptyMessage="No tool was called." />
      </PageSection>}
      {!job.result?.summary && !tools.length && (job.textHidden
        ? <EmptyState title="Output not shown" body={MACHINE_TEXT_HIDDEN} />
        : <EmptyState title="No outputs recorded" />)}
    </Stack> },
    { id: 'changes', label: 'Changes', badge: q.changes.length || undefined, testId: 'run-tab-changes', content: <Stack gap="sm">
      {q.proposals.error ? <ErrorState title="Run changes unavailable" body={q.proposals.error} actionLabel="Retry" onAction={q.proposals.refresh} />
        : q.proposals.loading ? <LoadingState />
          : q.changes.length ? <><RecordLink to={`/iq/work/changes?job=${encodeURIComponent(job.id)}`}>Review these changes in Changes</RecordLink><DataTable narrow frameless data={q.changes} keyField={(c) => c.id}
            columns={[
              { key: 'change', header: 'Change', wrap: 'prose', maxWidth: '40rem', render: (c) => c.rationale || CHANGE_KIND_WORDS(c.kind) },
              { key: 'kind', header: 'Kind', width: '10rem', render: (c) => CHANGE_KIND_WORDS(c.kind) },
              { key: 'status', header: 'State', width: '8rem', render: (c) => <Chip size="xs" tone="neutral">{c.status.replace(/_/g, ' ')}</Chip> },
            ]} emptyMessage="No graph changes recorded" /></>
            : <EmptyState title="No graph changes recorded" />}
    </Stack> },
  ];
}

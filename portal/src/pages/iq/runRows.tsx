// The Runs list's rows and cells, shared by /iq/runs and an initiative's Learning tab so both read a run
// report the same way: the report list joined to names the portal already reads (the queue's job title, the
// façade's bot name, a governed run's work item, the initiative's name), and the columns that print it.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Chip, DemoDataMark, Inline, StatusDot, T, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { usd } from '../../lib/format';
import { relativeTime } from '../../lib/relativeTime';
import type { RunListResponse } from '../../lib/pipelineRuns';
import { RecordLink } from '../decisions/RecordLink';
import { costWords, debriefWords, EXAMPLE_FIGURE_HINT, exampleFigure, failureWords, isSimulated, learnedDot, reportsQuery, runBotLabel, shownOutcome, whoRan, type RunReportRow } from './runsModel';

export interface RunRow extends RunReportRow { what: string; who: string; initiativeName: string | null; changeStatus: string | null }

export interface RunFilters { executor: string; initiative: string; outcome: string; debrief: string; workItem?: string; runbook?: string; q?: string }

/** A refreshed first page can overlap an older page already loaded; keep each run once. */
const dedupeRuns = (rows: RunReportRow[]): RunReportRow[] => { const seen = new Set<string>(); return rows.filter((r) => !seen.has(r.runRef) && !!seen.add(r.runRef)); };

export const runHref = (runRef: string) => `/iq/runs/${encodeURIComponent(runRef)}`;

export function useRunRows(filters: RunFilters) {
  const firstUrl = `/api/run-reports${reportsQuery({ ...filters }).replace('limit=100', 'limit=200')}`;
  const first = useFetch<{ reports: RunReportRow[]; next: string | null }>(firstUrl, 15_000);
  // Older pages are read by cursor and kept beside the first page; a new filter or search starts over.
  const [older, setOlder] = useState<{ url: string; rows: RunReportRow[]; next: string | null | undefined }>({ url: firstUrl, rows: [], next: undefined });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  useEffect(() => { setOlder({ url: firstUrl, rows: [], next: undefined }); setMoreError(null); }, [firstUrl]);
  const current = older.url === firstUrl ? older : { url: firstUrl, rows: [] as RunReportRow[], next: undefined };
  const next = current.next === undefined ? first.data?.next ?? null : current.next;
  const loadMore = useCallback(async () => {
    if (!next || loadingMore) return;
    setLoadingMore(true); setMoreError(null);
    try {
      const sep = firstUrl.includes('?') ? '&' : '?';
      const res = await fetch(`${firstUrl}${sep}cursor=${encodeURIComponent(next)}`, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const page = await res.json() as { reports: RunReportRow[]; next: string | null };
      setOlder((o) => ({ url: firstUrl, rows: [...(o.url === firstUrl ? o.rows : []), ...page.reports], next: page.next }));
    } catch (e) { setMoreError(e instanceof Error ? e.message : 'Could not load more runs.'); }
    finally { setLoadingMore(false); }
  }, [next, loadingMore, firstUrl]);
  const reports = useMemo(() => ({
    ...first,
    data: first.data ? { reports: dedupeRuns([...first.data.reports, ...current.rows]), next } : first.data,
  }), [first, current.rows, next]);
  const jobs = useFetch<{ jobs: Array<{ id: string; title: string }> }>('/api/work/jobs?limit=200', 0, { share: true });
  const facade = useFetch<RunListResponse>('/api/runs?limit=200', 0, { share: true });
  const initiatives = useFetch<Array<{ id: string; name: string }>>('/api/graph/projects?limit=200', 0, { share: true });
  // The work board: a governed run's ref is neither a queue job nor a façade run, so its name is its work item's title.
  const work = useFetch<Array<{ id: string; title: string }>>('/api/graph/work?limit=200', 0, { share: true });
  // The changes the reader may read (every change for a review role, their own runs' for anyone else): a run that
  // ended "Needs review" shows where its change has got to since (ledger W-2, audit WB-8).
  const changes = useFetch<{ changes: Array<{ id: string; status: string }> }>('/api/sdlc/changes', 0, { share: true });

  const rows = useMemo<RunRow[]>(() => {
    const titles = new Map((jobs.data?.jobs ?? []).map((j) => [j.id, j.title]));
    const workTitles = new Map((Array.isArray(work.data) ? work.data : []).map((w) => [w.id, w.title]));
    const bots = new Map<string, { title: string; bot: string | null }>();
    for (const r of facade.data?.runs ?? []) bots.set(r.id.replace(/^job:/, ''), { title: r.context.title, bot: r.context.kind === 'bot' ? r.context.title : null });
    const projects = new Map((Array.isArray(initiatives.data) ? initiatives.data : []).map((p) => [p.id, p.name]));
    const changeStatus = new Map((changes.data?.changes ?? []).map((c) => [c.id, c.status]));
    return (reports.data?.reports ?? []).map((r) => {
      const known = bots.get(r.runRef);
      // The report's own bot (W-8) names it whether or not the façade lists the run, a deleted bot's included.
      const bot = runBotLabel(r.bot);
      const what = titles.get(r.runRef) ?? known?.title ?? (r.workItemId ? workTitles.get(r.workItemId) : undefined) ?? bot ?? 'Run';
      return { ...r, what, who: whoRan(r.executor, bot ?? known?.bot, r.booked), initiativeName: r.initiativeId ? projects.get(r.initiativeId) ?? null : null, changeStatus: r.changes.changeRequestId ? changeStatus.get(r.changes.changeRequestId) ?? null : null };
    });
  }, [reports.data, jobs.data, facade.data, initiatives.data, work.data, changes.data]);

  return { reports, rows, initiatives, work, loadMore, loadingMore, moreError };
}

/** The Runs table's columns. `only` keeps a subset, in the table's own order (the Learning tab drops Initiative, which is its filter). */
export function runColumns(only?: ReadonlyArray<string>): DataTableColumn<RunRow>[] {
  const all: DataTableColumn<RunRow>[] = [
    { key: 'when', header: 'When', width: '112px', numeric: true, render: (r) => relativeTime(r.endedAt) },
    // The title gives way (owner's rule: eight columns at 1440): it takes the width the other columns leave and
    // truncates, down to its floor; its text adds no width of its own (w-0, then the cell's full width).
    { key: 'what', header: 'What', width: '100%', minWidth: '16rem', render: (r) => (
      <RecordLink to={runHref(r.runRef)} data-testid="run-row-link"><T size="sm" title={r.what} className="block w-0 min-w-full truncate">{r.what}</T></RecordLink>
    ) },
    // Keep the run, timing, outcome, learned mark and cost in view. Secondary
    // fields remain available through the shared table's column controls.
    { key: 'initiative', header: 'Initiative', priority: 3, render: (r) => r.initiativeName ?? <T size="xs" tone="tertiary">—</T> },
    { key: 'who', header: 'Who ran it', priority: 2, render: (r) => <T size="sm" title={r.who} className="block max-w-[10rem] truncate">{r.who}</T> },
    { key: 'outcome', header: 'Outcome', width: '128px', render: (r) => (
      <Chip tone={shownOutcome(r.outcome, r.changeStatus).tone} size="xs">{shownOutcome(r.outcome, r.changeStatus).label}</Chip>
    ) },
    { key: 'failure', header: 'Failure', priority: 3, render: (r) => failureWords(r.failureCode) ?? <T size="xs" tone="tertiary">—</T> },
    { key: 'runbooks', header: 'Runbooks given', width: '120px', numeric: true, priority: 4, render: (r) => r.runbooksOffered.length },
    { key: 'learned', header: 'Learned', width: '88px', render: (r) => (learnedDot(r)
      ? <StatusDot size="sm" color="var(--color-success)" title="Filed a runbook proposal" aria-label="Filed a runbook proposal" />
      : <T size="xs" tone="tertiary">—</T>) },
    { key: 'debrief', header: 'Debrief', priority: 4, render: (r) => debriefWords(r) || <T size="xs" tone="tertiary">—</T> },
    { key: 'cost', header: 'Cost', render: (r) => {
      if (isSimulated(r)) {
        // The ledger's figure beside the mark (P-15), worded as an example: the run was a fixture.
        const example = exampleFigure(r.booked, (n) => usd(n));
        return (
          <Inline gap="xs" align="center" wrap={false} data-testid="run-cost-example">
            {example && <T size="sm" title={EXAMPLE_FIGURE_HINT}>{example}</T>}
            <DemoDataMark sentence="This run was simulated, so its figure is an example." data-testid="run-cost-demo-data" />
          </Inline>
        );
      }
      // A local run's figure is the worker's own, never money: the cell says "reported" and the hover says the rest.
      if (r.cost.basis === 'reported') return <T size="sm" title="Reported, not billed">{r.cost.reportedUsd != null ? `${usd(r.cost.reportedUsd)} reported` : 'Reported'}</T>;
      return costWords(r.cost, (n) => usd(n, { precision: 2 }), r.booked);
    } },
  ];
  return only ? all.filter((c) => only.includes(String(c.key))) : all;
}

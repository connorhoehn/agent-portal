// Bots — the durable roster of mission-configured agents.
//
// A bot is not a run: it is the standing directive — template + written
// mission + target + guardrails + trigger — that produces runs. This page is
// the fleet view: what each bot is pointed at, when it fires, whether it is
// paused (and why), and what it has spent today against its budget. The
// governance story is unchanged — every change a bot ships still flows through
// the Changes review queue and policy gates.

import { BOTS_SPENT_TODAY_COVERS } from '../../lib/spendCoverage';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  Banner, Button, Chip, CollectionToolbar, ConfirmButton, DataTable, DotMeter, EmptyState, IconButton, Inline,
  LoadingState, MetaLine, PauseCircleIcon, ProgressBar, RepeatIcon, Stack, StatStrip, T,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { relativeTime } from '../../lib/relativeTime';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useCapabilities } from '../../lib/capabilities';
import { toastError, toastSuccess } from '../../lib/toastStore';
import { writeJson } from '../../lib/writeJson';
import { botStatusChip } from '../../lib/statusTone';
import { usd } from '../../lib/format';
import { BotCreateWizard } from './BotCreateWizard';
import { CollectionCommandPage } from '../../components/collections/CollectionCommandPage';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { botsCommandAdapter } from './botsCommands';
import { botInitiatives, botIsPaused, botListLastRanCell, botScheduleText, botsRollup, botsSummaryLine, botEstimateKey, filterBots, rowRunOverBudget, rowRunQuestion, type BotStatusFilter } from './botsFormat';
import { useBotRunEstimates } from './useBotRunEstimates';
import { botRunRefusalMessage, type BotRunRefusal } from '../../lib/dispatchGates';

// ─── Types (the /api/bots contract) ──────────────────────────────────────────

export interface Bot {
  id: string;
  name: string;
  template: 'epic' | 'story' | 'bug';
  prompt: string;
  agentProjectId: string | null;
  agentProjectRepo: string | null;
  orgProjectId: string | null;
  orgProjectName: string | null;
  model: string;
  trigger: 'manual' | 'cron' | 'pr_watch';
  cronExpr: string | null;
  enabled: boolean;
  budgetPerRunUsd: number | null;
  budgetPerDayUsd: number | null;
  maxRunsPerDay: number;
  requiresReview: boolean;
  createdBy: string | null;
  createdAt: string;
  lastRunAt: string | null;
  pausedReason: string | null;
  todaySpendUsd: number;
  todayRunCount: number;
  /** Whether the reader owns or contributes to the bot's initiative — the
   *  server's per-initiative half of every write check (W-8, WB-32). */
  manageable?: boolean;
}

export interface BotRun {
  id: string;
  /** Null for marketplace runs — they are dispatched from a work item, not a bot. */
  botId: string | null;
  trigger: 'manual' | 'cron' | 'pr_watch' | 'marketplace';
  runId: string | null;
  jobId: string | null;
  workItemId: string | null;
  status: 'running' | 'done' | 'failed' | 'skipped';
  costUsd: number | null;
  startedAt: string;
  finishedAt: string | null;
  /** The person who dispatched it and their name (GET /api/bots/marketplace-runs); null when a bot fired it. */
  dispatchedBy?: string | null;
  dispatchedByName?: string | null;
  /** Who cancelled the run, by name, when someone did (ledger W-6). */
  cancelledByName?: string | null;
  outcome: {
    /** A cancelled run's record (ledger W-6): who and when. */
    cancelledBy?: string;
    cancelledAt?: string;
    sessionId?: string;
    boxId?: string;
    changeId?: string;
    prUrl?: string;
    filesChanged?: number;
    reason?: string;
    summary?: string;
    /** Echo of the authorize-time estimate (marketplace runs) — feeds the
        estimate-vs-actual coloring on outcome rows. */
    estimate?: {
      basis: 'repo' | 'model' | 'prior';
      sampleCount: number;
      costUsdP25: number;
      costUsdP75: number;
      minutesP25: number;
      minutesP75: number;
      points: number | null;
      scaled: boolean;
    };
  };
}

// ─── Shared helpers ──────────────────────────────────────────────────────────

export const TEMPLATE_TONE: Record<Bot['template'], 'purple' | 'info' | 'danger'> = {
  epic: 'purple',
  story: 'info',
  bug: 'danger',
};

export function triggerSummary(bot: Pick<Bot, 'trigger' | 'cronExpr'>): string {
  return botScheduleText(bot);
}

const STATUS_OPTIONS: Array<{ value: BotStatusFilter; label: string }> = [
  { value: 'all', label: 'All bots' },
  { value: 'enabled', label: 'Enabled' },
  { value: 'paused', label: 'Paused' },
];

// ─── Page ────────────────────────────────────────────────────────────────────

export default function BotsPage() {
  // `GET /api/bots` answers `{ bots: [], degraded, error }` when the roster
  // read fails (lib/upstream.ts). Without reading that marker the page draws
  // its "No bots yet" onboarding card — an invitation to create a second copy
  // of every bot that already exists.
  const { data, isLoading, error, degraded, refresh } = useFetch<{ bots: Bot[] }>('/api/bots', 15_000);
  const failure = error ?? degraded;
  const [wizardOpen, setWizardOpen] = useState(false);
  const { can, ready } = useCapabilities();
  const canManage = ready && can('ManageBots');
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<BotStatusFilter>('all');
  // `?initiative=` is the link an initiative's page writes: the same list, narrowed to one initiative.
  const [params, setParams] = useSearchParams();
  const initiative = params.get('initiative') ?? '';
  const setInitiative = (id: string) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (id) next.set('initiative', id); else next.delete('initiative');
    return next;
  }, { replace: true });

  const bots = data?.bots ?? [];
  const filtered = useMemo(() => filterBots(bots, { search, status, initiative }), [bots, search, status, initiative]);
  const rollup = useMemo(() => botsRollup(bots), [bots]);
  const initiatives = useMemo(() => botInitiatives(bots), [bots]);
  const hasFilters = search.trim() !== '' || status !== 'all' || initiative !== '';

  // Row actions: the same two operations the detail page exposes (Run now,
  // Pause/Resume), gated by the same `ManageBots` capability and hitting the
  // same routes with the same 409/toast handling — just scoped per row
  // instead of per page. Delete stays detail-only; that's a step deliberately
  // not offered from a scan of the fleet. Keyed by bot id + which action is
  // in flight, so one row's request can't disable a different row's buttons.
  const [rowBusy, setRowBusy] = useState<Record<string, 'run' | 'pause' | 'resume' | null>>({});
  // What each bot's next run is estimated to cost: an estimate over the per-run budget is
  // part of Run's question, and confirming that question is what lets the server spend it.
  const [runsLanded, setRunsLanded] = useState(0);
  const estimates = useBotRunEstimates(bots, runsLanded);
  const estimateFor = (bot: Bot): number | null => estimates.get(botEstimateKey(bot)) ?? null;

  async function runBotNow(bot: Bot) {
    if (rowBusy[bot.id]) return;
    setRowBusy((prev) => ({ ...prev, [bot.id]: 'run' }));
    // confirmOverRunBudget only when the question the person confirmed named the overage.
    const overBudget = rowRunOverBudget(bot, estimateFor(bot));
    const res = await writeJson<BotRunRefusal>(`/api/bots/${bot.id}/run`, 'POST', overBudget ? { confirmOverRunBudget: true } : {});
    if (res.status === 409) {
      toastError(null, 'Not run', botRunRefusalMessage(res.data, 'The bot refused this run (budget or run cap reached).'));
    } else if (!res.ok) {
      toastError(null, 'Could not start', res.error ?? `HTTP ${res.status}`);
    } else {
      toastSuccess(null, 'Run started', `${bot.name} — open it to watch live.`);
      refresh();
      setRunsLanded((n) => n + 1);
    }
    setRowBusy((prev) => ({ ...prev, [bot.id]: null }));
  }

  async function togglePause(bot: Bot) {
    if (rowBusy[bot.id]) return;
    const action = botIsPaused(bot) ? 'resume' : 'pause';
    setRowBusy((prev) => ({ ...prev, [bot.id]: action }));
    const res = await writeJson(`/api/bots/${bot.id}/${action}`, 'POST', {});
    if (!res.ok) {
      toastError(null, `Could not ${action}`, res.error ?? `HTTP ${res.status}`);
    } else {
      toastSuccess(null, action === 'pause' ? 'Paused' : 'Resumed', bot.name);
      refresh();
    }
    setRowBusy((prev) => ({ ...prev, [bot.id]: null }));
  }

  const columns: DataTableColumn<Bot>[] = [
    {
      key: 'name',
      header: 'Bot',
      sortable: true,
      // A real Link, not just the row's onClick: DataTable's row-click is a
      // bare <tr onClick> with no tabIndex/keydown handling, so a keyboard
      // user tabbing through the filter bar would otherwise skip straight
      // past every row with no way to open one. This is the row's one
      // focusable, Enter/Space-activatable control; the row click stays as a
      // mouse convenience alongside it.
      // The status chip rides on the name (W-15: the table fits at 1280 with the rail open);
      // the template (bug, story) is on the bot's page and in the name's title.
      render: (bot) => {
        const c = botStatusChip(bot);
        return (
          <Inline gap="xs" align="center" wrap={false}>
            <Link
              to={`/admin/bots/${bot.id}`}
              onClick={(e) => e.stopPropagation()}
              className="text-text-primary no-underline hover:text-primary hover:underline"
            >
              <T weight="semibold" title={`${bot.name} (${bot.template} bot)`} className="block max-w-[8.5rem] truncate">{bot.name}</T>
            </Link>
            <Chip tone={c.tone} size="xs" dot="static" title={c.title}>{c.label}</Chip>
          </Inline>
        );
      },
    },
    {
      key: 'schedule',
      header: 'Schedule',
      // Scheduled automations and on-demand bots are one list; this says which each one is.
      // In words (UTC), cut short to fit at 1280 (W-15); the whole schedule and the raw cron are the cell's title.
      render: (bot) => (
        <T size="xs" className="block max-w-[7.5rem] truncate" title={`${botScheduleText(bot)}${bot.trigger === 'cron' && bot.cronExpr ? ` (cron: ${bot.cronExpr})` : ''}`}>
          {botScheduleText(bot)}
        </T>
      ),
    },
    {
      key: 'lastRunAt',
      header: 'Last ran',
      sortable: true,
      // Same `lastRanText`/`botRunSummary` the detail page uses for its
      // header, so the wording ("never fired") can't diverge (DEFECTS.md org-leader #20).
      render: (bot) => <T size="xs" className="whitespace-nowrap">{botListLastRanCell(bot, relativeTime)}</T>,
    },
    {
      key: 'initiative',
      header: 'Initiative',
      // The initiative the bot serves; a bot with none shows the codebase it works on instead.
      render: (bot) => (
        bot.orgProjectId ? (
          <Link
            to={`/iq/projects/${bot.orgProjectId}`}
            onClick={(e) => e.stopPropagation()}
            title={`Open the initiative this bot serves: ${bot.orgProjectName ?? bot.orgProjectId}${bot.agentProjectRepo ? ` (codebase ${bot.agentProjectRepo})` : ''}`}
            className="text-xs text-primary no-underline hover:underline"
          >
            <T size="xs" className="block max-w-[7rem] truncate">{bot.orgProjectName ?? bot.orgProjectId}</T>
          </Link>
        ) : bot.agentProjectRepo && bot.agentProjectId ? (
          <Link
            to={`/admin/projects?project=${bot.agentProjectId}`}
            onClick={(e) => e.stopPropagation()}
            title={`Open the codebase this bot works on: ${bot.agentProjectRepo}`}
            className="text-xs font-mono text-text-secondary no-underline hover:text-primary hover:underline"
          >
            <T size="xs" className="block max-w-[7rem] truncate">{bot.agentProjectRepo}</T>
          </Link>
        ) : (
          <MetaLine size="xs" tone="tertiary" items={['—']} />
        )
      ),
    },
    {
      key: 'today',
      header: 'Today',
      // Runs against the cap and spend against the daily budget share one column (W-15).
      render: (bot) => (
        <Inline gap="sm" align="center" wrap={false}>
          {bot.maxRunsPerDay != null && bot.maxRunsPerDay > 0 ? (
            <DotMeter
              value={bot.todayRunCount / bot.maxRunsPerDay}
              segments={bot.maxRunsPerDay}
              showPercent={false}
              tone="surface"
            />
          ) : (
            <MetaLine size="xs" items={[`${bot.todayRunCount} ${bot.todayRunCount === 1 ? 'run' : 'runs'}`]} />
          )}
          {bot.budgetPerDayUsd != null && bot.budgetPerDayUsd > 0 && (
            <Stack gap="none" className="w-12" title={`${usd(bot.todaySpendUsd)} of ${usd(bot.budgetPerDayUsd)} today`}>
              <ProgressBar
                value={Math.min(bot.todaySpendUsd, bot.budgetPerDayUsd)}
                max={bot.budgetPerDayUsd}
                size="sm"
                showRatio={false}
                color={bot.todaySpendUsd >= bot.budgetPerDayUsd * 0.8 ? 'var(--color-warning)' : undefined}
                aria-label="Today's spend vs daily budget"
              />
            </Stack>
          )}
        </Inline>
      ),
    },
    ...(canManage ? [{
      key: 'actions',
      header: '',
      render: (bot: Bot) => {
        // Outside the reader's initiatives the server refuses both actions, so
        // the row does not offer them (W-8, WB-32).
        if (bot.manageable === false) return null;
        const busy = rowBusy[bot.id] ?? null;
        const paused = botIsPaused(bot);
        return (
          // One line: Inline wraps by default, and two stacked 28px buttons
          // made every row 63px (docs/layout-cascade.md "Tables", 44px rows).
          // stopPropagation on the wrapper: the confirm's buttons must not open the row.
          <Inline gap="xs" align="center" justify="end" wrap={false} onClick={(e) => e.stopPropagation()}>
            {/* Confirmed in place, with what the run may spend, before it spends. */}
            <ConfirmButton
              label="Run"
              question={rowRunQuestion(bot, estimateFor(bot))}
              confirmLabel="Run now"
              busy={busy === 'run'}
              onConfirm={() => runBotNow(bot)}
            />
            <IconButton
              size="sm"
              icon={paused ? <RepeatIcon /> : <PauseCircleIcon />}
              disabled={busy === 'pause' || busy === 'resume'}
              onClick={(e) => { e.stopPropagation(); void togglePause(bot); }}
              aria-label={`${paused ? 'Resume' : 'Pause'} ${bot.name}`}
              title={busy === 'pause' || busy === 'resume' ? '…' : paused ? 'Resume' : 'Pause'}
            />
          </Inline>
        );
      },
    } as DataTableColumn<Bot>] : []),
  ];

  const adapter = botsCommandAdapter({
    setQuery: setSearch, setStatus, refresh, rows: filtered,
    open: (id) => navigate(`/admin/bots/${id}`),
  });

  return (
    <CollectionCommandPage
      data-testid="bots-page"
      title="Bots"
      description="Every bot and scheduled automation: a written mission pointed at a codebase or an initiative, on a schedule or on demand, with every change still reviewed."
      headerActions={canManage ? (
        <Button variant="primary" size="sm" onClick={() => setWizardOpen(true)} disabled={wizardOpen}>+ New bot</Button>
      ) : undefined}
    >
      <Stack gap="none" className="min-h-0 min-w-0 flex-1">
      <Stack gap="md" className="min-h-0 flex-1 overflow-auto px-[var(--ui-page-gutter)]">
      {failure && (
        <UnavailableNotice
          error={failure}
          what="the bot roster"
          source="Bots are read from Aurora"
          onRetry={refresh}
        />
      )}

      {/* New bot opens here, above the roster (S-7, WB-28), not in a modal. */}
      <BotCreateWizard open={wizardOpen} onClose={() => { setWizardOpen(false); refresh(); }} />

      {!failure && isLoading && bots.length === 0 ? (
        <LoadingState label="Loading bots…" />
      ) : !failure && bots.length === 0 ? (
        <EmptyState
          title="No bots yet"
          description="A bot is a durable, mission-configured agent — a written mission with budget guardrails and a trigger, whose every change still passes review and policy gates."
          {...(canManage ? { actionLabel: '+ New bot', onAction: () => setWizardOpen(true) } : {})}
        />
      ) : (
        <>
          <StatStrip
            aria-label="Bot fleet summary"
            variant="line"
            items={[
              { label: 'enabled', value: rollup.enabled },
              { label: 'paused', value: rollup.paused },
              {
                label: 'spent today',
                value: usd(rollup.spendTodayUsd),
                title: rollup.budgetTodayUsd != null ? `of ${usd(rollup.budgetTodayUsd)} daily budget` : undefined,
              },
              {
                label: 'near budget',
                value: rollup.nearBudgetCount,
                tone: rollup.nearBudgetCount > 0 ? 'danger' : 'default',
                title: '≥80% of daily budget',
              },
            ]}
          />
          <T as="p" size="xs" tone="tertiary" data-testid="bots-spend-covers">{BOTS_SPENT_TODAY_COVERS}</T>

          <CollectionToolbar
            label="Bot filters"
            search={{ value: search, onChange: setSearch, placeholder: 'Search by name, codebase or initiative…', 'aria-label': 'Search bots' }}
            filters={[
              { id: 'status', label: 'Status', value: status, emptyValue: 'all', onChange: (value) => setStatus(value as BotStatusFilter), options: STATUS_OPTIONS },
              ...(initiatives.length > 0 ? [{
                id: 'initiative', label: 'Initiative', value: initiative, emptyValue: '', onChange: setInitiative,
                options: [{ value: '', label: 'All initiatives' }, ...initiatives.map((i) => ({ value: i.id, label: i.name }))],
              }] : []),
            ]}
            summary={botsSummaryLine(bots.length, filtered.length)}
            notices={['Every bot fires on a cron schedule.', 'Every change still passes review and policy gates.']}
            onRefresh={refresh}
            refreshing={isLoading}
          />

          <DataTable<Bot>
            data-testid="bots-table"
            data={filtered}
            keyField={(b) => b.id}
            onRowClick={(b) => navigate(`/admin/bots/${b.id}`)}
            // Fits at 1280 and 1440 with nothing asked (W-15). Run's question is wide and the table
            // scrolls sideways while it is open; the Bot column stays pinned so the row still says
            // which bot is being asked about (W-8).
            stickyFirstColumn
            striped
            emptyMessage={hasFilters ? 'No bots match the current filters.' : 'No bots yet.'}
            columns={columns}
          />
        </>
      )}

      </Stack>
      <CollectionCommandHost adapter={adapter} />
      </Stack>
    </CollectionCommandPage>
  );
}

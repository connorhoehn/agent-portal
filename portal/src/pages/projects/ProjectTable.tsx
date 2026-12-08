import {
  AvatarGroup,
  Chip,
  DataTable,
  Inline,
  ProgressBar,
  StatusDot,
  type DataTableColumn, T,
} from '@connorhoehn/ui-components/shared';
import { Link } from 'react-router';
import { relativeTime } from '../../lib/relativeTime';
import { ProjectStatusChip } from './ProjectStatusChip';
import { LockedFigure } from './BudgetAccess';
import {
  PRIORITY_TONE,
  SPEND_TITLE,
  allocationFraction,
  deriveProjectKey,
  freshnessColor,
  pointsFraction,
  usd,
} from './projectFormat';
import type { ProjectSummary } from './types';
import { LiveCallMarker, type LiveCallView } from '../../components/calls/LiveCallStrip';

// The scan view of the program wall, on the library's standard DataTable —
// column sorting, paging and row plumbing come from the system instead of a
// hand-assembled table that duplicated all three badly.

export function ProjectTable({
  projects,
  onOpen,
  hrefOf = (project) => `/iq/projects/${encodeURIComponent(project.id)}`,
  liveOf,
}: {
  projects: ProjectSummary[];
  onOpen: (project: ProjectSummary) => void;
  hrefOf?: (project: ProjectSummary) => string;
  /** The call running on an initiative's page, for a "Live" marker beside its name (ledger S-4, CM-51). */
  liveOf?: (project: ProjectSummary) => LiveCallView | null | undefined;
}) {
  // One thing per cell: the key, priority and
  // freshness that used to stack under the name and status are columns of
  // their own, and the allocation shares the spend's single line. A table
  // wider than the pane scrolls inside DataTable's own wrapper. Ordering by
  // priority or recency is also the rail's Sort menu, which drives this table.
  const columns: DataTableColumn<ProjectSummary>[] = [
    {
      key: 'name', header: 'Initiative', sortable: true,
      // A real Link, not just the row's onClick: DataTable's row-click is a
      // bare <tr onClick> with no keyboard access, so this is the one
      // focusable, Enter-activatable control in the row — same pattern as
      // `work/QueuePage.tsx`.
      render: (p) => (
        <Inline gap="xs" align="center" wrap={false}>
          <Link
            to={hrefOf(p)}
            onClick={(e) => e.stopPropagation()}
            className="block max-w-[360px] truncate text-sm font-semibold text-text-primary no-underline hover:underline"
            title={p.name}
          >
            {p.name}
          </Link>
          <LiveCallMarker call={liveOf?.(p)} />
        </Inline>
      ),
    },
    {
      // The key only: the repository path made this the widest column. The
      // path stays one hover away here and is the Repository button on the
      // detail page.
      key: 'key', header: 'Key',
      render: (p) => (
        <T size="xs" className="font-mono text-text-tertiary" title={p.repoFullName ?? undefined}>
          {deriveProjectKey(p.id, p.name)}
        </T>
      ),
    },
    {
      key: 'priority', header: 'Priority', width: '96px',
      render: (p) => (p.priority
        ? <Chip tone={PRIORITY_TONE[p.priority] ?? 'neutral'} size="xs" uppercase>{p.priority}</Chip>
        : <T size="xs" className="text-text-tertiary">—</T>),
    },
    {
      key: 'status', header: 'Status', sortable: true, width: '120px',
      compare: (a, b) => String(a.status ?? '').localeCompare(String(b.status ?? '')),
      render: (p) => <ProjectStatusChip status={p.status} />,
    },
    {
      key: 'updated', header: 'Updated', numeric: true,
      render: (p) => (
        <StatusDot
          size="xs"
          color={freshnessColor(p.lastActivityAt)}
          label={<T size="xs" className="text-text-tertiary whitespace-nowrap">{relativeTime(p.lastActivityAt ?? p.createdAt)}</T>}
        />
      ),
    },
    {
      // The API carries identified people; names alone cannot select a portrait.
      key: 'team', header: 'Team',
      render: (p) => {
        const team = p.team?.map(person => ({ name: person.name, src: person.avatarUrl ?? undefined }))
          ?? [p.ownerName, ...(p.smeNames ?? [])].filter((name): name is string => !!name).map(name => ({ name }));
        return team.length > 0
          ? <AvatarGroup items={team} size={20} maxVisible={4} />
          : <T size="xs" className="text-text-tertiary">—</T>;
      },
    },
    // No "Active" column: the explorer rail beside this table already reads
    // "Nora DaSilva · 2 agents" / "· Idle" for every row.
    {
      key: 'progress', header: 'Progress', sortable: true,
      compare: (a, b) => (pointsFraction(a) ?? -1) - (pointsFraction(b) ?? -1),
      render: (p) => pointsFraction(p) != null ? (
        <ProgressBar
          value={p.pointsDone ?? 0}
          max={Math.max(p.pointsTotal ?? 0, 1)}
          size="sm"
          showRatio={false}
          className="min-w-[88px]"
          label={<T size="xs" className="text-text-tertiary whitespace-nowrap">{p.pointsDone}/{p.pointsTotal} pts</T>}
        />
      ) : (
        <T size="xs" className="text-text-tertiary">—</T>
      ),
    },
    {
      key: 'agentSpendUsd', header: 'Spend (MTD)', numeric: true, sortable: true, className: 'text-left',
      compare: (a, b) => (a.agentSpendUsd ?? 0) - (b.agentSpendUsd ?? 0),
      render: (p) => {
        // Below the budgets read tier the server withheld the figures: a lock, never a zero.
        const spend = p.agentSpendUsd ?? 0;
        const burn = allocationFraction(p);
        // Labels scan from the left; amounts share a right edge. Column classes
        // affect both th and td, so align the value within the existing cell.
        return (
          <Inline justify="end" data-testid="initiative-spend-value">
            {p.budgetAccess ? (
              <LockedFigure lock={p.budgetAccess} testId="spend-locked" />
            ) : spend <= 0 && p.allocatedUsd == null ? (
              // W-13 (WP-19): only an initiative with no budget and no spend is a dash; a budget with nothing spent
              // yet reads "$0.00 of $20.00", so the row agrees with the allocated total in the header.
              <T size="xs" tone="tertiary">—</T>
            ) : (
              <T
                className={`text-xs font-semibold tabular-nums whitespace-nowrap ${burn != null && burn > 1 ? 'text-danger' : 'text-text-secondary'}`}
                title={SPEND_TITLE}
              >
                {p.allocatedUsd != null ? `${usd(spend)} of ${usd(p.allocatedUsd)}` : usd(spend)}
              </T>
            )}
          </Inline>
        );
      },
    },
  ];

  return (
    <DataTable<ProjectSummary>
      data={projects}
      columns={columns}
      keyField={(p) => p.id}
      onRowClick={onOpen}
      pageSize={25}
      emptyMessage="No initiatives"
    />
  );
}

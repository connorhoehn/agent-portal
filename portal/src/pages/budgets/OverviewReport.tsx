// Budgets › Overview: one picture of the month's money (GET /api/money/picture).
// The bots' reserved floor first, as its own band, then the discretionary
// remainder, then every initiative and person budget inside it: spent, held,
// left and when it runs out at this rate. A row at the 80 % mark or running out
// before the month ends carries its next step (add the shortfall, open the bot
// that is burning it); requests for more wait under it with Approve and Decline;
// every change made this month is listed with who made it and the words it came from.
import { useMemo, useState } from 'react';
import {
  Button, Card, CardHeader, Chip, CollectionToolbar, DataTable, type DataTableColumn, EmptyState, Inline, Link,
  LoadingState, ProgressBar, Stack, StatStrip, StatusPill, T,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { CollectionCommandHost, type CollectionCommandAdapter } from '../../components/collections/CollectionCommandHost';
import { forecastLine, money, proposeOperations, shortDate, withMoneyActions, type MoneyBand, type MoneyPicture, type MoneyRequest } from './moneyPlan';
import { useInlineProposal } from './InlineProposal';

const KIND_LABEL: Record<MoneyBand['kind'], string> = { floor: 'Floor', discretionary: 'Remainder', initiative: 'Initiative', person: 'Person' };
type Show = 'all' | 'initiative' | 'person' | 'watch';

function stateTone(state: MoneyBand['forecast']['state']): 'danger' | 'warning' | 'success' | 'neutral' {
  return state === 'over' ? 'danger' : state === 'watch' ? 'warning' : state === 'ok' ? 'success' : 'neutral';
}

export function OverviewReport({ canManage }: { canManage: boolean }) {
  const { data, error, refresh } = useFetch<MoneyPicture>('/api/money/picture', 30_000);
  const [show, setShow] = useState<Show>('all');
  const [query, setQuery] = useState('');
  const inline = useInlineProposal();

  const bands = useMemo(() => (data ? [data.floor, data.discretionary, ...data.initiatives, ...data.people] : []), [data]);
  const shown = bands.filter((b) => (show === 'all' || (show === 'watch' ? b.forecast.state === 'watch' || b.forecast.state === 'over' : b.kind === show))
    && (!query.trim() || b.name.toLowerCase().includes(query.trim().toLowerCase())));

  const addShortfall = (b: MoneyBand) => {
    const amount = Math.max(1, Math.ceil(b.forecast.shortfallUsd || (b.allocatedUsd ?? 0) * 0.2));
    const op = b.kind === 'floor'
      ? { action: 'plan.floor', args: { amountUsd: (b.allocatedUsd ?? 0) + amount, said: `raise the bots' floor by ${amount} from the warning` } }
      : { action: `${b.kind}.adjust`, args: { id: b.id, name: b.name, deltaUsd: amount, said: `add ${amount} to ${b.name} from the warning` } };
    inline.open(proposeOperations([op], refresh));
  };

  const columns: DataTableColumn<MoneyBand>[] = [
    {
      key: 'name', header: 'Budget',
      render: (b) => (
        <Inline gap="sm" align="center" wrap={false} className="min-w-0">
          <Chip size="xs" tone={b.kind === 'floor' ? 'info' : b.kind === 'discretionary' ? 'accent' : 'neutral'}>{KIND_LABEL[b.kind]}</Chip>
          {b.href ? <Link href={b.href} className="truncate">{b.name}</Link> : <T className="truncate">{b.name}</T>}
          {b.allocatedUsd == null && b.spentUsd > 0 && <Chip size="xs" tone="warning" title="Spending with no budget">no budget</Chip>}
        </Inline>
      ),
    },
    { key: 'allocated', header: 'Budget', numeric: true, render: (b) => <T tabular tone={b.allocatedUsd == null ? 'tertiary' : undefined}>{money(b.allocatedUsd)}</T> },
    { key: 'spent', header: 'Spent', numeric: true, sortable: true, compare: (a, b) => a.spentUsd - b.spentUsd, render: (b) => <T tabular>{money(b.spentUsd)}</T> },
    { key: 'held', header: 'Held', numeric: true, priority: 3, render: (b) => <T tabular tone={b.heldUsd ? undefined : 'tertiary'} title="Reserved by runs still in flight">{b.heldUsd ? money(b.heldUsd) : '—'}</T> },
    { key: 'left', header: 'Left', numeric: true, render: (b) => <T tabular tone={b.leftUsd != null && b.leftUsd <= 0 ? 'danger' : b.leftUsd == null ? 'tertiary' : undefined}>{money(b.leftUsd)}</T> },
    {
      key: 'used', header: 'Used', sortable: true, compare: (a, b) => (a.usedPercent ?? -1) - (b.usedPercent ?? -1),
      render: (b) => (b.usedPercent == null ? <T tone="tertiary">—</T> : (
        <ProgressBar value={Math.min(100, b.usedPercent)} max={100} size="sm" label={`${b.usedPercent}%`} />
      )),
    },
    {
      key: 'forecast', header: 'At this rate', priority: 2,
      render: (b) => <StatusPill size="sm" variant="text" tone={stateTone(b.forecast.state)} label={data ? forecastLine(b.forecast, data.periodEnd) : ''} />,
    },
    {
      key: 'next', header: 'Next step',
      render: (b) => {
        if (!canManage || (b.forecast.state !== 'watch' && b.forecast.state !== 'over') || b.kind === 'discretionary') return <T tone="tertiary">—</T>;
        const amount = Math.max(1, Math.ceil(b.forecast.shortfallUsd || (b.allocatedUsd ?? 0) * 0.2));
        return (
          <Inline gap="xs" wrap={false}>
            <Button size="sm" variant="secondary" onClick={() => addShortfall(b)} data-testid={`money-add-${b.id}`}>Add ${amount}</Button>
            {b.kind === 'floor' && <Link href="/admin/bots">Pause a bot</Link>}
            {b.kind === 'initiative' && b.href && <Link href={`/admin/budgets?initiative=${encodeURIComponent(b.id)}`}>See what burns it</Link>}
          </Inline>
        );
      },
    },
  ];

  if (error && !data) return <UnavailableNotice error={error} what="the money picture" source="Budgets and the spend ledger" onRetry={refresh} />;
  if (!data) return <LoadingState label="Loading the month's money…" />;

  const pending = data.requests.filter((r) => r.status === 'pending');
  const base: CollectionCommandAdapter = {
    id: 'money-overview', label: 'Money', examples: ['show people', 'show initiatives'], placeholder: 'Search budgets…', does: 'commands',
    scopeNote: 'Search the budgets.',
    execute(text) {
      const t = text.trim().toLowerCase();
      if (/^show (people|persons)/.test(t)) { setShow('person'); return { message: 'Showing people.' }; }
      if (/^show initiatives/.test(t)) { setShow('initiative'); return { message: 'Showing initiatives.' }; }
      setQuery(text.trim());
      return { message: `Searching for "${text.trim()}".` };
    },
  };

  return (
    <Stack gap="md" className="min-w-0">
      <StatStrip
        aria-label="The month's money"
        variant="line"
        items={[
          { label: `${data.periodLabel} total`, value: money(data.totalUsd), title: data.plan.totalSource === 'set' ? `Set by ${data.plan.setByName ?? 'a budget holder'}` : 'No total set: the allocations plus the floor stand in. Say "the budget this month is …" to set it.' },
          { label: 'bots\' floor', value: money(data.floor.allocatedUsd), title: 'Reserved first for the necessary bots (maintenance and cron), whatever else is spent' },
          { label: 'spent', value: money(data.spentUsd) },
          { label: 'held', value: money(data.heldUsd), title: 'Reserved by runs, calls and jobs still in flight' },
          { label: 'left', value: money(data.leftUsd), ...(data.leftUsd < 0 ? { tone: 'danger' as const } : {}) },
          { label: 'not yet allocated', value: money(data.unallocatedUsd), ...(data.unallocatedUsd < 0 ? { tone: 'danger' as const, title: 'The initiatives are allocated more than the remainder holds' } : { title: 'Discretionary money no initiative holds yet: what new work can be weighed against' }) },
          { label: 'days left', value: String(Math.ceil(data.daysLeft)) },
        ]}
      />
      {inline.node}
      <CollectionToolbar
        label="Budget filters"
        search={{ value: query, onChange: setQuery, placeholder: 'Search budgets', 'aria-label': 'Search budgets' }}
        filters={[{
          id: 'show', label: 'Show', value: show, emptyValue: 'all',
          options: [{ value: 'all', label: 'Everything' }, { value: 'initiative', label: 'Initiatives' }, { value: 'person', label: 'People' }, { value: 'watch', label: 'Needs a look' }],
          onChange: (v: string) => setShow(v as Show),
        }]}
        summary={`${shown.length} of ${bands.length} budgets`}
        onRefresh={refresh}
      />
      <Card padding="none" className="overflow-x-auto">
        <DataTable data-testid="money-bands-table" frameless narrow responsiveColumns data={shown} columns={columns} keyField={(b) => `${b.kind}:${b.id}`}
          emptyMessage="No budget matches." />
      </Card>
      <RequestsCard requests={data.requests} canManage={canManage} refresh={refresh} open={inline.open} pendingCount={pending.length} />
      <Card padding="none" className="overflow-x-auto">
        <CardHeader inset title="Changes this month" subtitle="Every allocation change, who made it and the words it came from." />
        {data.changes.length === 0 ? <EmptyState title="No changes yet this month" description="Say how the month's money should go in the input below." /> : (
          <DataTable data-testid="money-changes-table" frameless narrow responsiveColumns data={data.changes} keyField={(c) => c.id}
            columns={[
              { key: 'at', header: 'When', render: (c) => <T tabular>{shortDate(c.at)}</T> },
              { key: 'who', header: 'Who', render: (c) => <T>{c.actorName ?? 'Someone'}</T> },
              { key: 'what', header: 'Budget', render: (c) => <T>{c.subjectName ?? c.subjectKind}</T> },
              { key: 'change', header: 'Change', numeric: true, render: (c) => <T tabular>{c.fromUsd == null && c.toUsd == null ? '—' : `${money(c.fromUsd)} → ${money(c.toUsd)}`}</T> },
              { key: 'said', header: 'Said', priority: 2, render: (c) => <T tone="secondary" className="truncate">{c.said ? `“${c.said}”` : '—'}</T> },
            ]} />
        )}
      </Card>
      <CollectionCommandHost adapter={withMoneyActions(base, refresh, canManage ? 'owner' : 'person')} />
    </Stack>
  );
}

function RequestsCard({ requests, canManage, refresh, open, pendingCount }: {
  requests: MoneyRequest[]; canManage: boolean; refresh: () => void; open: (p: ReturnType<typeof proposeOperations>) => void; pendingCount: number;
}) {
  const decide = (r: MoneyRequest, decision: 'approved' | 'declined') =>
    open(proposeOperations([{ action: 'request.decide', args: { requestId: r.id, decision, name: r.requesterName } }], refresh));
  return (
    <Card padding="none" className="overflow-x-auto">
      <CardHeader inset title="Requests for more" subtitle="People asking for more this month; the decision and its reason go back to them."
        action={<T size="xs" tone="tertiary" tabular>{pendingCount} waiting</T>} />
      {requests.length === 0 ? <EmptyState title="No requests this month" description="Anyone can ask for more from My spend." /> : (
        <DataTable data-testid="money-requests-table" frameless narrow responsiveColumns data={requests} keyField={(r) => r.id}
          columns={[
            { key: 'who', header: 'Who', render: (r) => <T>{r.requesterName ?? 'Someone'}</T> },
            { key: 'amount', header: 'Amount', numeric: true, render: (r) => <T tabular>{money(r.amountUsd)}</T> },
            { key: 'for', header: 'For', render: (r) => (r.forHref ? <Link href={r.forHref}>{r.forLabel ?? 'Open'}</Link> : <T tone={r.forLabel ? undefined : 'tertiary'}>{r.forLabel ?? '—'}</T>) },
            { key: 'why', header: 'Why', priority: 2, render: (r) => <T tone="secondary" className="truncate" title={r.reason}>{r.reason}</T> },
            {
              key: 'status', header: 'Decision',
              render: (r) => (r.status === 'pending' && canManage ? (
                <Inline gap="xs" wrap={false}>
                  <Button size="sm" variant="secondary" onClick={() => decide(r, 'approved')} data-testid={`money-approve-${r.id}`}>Approve</Button>
                  <Button size="sm" variant="ghost" onClick={() => decide(r, 'declined')} data-testid={`money-decline-${r.id}`}>Decline</Button>
                </Inline>
              ) : (
                <T tone={r.status === 'declined' ? 'danger' : r.status === 'approved' ? undefined : 'secondary'} title={r.decisionReason ?? undefined}>
                  {r.status === 'pending' ? 'Waiting' : `${r.status === 'approved' ? 'Approved' : r.status === 'declined' ? 'Declined' : 'Withdrawn'}${r.decidedByName ? ` by ${r.decidedByName}` : ''}${r.decisionReason ? `: ${r.decisionReason}` : ''}`}
                </T>
              )),
            },
          ]} />
      )}
    </Card>
  );
}

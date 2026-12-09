// Budgets › Fund: the discretionary remainder weighed against work
// (GET /api/money/fund). One queue across every initiative, ranked by priority
// then by what an item is estimated to cost (its own forecast, its $/point
// estimate, or its initiative's cost per run this month), funded greedily from
// what the remainder still holds; and each initiative's cost so far by what it
// was (runs, calls, machines) against its remaining work.
import { useState } from 'react';
import {
  Card, CardHeader, Chip, CollectionToolbar, DataTable, Link, LoadingState, Stack, StatStrip, T,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { money, type FundView } from './moneyPlan';

const BASIS: Record<string, string> = { forecast: 'its forecast', estimate: 'its $/point estimate', history: 'cost per run here this month' };

export function FundReport() {
  const { data, error, refresh } = useFetch<FundView>('/api/money/fund', 60_000);
  const [show, setShow] = useState<'all' | 'fits' | 'not'>('all');
  if (error && !data) return <UnavailableNotice error={error} what="what the remainder can fund" source="Budgets, work items and the spend ledger" onRetry={refresh} />;
  if (!data) return <LoadingState label="Weighing the remainder against open work…" />;
  const rows = data.rows.filter((r) => show === 'all' || (show === 'fits' ? r.fits === true : r.fits !== true));
  return (
    <Stack gap="md" className="min-w-0">
      <StatStrip aria-label="What the remainder can fund" variant="line" items={[
        { label: `discretionary left · ${data.periodLabel}`, value: money(data.discretionaryLeftUsd) },
        { label: 'fundable now', value: `${data.fundedCount} of ${data.rows.length} items` },
        { label: 'they would take', value: money(data.fundedUsd) },
      ]} />
      <CollectionToolbar label="Fund filters" filters={[{
        id: 'show', label: 'Show', value: show, emptyValue: 'all',
        options: [{ value: 'all', label: 'Every open item' }, { value: 'fits', label: 'Fundable' }, { value: 'not', label: 'Not fundable' }],
        onChange: (v: string) => setShow(v as typeof show),
      }]} summary={`${rows.length} of ${data.rows.length} items`} onRefresh={refresh} />
      <Card padding="none" className="overflow-x-auto">
        <DataTable data-testid="money-fund-table" frameless narrow responsiveColumns data={rows} keyField={(r) => r.itemId} emptyMessage="No open work items carry an estimate."
          columns={[
            { key: 'rank', header: '#', numeric: true, render: (r) => <T tabular>{r.rank}</T> },
            { key: 'item', header: 'Work item', render: (r) => <Link href={r.href} className="truncate">{r.key ? `${r.key} · ` : ''}{r.title}</Link> },
            { key: 'initiative', header: 'Initiative', priority: 2, render: (r) => <T className="truncate">{r.initiativeName}</T> },
            { key: 'priority', header: 'Priority', render: (r) => <Chip size="xs" tone={r.priority === 'critical' ? 'danger' : r.priority === 'high' ? 'warning' : 'neutral'}>{r.priority}</Chip> },
            { key: 'estimate', header: 'Estimate', numeric: true, render: (r) => <T tabular title={r.basis ? `From ${BASIS[r.basis] ?? r.basis}` : 'No estimate yet'}>{money(r.estimateUsd)}</T> },
            { key: 'fits', header: 'This month', render: (r) => (r.fits == null ? <T tone="tertiary">No estimate</T>
              : r.fits ? <Chip size="xs" tone="success">Fundable</Chip> : <Chip size="xs" tone="warning" title={`${money(r.aheadUsd)} is taken by the items above it`}>Not this month</Chip>) },
          ]} />
      </Card>
      <Card padding="none" className="overflow-x-auto">
        <CardHeader inset title="Initiatives: cost so far and remaining work" subtitle="This month's spend by what it was, the open work's estimate, and whether the remainder still covers it." />
        <DataTable data-testid="money-fund-initiatives" frameless narrow responsiveColumns data={data.initiatives} keyField={(i) => i.id}
          columns={[
            { key: 'name', header: 'Initiative', render: (i) => <Link href={i.href}>{i.name}</Link> },
            { key: 'spent', header: 'Spent', numeric: true, render: (i) => <T tabular>{money(i.spentUsd)}</T> },
            { key: 'what', header: 'On', priority: 2, render: (i) => <T tone="secondary" className="truncate">{i.bySource.length ? i.bySource.map((s) => `${s.kind} ${money(s.usd)}`).join(' · ') : '—'}</T> },
            { key: 'perRun', header: 'Per run', numeric: true, priority: 3, render: (i) => <T tabular tone={i.perRunUsd == null ? 'tertiary' : undefined}>{money(i.perRunUsd)}</T> },
            { key: 'open', header: 'Open items', numeric: true, render: (i) => <T tabular>{i.openItems}</T> },
            { key: 'remaining', header: 'Remaining work', numeric: true, render: (i) => <T tabular>{money(i.remainingEstimateUsd)}</T> },
            { key: 'affordable', header: 'Covered', render: (i) => (i.affordable == null ? <T tone="tertiary">—</T>
              : i.affordable ? <Chip size="xs" tone="success">Yes</Chip> : <Chip size="xs" tone="warning">Not in full</Chip>) },
          ]} />
      </Card>
    </Stack>
  );
}

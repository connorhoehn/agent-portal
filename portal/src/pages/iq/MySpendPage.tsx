// My spend (/iq/my-spend): a person's own budget this month (GET /api/money/mine)
// — spent, held, left, when it runs out at this rate — and everything that drew
// on it, each with a link to its run, call, job or machine. At the 80 % mark or
// when it will run out before the month ends, the warning carries the act: ask
// for the shortfall in one click, or say it in the input ("I need 20 more for
// the cutover run"); requests and the owner's answers are listed below.
import {
  Button, Card, CardHeader, CollectionToolbar, DataTable, EmptyState, Inline, Link, LoadingState, Stack, StatStrip, T, Banner,
} from '@connorhoehn/ui-components/shared';
import { useState } from 'react';
import { useFetch } from '../../hooks/useFetch';
import { CollectionCommandPage } from '../../components/collections/CollectionCommandPage';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { CollectionCommandHost, type CollectionCommandAdapter } from '../../components/collections/CollectionCommandHost';
import { forecastLine, money, proposeOperations, shortDate, withMoneyActions, type MyMoney } from '../budgets/moneyPlan';
import { useInlineProposal } from '../budgets/InlineProposal';

export default function MySpendPage() {
  const { data, error, refresh } = useFetch<MyMoney>('/api/money/mine', 30_000);
  const [query, setQuery] = useState('');
  const inline = useInlineProposal();
  const base: CollectionCommandAdapter = {
    id: 'my-spend', label: 'My spend', examples: ['machine', 'Auth Migration'], placeholder: 'Search what drew on your budget…', does: 'commands',
    scopeNote: 'Search what drew on your budget.',
    execute(text) { setQuery(text.trim()); return { message: `Searching for "${text.trim()}".` }; },
  };
  const body = (() => {
    if (error && !data) return <UnavailableNotice error={error} what="your spend" source="The spend ledger" onRetry={refresh} />;
    if (!data) return <LoadingState label="Loading your spend…" />;
    const b = data.budget;
    const warn = b.forecast.state === 'watch' || b.forecast.state === 'over';
    const ask = Math.max(1, Math.ceil(b.forecast.shortfallUsd || (b.allocatedUsd ?? 0) * 0.2));
    const draws = data.draws.filter((d) => !query || [d.what, d.kind, d.initiativeName ?? ''].some((v) => v.toLowerCase().includes(query.toLowerCase())));
    return (
      <Stack gap="md" className="min-w-0">
        <StatStrip aria-label="Your budget" variant="line" items={[
          { label: `budget · ${data.periodLabel}`, value: data.hasBudget ? money(b.allocatedUsd) : 'none set', ...(b.setByName ? { title: `Set by ${b.setByName}` } : {}) },
          { label: 'spent', value: money(b.spentUsd) },
          { label: 'held', value: money(b.heldUsd), title: 'Reserved by your runs still in flight' },
          { label: 'left', value: money(b.leftUsd), ...(b.leftUsd != null && b.leftUsd <= 0 ? { tone: 'danger' as const } : {}) },
          { label: 'at this rate', value: forecastLine(b.forecast, data.periodEnd) },
        ]} />
        {warn && (
          <Banner variant="warning" title={b.forecast.state === 'over' ? 'Your budget is spent' : `${b.usedPercent ?? 0}% of your budget is used`}
            action={
              <Inline gap="xs">
                <Button size="sm" variant="primary" data-testid="money-ask-shortfall"
                  onClick={() => inline.open(proposeOperations([{ action: 'request.create', args: { amountUsd: ask, reason: `At ${money(b.forecast.burnPerDay)} a day my budget runs out before ${shortDate(data.periodEnd)}; ${money(ask)} would see the month out.`, forPhrase: 'the rest of the month' } }], refresh))}>
                  Ask for ${ask} more
                </Button>
                <Link href="/admin/bots">Pause a bot of mine</Link>
              </Inline>
            }>
            {forecastLine(b.forecast, data.periodEnd)}. Runs and machine tasks past your budget stop and ask first.
          </Banner>
        )}
        {inline.node}
        <CollectionToolbar label="Spend filters" search={{ value: query, onChange: setQuery, placeholder: 'Search what drew on it', 'aria-label': 'Search your spend' }}
          summary={`${draws.length} of ${data.drawCount} this month${data.bySource.length ? ` · ${data.bySource.map((s) => `${s.kind} ${money(s.usd)}`).join(' · ')}` : ''}`} onRefresh={refresh} />
        <Card padding="none" className="overflow-x-auto">
          <DataTable data-testid="my-spend-draws" frameless narrow responsiveColumns data={draws} keyField={(d) => `${d.at}:${d.what}`}
            emptyMessage="Nothing drew on your budget this month."
            columns={[
              { key: 'at', header: 'When', render: (d) => <T tabular>{shortDate(d.at)}</T> },
              { key: 'what', header: 'What', render: (d) => (d.href ? <Link href={d.href} className="truncate">{d.what}</Link> : <T className="truncate">{d.what}</T>) },
              { key: 'kind', header: 'Kind', render: (d) => <T tone="secondary">{d.kind}</T> },
              { key: 'initiative', header: 'Initiative', priority: 2, render: (d) => <T tone={d.initiativeName ? undefined : 'tertiary'}>{d.initiativeName ?? '—'}</T> },
              { key: 'model', header: 'Model', priority: 3, render: (d) => <T tone="tertiary">{d.model ?? '—'}</T> },
              { key: 'cost', header: 'Cost', numeric: true, render: (d) => <T tabular tone={d.costUsd == null ? 'danger' : undefined} title={d.costBasis === 'estimated' ? 'Priced from the model table' : d.costUsd == null ? 'The cost was never recorded' : 'Reported by the provider'}>{d.costUsd == null ? 'unknown' : money(d.costUsd)}</T> },
            ]} />
        </Card>
        <Card padding="none" className="overflow-x-auto">
          <CardHeader inset title="Your requests" subtitle="What you asked for this month and what your budget holder said." />
          {data.requests.length === 0 ? <EmptyState title="No requests this month" description='Say "I need 20 more for …" in the input below.' /> : (
            <DataTable data-testid="my-spend-requests" frameless narrow responsiveColumns data={data.requests} keyField={(r) => r.id}
              columns={[
                { key: 'when', header: 'Asked', render: (r) => <T tabular>{shortDate(r.createdAt)}</T> },
                { key: 'amount', header: 'Amount', numeric: true, render: (r) => <T tabular>{money(r.amountUsd)}</T> },
                { key: 'why', header: 'Why', render: (r) => <T tone="secondary" className="truncate" title={r.reason}>{r.reason}</T> },
                { key: 'answer', header: 'Answer', render: (r) => <T tone={r.status === 'declined' ? 'danger' : undefined}>{r.status === 'pending' ? 'Waiting' : `${r.status === 'approved' ? 'Approved' : 'Declined'}${r.decidedByName ? ` by ${r.decidedByName}` : ''}${r.decisionReason ? `: ${r.decisionReason}` : ''}`}</T> },
              ]} />
          )}
        </Card>
      </Stack>
    );
  })();
  return (
    <CollectionCommandPage data-testid="iq-my-spend" title="My spend" description="Your own agent budget this month and everything that drew on it." gutter="page">
      {body}
      <CollectionCommandHost adapter={withMoneyActions(base, refresh, 'person')} />
    </CollectionCommandPage>
  );
}

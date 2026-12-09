// The opening's Health tab (candidates lane, 8 December): one table-first view of how the loop is going. Stages first
// (who is where, for how long, where people leave), then the panel's load, then the money for a reader who may see it.
// Everything is the server's (lib/interviews/health.ts); this page only lays it out.

import { DataTable, InlineAlert, MetaLine, Stack, T, type DataTableColumn } from '@connorhoehn/ui-components/shared';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { plural } from '../../lib/plural';
import { costRows, daysLabel, openingHealthPath, type OpeningHealth, type PanelLoad, type StageHealth } from '../../lib/interviewsHealth';
import { Dash, PersonCell, StageChip } from './interviewsCells';

const STAGE_COLUMNS: DataTableColumn<StageHealth>[] = [
  { key: 'stage', header: 'Stage', width: '160px', render: (s) => <StageChip stage={s.stage} /> },
  { key: 'now', header: 'Now', numeric: true, width: '88px', render: (s) => <T size="sm">{s.now}</T> },
  { key: 'median', header: 'Typical wait', width: '140px', render: (s) => (s.medianDays == null ? <Dash /> : <T size="sm">{daysLabel(s.medianDays)}</T>) },
  { key: 'longest', header: 'Waiting longest', render: (s) => (s.longest ? <T size="sm">{`${s.longest.name}, ${daysLabel(s.longest.days)}`}</T> : <Dash />) },
  { key: 'reached', header: 'Reached it', numeric: true, width: '112px', render: (s) => <T size="sm">{s.reached}</T> },
  { key: 'dropped', header: 'Left from here', numeric: true, width: '128px', render: (s) => (s.droppedFrom ? <T size="sm">{s.droppedFrom}</T> : <Dash />) },
];

const PANEL_COLUMNS: DataTableColumn<PanelLoad>[] = [
  { key: 'person', header: 'Interviewer', render: (p) => <PersonCell id={p.person.id} name={p.person.name} /> },
  { key: 'led', header: 'Led', numeric: true, width: '80px', render: (p) => <T size="sm">{p.led}</T> },
  { key: 'sat', header: 'On the panel', numeric: true, width: '120px', render: (p) => <T size="sm">{p.satOn}</T> },
  { key: 'upcoming', header: 'Still to run', numeric: true, width: '112px', render: (p) => <T size="sm">{p.upcoming}</T> },
  {
    key: 'owed', header: 'Scorecards owed', width: '176px',
    render: (p) => (p.scorecardsOwed ? <T size="sm" tone={p.scorecardsLate ? 'danger' : undefined}>{p.scorecardsLate ? `${p.scorecardsOwed}, ${p.scorecardsLate} late` : String(p.scorecardsOwed)}</T> : <Dash />),
  },
];

type CostRow = ReturnType<typeof costRows>[number];
const COST_COLUMNS: DataTableColumn<CostRow>[] = [
  { key: 'label', header: 'Spent on', width: '160px', render: (r) => <T size="sm" weight={r.id === 'total' ? 'medium' : undefined}>{r.label}</T> },
  { key: 'amount', header: 'Amount', numeric: true, width: '112px', render: (r) => <T size="sm" weight={r.id === 'total' ? 'medium' : undefined}>{r.amount}</T> },
  { key: 'note', header: 'What it covers', render: (r) => <T size="sm" tone="secondary">{r.note}</T> },
];

export function OpeningHealthView({ openingId }: { openingId: string }) {
  const { data, error, refresh } = useFetch<{ health: OpeningHealth }>(openingHealthPath(openingId));
  const h = data?.health ?? null;
  if (error && !h) return <UnavailableNotice error={error} what="this opening's health" source="Read from the interviews tenant" onRetry={refresh} />;
  if (!h) return <T size="sm" tone="tertiary">Reading the opening's health…</T>;
  return (
    <Stack gap="md" className="pb-6" data-testid="interviews-opening-health">
      <MetaLine size="sm" items={[plural(h.candidates, 'candidate'), `${h.active} still in the loop`, h.hired ? `${h.hired} hired` : 'nobody hired yet']} />
      {h.flags.map((f) => <InlineAlert key={f} tone="warning" data-testid="interviews-opening-health-flag">{f}</InlineAlert>)}
      <DataTable narrow aria-label="Time in stage" data={h.stages} columns={STAGE_COLUMNS} keyField={(s) => s.stage} data-testid="interviews-opening-health-stages" />
      <T size="sm" weight="medium">Panel load</T>
      <DataTable narrow aria-label="Panel load" data={h.panel} columns={PANEL_COLUMNS} keyField={(p) => p.person.id}
        data-testid="interviews-opening-health-panel" emptyMessage="Nobody is seated on this opening's rounds yet." />
      {h.cost && (
        <>
          <T size="sm" weight="medium">Cost so far</T>
          <DataTable narrow aria-label="Cost so far" data={costRows(h.cost)} columns={COST_COLUMNS} keyField={(r) => r.id} data-testid="interviews-opening-health-cost" />
        </>
      )}
    </Stack>
  );
}

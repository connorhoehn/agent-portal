// /pipelines/definitions — what can run.
// Every bot, assessment command, runbook
// and agent is one definition, derived from what exists and read from
// GET /api/pipelines/definitions; a row opens the definition as a page,
// `/pipelines/definitions/:definitionId` (`definitionHref`), the catalog as
// the list rail beside it (steps, triggers, source, recent runs, and Dry-run
// for a runbook). A legacy `?open=<id>` link redirects there.
//
// Table-first: one compact filter row, then the DataTable above the fold.

import { ofTotal, plural } from '../../lib/plural';
import {
  CollectionToolbar,
  Stack,
  Banner,
  Chip,
  DataTable,
  Inline,
  T,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { CollectionRecordFrame } from '../../components/collections/CollectionRecordFrame';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { CollectionCommandPage } from '../../components/collections/CollectionCommandPage';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { pipelineCollectionAdapter } from './pipelineCollectionCommands';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { PipelineRunStatusChip } from '../../components/runs/PipelineRunParts';
import { useFetch } from '../../hooks/useFetch';
import {
  DEFINITION_KIND_OPTIONS,
  definitionHref,
  matchesDefinition,
  triggerSummary,
  type DefinitionsResponse,
  type PipelineDefinition,
} from '../../lib/pipelineDefinitions';
import { contextTenantLabel, kindLabel } from '../../lib/pipelineRuns';
import { relativeTime } from '../../lib/relativeTime';
import { DefinitionDiscussion, DefinitionRecord } from './DefinitionRecord';
import { useWorkflowAuthoring } from './workflowAuthoring';
import { useCapabilities } from '../../lib/capabilities';

const COLUMNS: DataTableColumn<PipelineDefinition>[] = [
  {
    key: 'title', header: 'Definition', sortable: true, compare: (a, b) => a.title.localeCompare(b.title),
    render: (d) => <T size="sm" title={d.title} className="block max-w-[12rem] truncate">{d.title}</T>,
  },
  {
    key: 'state', header: 'State', width: '96px',
    render: (d) => (d.enabled ? <Chip tone="success" size="xs">active</Chip> : <Chip tone="neutral" size="xs">{d.orphaned ? 'orphaned' : 'inactive'}</Chip>),
  },
  // Kind and who it acts for share a cell, and the approver is on the record, so the list fits at 1280 (ledger PL-3, PA-15).
  { key: 'kind', header: 'Kind', render: (d) => <Inline gap="xs" align="center" wrap={false}><T size="sm">{kindLabel(d.kind)}</T><Chip tone="neutral" size="xs" title="Acts for">{contextTenantLabel(d.contextTenant)}</Chip></Inline> },
  // Fits at 1280 with the rail open (ledger PL-3, audit PA-15): long cells truncate with the full text as the tooltip,
  // the last run's state and time share one column, and the version is on the record, not the list.
  { key: 'owner', header: 'Owner', render: (d) => { const o = d.ownerName ?? d.owner; return o ? <T size="sm" title={o} className="block max-w-[7rem] truncate">{o}</T> : <T size="xs" tone="tertiary">—</T>; } },
  { key: 'triggers', header: 'Triggers', render: (d) => { const t = triggerSummary(d.triggers); return <T size="sm" title={t} className="block max-w-[7rem] truncate">{t}</T>; } },
  { key: 'runCount', header: 'Runs', numeric: true, sortable: true, compare: (a, b) => a.runCount - b.runCount, render: (d) => d.runCount },
  {
    key: 'lastRun', header: 'Last run', sortable: true,
    compare: (a, b) => (a.lastRun?.startedAt ?? '').localeCompare(b.lastRun?.startedAt ?? ''),
    render: (d) => (d.lastRun
      ? <Inline gap="xs" align="center" wrap={false}><PipelineRunStatusChip status={d.lastRun.status} />{d.lastRun.startedAt && <T size="xs" tone="secondary">{relativeTime(d.lastRun.startedAt)}</T>}</Inline>
      : '—'),
  },
];

export default function DefinitionsPage() {
  const [params] = useSearchParams();
  const legacyOpen = params.get('open');
  const { definitionId } = useParams<{ definitionId?: string }>();
  const openId = definitionId ?? null;
  const navigate = useNavigate();
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState('');
  const { data, error, isLoading, refresh } = useFetch<DefinitionsResponse>(
    `/api/pipelines/definitions${kind ? `?kind=${encodeURIComponent(kind)}` : ''}`, 60_000,
  );
  const all = data?.definitions ?? [];
  const rows = all.filter((d) => matchesDefinition(d, query));
  const adapter = pipelineCollectionAdapter('definitions', { setQuery, setFilter: setKind, refresh,
    scopeNote: 'Search the catalog by name, owner or kind. Commands never run or change a definition.' });

  const open = (id: string) => navigate(definitionHref(id));
  // PL-2: an author writes a workflow from this composer, and changes an open one the same way.
  const { can, ready } = useCapabilities();
  const [recordVersion, setRecordVersion] = useState(0);
  const openDef = all.find((d) => d.id === openId);
  const authoring = useWorkflowAuthoring({
    base: adapter, canAuthor: ready && can('AuthorDefinition'),
    definitionId: openDef?.kind === 'runbook' ? openDef.id : null, title: openDef?.title ?? '',
    onApplied: (id) => { refresh(); setRecordVersion((v) => v + 1); if (id !== openId) open(id); },
  });
  useCrumbLabel(openId ?? undefined, all.find((d) => d.id === openId)?.title ?? null);

  if (legacyOpen && !openId) return <Navigate to={definitionHref(legacyOpen)} replace />;
  if (openId) {
    const kinds = [...new Set(rows.map((d) => d.kind))];
    return (
      <CollectionRecordFrame
        title="Definitions"
        listTitle="Definitions"
        listLabel="definitions"
        {...(data ? { count: rows.length } : {})}
        search={{ value: query, onChange: setQuery, placeholder: 'Find a definition' }}
        groups={kinds.map((k) => ({ id: k, title: kindLabel(k), count: rows.filter((d) => d.kind === k).length }))}
        rows={rows.map((d) => ({ id: d.id, groupId: d.kind, title: d.title, subline: `${d.enabled ? 'active' : d.orphaned ? 'orphaned' : 'inactive'} · ${plural(d.runCount, 'run')}` }))}
        currentId={openId}
        onOpen={open}
        loading={isLoading && !data}
        error={error}
        onRetry={refresh}
        footer={<CollectionCommandHost adapter={authoring.adapter} prompts={authoring.prompts} />}
        data-testid="pipelines-definition-explorer"
        conversation={<DefinitionDiscussion key={openId} id={openId} />}
      >
        <DefinitionRecord key={`${openId}:${recordVersion}`} id={openId} onChanged={refresh} />
      </CollectionRecordFrame>
    );
  }

  return (
    <CollectionCommandPage data-testid="pipelines-definitions" title="Definitions" description="What can run: every bot, assessment command, workflow and agent. Bots, agents and assessment commands are written where they live (Work's Bots and Agent library, or Assessment); workflows are written here, from the composer: “New workflow <name>: <step>; <step>”. Here you also set who approves a definition, and dry-run, re-run and promote workflows.">
      <Stack gap="none" className="min-h-0 min-w-0 flex-1">
      <Stack gap="md" className="min-h-0 flex-1 overflow-auto px-[var(--ui-page-gutter)]">
      <CollectionToolbar {...{ label: 'Definition filters', search: { value: query, onChange: setQuery, placeholder: 'Search definitions', 'aria-label': 'Search definitions' },
        filters: [{ id: 'kind', label: 'Kind', value: kind, onChange: setKind, options: DEFINITION_KIND_OPTIONS }],
        summary: data ? `${ofTotal(rows.length, all.length, 'definition')}` : undefined,
        notices: data ? [`Unnamed approvers default to ${data.defaultApproverRole}.`] : [],
        onRefresh: refresh, refreshing: isLoading,
      }} />

      {data && data.unavailable.length > 0 && (
        <Banner variant="warning">
          {`Not every source could be read — ${data.unavailable.map((u) => `${u.source}: ${u.error}`).join('; ')}. Definitions from ${data.unavailable.length === 1 ? 'that source are' : 'those sources are'} missing below, not absent.`}
        </Banner>
      )}
      {error ? (
        <UnavailableNotice error={error} what="the definition catalog" source="Definitions are derived from bots, commands, workflows and agents" onRetry={refresh} />
      ) : (
        <DataTable narrow
          data-testid="pipelines-definitions-table"
          data={rows}
          columns={COLUMNS}
          keyField={(d) => d.id}
          loading={isLoading && !data}
          pageSize={25}
          onRowClick={(d) => open(d.id)}
          emptyMessage={query.trim() || kind ? 'No definition matches this search and kind.' : 'No definitions — nothing is registered to run yet.'}
        />
      )}
    </Stack>
      <CollectionCommandHost adapter={authoring.adapter} prompts={authoring.prompts} />
      </Stack>
    </CollectionCommandPage>
  );
}

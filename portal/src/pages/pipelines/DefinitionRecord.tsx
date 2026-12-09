// One definition, opened as a page (`/pipelines/definitions/:definitionId`,
// GET /api/pipelines/definitions/:id) beside the catalog's list rail: its source,
// triggers, ordered steps and recent runs; for a runbook, its dry-runs and
// what rule 1 says about promoting it. The Dry-run action is shown only to
// RunPipeline holders, the approver editor only to AuthorDefinition holders
// — absent from the DOM for everyone else, not disabled.

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { IconButton, Tooltip, PlayCircleIcon, CheckIcon,
  Button, ConfirmDialog, DataTable, DetailHeader, DetailSection, EmptyState, Inline, InlineAlert, KeyValue, LoadingState,
  MetaLine, Select, Stack, type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { useCapabilities } from '../../lib/capabilities';
import { relativeTime } from '../../lib/relativeTime';
import { usd } from '../../lib/format';
import { writeJson } from '../../lib/writeJson';
import { toastError, toastSuccess } from '../../lib/toastStore';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { PipelineRunStatusChip } from '../../components/runs/PipelineRunParts';
import { contextTenantLabel, kindLabel, runHref, type PipelineRun } from '../../lib/pipelineRuns';
import {
  approverSummary, canDryRun, canPromote, promotionVerdict, roleLabel, rungLabel, triggerSummary, WRITTEN_WHERE,
  type DefinitionStep, type DryRunRecord, type PipelineDefinition, type RunbookState,
} from '../../lib/pipelineDefinitions';
import { useDryRun } from './useDryRun';
import { PipelineDiscussion, PipelinePresence } from './PipelineRealtime';
import { defChannel } from './pipelinesRealtime';

/** The definition's discussion, at the record frame's full width (CollectionRecordFrame `conversation`). */
export function DefinitionDiscussion({ id }: { id: string }) {
  return <Stack gap="none" data-testid="pipelines-definition-discussion"><PipelineDiscussion channel={defChannel(id)} /></Stack>;
}

interface DefinitionDetail {
  definition: PipelineDefinition;
  runs: PipelineRun[];
  dryRuns: DryRunRecord[];
  runbook?: RunbookState;
  approverRoleOptions: string[];
  unavailable?: Array<{ source: string; error: string }>;
}

const STEP_COLUMNS: DataTableColumn<DefinitionStep & { n: number }>[] = [
  { key: 'n', header: '#', width: '3rem', numeric: true, render: (s) => s.n },
  { key: 'label', header: 'Step', render: (s) => s.label },
  { key: 'detail', header: 'Detail', render: (s) => s.detail ?? '—' },
];

const RUN_COLUMNS: DataTableColumn<PipelineRun>[] = [
  { key: 'status', header: 'Status', width: '112px', render: (r) => <PipelineRunStatusChip status={r.status} /> },
  { key: 'title', header: 'Run', render: (r) => r.context.title },
  { key: 'startedAt', header: 'Started', numeric: true, render: (r) => (r.startedAt ? relativeTime(r.startedAt) : '—') },
];

const DRY_RUN_COLUMNS: DataTableColumn<DryRunRecord>[] = [
  { key: 'status', header: 'Status', width: '112px', render: (r) => <PipelineRunStatusChip status={r.status} /> },
  { key: 'by', header: 'Started by', render: (r) => (r as DryRunRecord & { triggeredByName?: string | null }).triggeredByName ?? (r.triggeredBy ? 'Someone outside your view' : 'Not recorded') },
  { key: 'cost', header: 'Cost', numeric: true, render: (r) => (r.costUsd != null ? usd(r.costUsd, { precision: 4 }) : r.estimateUsd != null ? `est. ${usd(r.estimateUsd, { precision: 4 })}` : '—') },
  { key: 'startedAt', header: 'Started', numeric: true, render: (r) => relativeTime(r.startedAt) },
];

export function DefinitionRecord({ id, onChanged }: { id: string; onChanged: () => void }) {
  const navigate = useNavigate();
  const { can, ready } = useCapabilities();
  const { data, error, isLoading, refresh } = useFetch<DefinitionDetail>(
    id ? `/api/pipelines/definitions/${encodeURIComponent(id)}` : null, 15_000,
  );
  const dryRun = useDryRun(() => { refresh(); onChanged(); });
  const [approver, setApprover] = useState('');
  const [saving, setSaving] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const def = data?.definition.id === id ? data.definition : null;

  useEffect(() => { setApprover(def?.approverRoles[0] ?? ''); }, [def?.id, def?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveApprovers() {
    if (!def) return;
    setSaving(true);
    const res = await writeJson<{ definition: PipelineDefinition }>(
      `/api/pipelines/definitions/${encodeURIComponent(def.id)}/approvers`, 'PUT', { roles: approver ? [approver] : [] },
    );
    setSaving(false);
    if (res.ok && res.data) {
      toastSuccess(null, 'Approvers recorded', `${def.title} is now version ${res.data.definition.version}.`);
      refresh(); onChanged();
    } else toastError(null, 'Could not record the approvers', res.error ?? undefined);
  }

  // PL-2: promote a workflow on its passed dry-run. ApproveStep (operator, pipeline admin);
  // the author is forbidden it, so nobody promotes a workflow on their own say.
  async function promote() {
    if (!def) return;
    setPromoting(true);
    const res = await writeJson<{ promotedByName: string | null }>(`/api/pipelines/definitions/${encodeURIComponent(def.id)}/promote`, 'POST');
    setPromoting(false);
    if (res.ok) {
      toastSuccess(null, 'Promoted to a skill', `${def.title} now runs as a skill, on its passed dry-run.`);
      refresh(); onChanged();
    } else toastError(null, 'Could not promote it', res.error ?? undefined);
  }

  const canRun = ready && can('RunPipeline');
  const canApprove = ready && can('ApproveStep');
  const canAuthor = ready && can('AuthorDefinition');
  const notFound = error && /404|not found|No definition/i.test(error);

  return (
    <Stack gap="md" data-testid="pipelines-definition-record">
      <DetailHeader
        title={def?.title ?? 'Definition'}
        description={def ? kindLabel(def.kind) : undefined}
        {...(def ? {
          aside: (
            <Inline gap="sm" align="center" justify="end">
              <PipelinePresence channel={defChannel(def.id)} />
              {canRun && canDryRun(def) && (
                <Tooltip content="Dry-run"><IconButton size="sm" aria-label="Dry-run" icon={<PlayCircleIcon />} disabled={dryRun.busy === def.id} onClick={() => dryRun.start(def.id, def.title)} data-testid="pipelines-dry-run" /></Tooltip>
              )}
            </Inline>
          ),
          asideWidth: 160,
        } : {})}
      />
      {notFound ? (
        <EmptyState align="start" title="Definition not found" description={`No definition with id ${id ?? ''} — its source may have been removed.`} />
      ) : error && !def ? (
        <UnavailableNotice error={error} what="this definition" source="Definitions are derived from bots, commands, workflows and agents" onRetry={refresh} />
      ) : !def ? (
        <LoadingState label={isLoading ? 'Loading definition…' : 'Loading…'} />
      ) : (
        <Stack gap="md">
          {def.description && <MetaLine size="sm" tone="secondary" items={[def.description]} />}
          {(data?.unavailable?.length ?? 0) > 0 && (
            <InlineAlert tone="warning">{`Not every source could be read — ${data!.unavailable!.map((u) => `${u.source}: ${u.error}`).join('; ')}. Its dry-runs are missing below, not absent.`}</InlineAlert>
          )}
          {def.orphaned && <InlineAlert tone="warning">Recorded, but the source it described no longer exists.</InlineAlert>}
          {!def.enabled && !def.orphaned && <InlineAlert tone="info">{data?.runbook?.authored ? 'Withdrawn by its author: it is not dry-run or promoted until it is restored (say “restore” in the composer).' : 'Listed, but it will not run as things stand (paused, dismissed or offline).'}</InlineAlert>}
          {(data?.runbook?.dryRunsBeforeEdit ?? 0) > 0 && (
            <InlineAlert tone="info">{`It changed after ${data!.runbook!.dryRunsBeforeEdit === 1 ? 'its dry-run' : `${data!.runbook!.dryRunsBeforeEdit} of its dry-runs`}; ${data!.runbook!.dryRunsBeforeEdit === 1 ? 'that run' : 'those runs'} judged the old steps, so version ${def.version} needs a dry-run of its own before it can be promoted.`}</InlineAlert>
          )}
          {canAuthor && data?.runbook?.authored && data.runbook.candidateStatus !== 'promoted' && (
            <MetaLine size="xs" tone="tertiary" items={['Change it in the composer below: rename it, add a step, remove step 2, withdraw or restore. Each is proposed first.']} />
          )}
          <KeyValue
            layout="row"
            items={[
              { label: 'Acts for', value: contextTenantLabel(def.contextTenant) },
              { label: 'Written in', value: data?.runbook?.authored ? `Pipelines, by ${data.runbook.authoredByName ?? 'an author'}` : WRITTEN_WHERE[def.kind] },
              { label: 'Owner', value: def.ownerName ?? (def.owner ? 'Someone outside your view' : 'Not recorded'), muted: !def.owner },
              { label: 'Version', value: data?.runbook?.editedAt
                ? `Version ${def.version}, changed ${relativeTime(data.runbook.editedAt)}${data.runbook.editedByName ? ` by ${data.runbook.editedByName}` : ''}`
                : `Version ${def.version}` },
              { label: 'Triggers', value: def.triggers.map((t) => `${triggerSummary([t])} — ${t.detail}`).join('; ') || 'none' },
              { label: 'Approved by', value: approverSummary(def.effectiveApproverRoles, def.approversDefaulted) },
              { label: 'Runs', value: String(def.runCount) },
            ]}
          />
          {canAuthor && (
            <DetailSection title="Approvers" hint="Author" description="Who approves this definition's steps. Nobody named means the tenant default." data-testid="pipelines-approver-editor">
              <Stack gap="sm">
                <Select
                  aria-label="Approver role"
                  size="sm"
                  value={approver}
                  onChange={(e) => setApprover(e.target.value)}
                  options={[{ value: '', label: 'Tenant default' }, ...(data?.approverRoleOptions ?? []).map((r) => ({ value: r, label: roleLabel(r) }))]}
                />
                <Button size="sm" variant="primary" className="self-start" disabled={saving || approver === (def.approverRoles[0] ?? '')} onClick={() => void saveApprovers()}>
                  <CheckIcon />{saving ? 'Saving…' : 'Record approvers'}
                </Button>
              </Stack>
            </DetailSection>
          )}
          {data?.runbook && (
            <DetailSection title="Promotion to skill" hint={rungLabel(data.runbook)} data-testid="pipelines-runbook-verdict">
              {(() => {
                const v = promotionVerdict(data.runbook);
                const runbook = data.runbook;
                return (
                  <Stack gap="sm">
                    <InlineAlert tone={v.tone === 'success' ? 'success' : v.tone === 'warning' ? 'warning' : 'info'}>{`${v.label} — ${v.detail}`}</InlineAlert>
                    {canPromote(runbook) && (canApprove ? (
                      <Button size="sm" variant="primary" className="self-start" disabled={promoting} onClick={() => void promote()} data-testid="pipelines-promote">
                        <CheckIcon />{promoting ? 'Promoting…' : 'Promote to skill'}
                      </Button>
                    ) : (
                      <MetaLine size="xs" tone="secondary" items={['An operator or pipeline admin promotes it; the author who wrote it does not.']} />
                    ))}
                  </Stack>
                );
              })()}
            </DetailSection>
          )}
          <DetailSection title="Steps" hint={`${def.steps.length}`}>
            <DataTable narrow
              frameless
              data={def.steps.map((s, i) => ({ ...s, n: i + 1 }))}
              columns={STEP_COLUMNS}
              keyField={(s) => s.id}
              staticRows="Steps are this definition's ordered recipe; a step runs only as part of a run, which opens from Recent runs."
              emptyMessage="This definition records no steps."
            />
          </DetailSection>
          {data?.runbook && (
            <DetailSection title="Dry-runs" hint={`${data.dryRuns.length}`} data-testid="pipelines-dry-runs">
              <DataTable narrow
                frameless
                data={data.dryRuns}
                columns={DRY_RUN_COLUMNS}
                keyField={(r) => r.id}
                onRowClick={(r) => navigate(runHref('/pipelines/runs', r.id))}
                emptyMessage={canRun ? 'No dry-run yet — start one with Dry-run.' : 'No dry-run yet. An author or operator starts one.'}
              />
            </DetailSection>
          )}
          <DetailSection title="Recent runs" hint={`${data?.runs.length ?? 0}`}>
            <DataTable narrow
              frameless
              data={data?.runs ?? []}
              columns={RUN_COLUMNS}
              keyField={(r) => r.id}
              onRowClick={(r) => navigate(runHref('/pipelines/runs', r.id))}
              emptyMessage="No run of this definition is recorded."
            />
          </DetailSection>
        </Stack>
      )}
      <ConfirmDialog
        open={dryRun.confirm !== null}
        title="Start the dry-run anyway?"
        body={dryRun.confirm?.message}
        confirmLabel="Start anyway"
        tone="caution"
        onConfirm={dryRun.confirmNow}
        onCancel={dryRun.dismiss}
      />
    </Stack>
  );
}

// Computers — every computer an agent can work on, in one list.
//
// A paired machine (your own laptop, running the worker) and a lab machine (one the platform
// starts for you) used to live on two pages with two row shapes. Here they share one: name, kind,
// state, what it is running, last seen. Each kind keeps its own actions: a paired machine can be
// paused, unpaired and handed work; a lab machine can be stopped and driven from its workspace.
//
// Nothing here is a new backend: the rows come from the two reads that already existed
// (GET /api/local-compute/nodes with its runs, and the lab's fleet from the app's ComputeProvider).

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  Banner, Button, Chip, CloseIcon, CollectionToolbar, ConfirmDialog, DataTable, DetailSection,
  EmptyState, EntityCell, IconButton, Inline, InlineAlert, MetaLine, PauseCircleIcon, Stack, Switch, T, TrashIcon, type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { InlineEditableText } from '@connorhoehn/ui-components';
import { ComputerWorkspace, useComputeOptional } from '@connorhoehn/ui-components/compute';
import { CollectionCommandPage } from '../../components/collections/CollectionCommandPage';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { useNow } from '../../hooks/useNow';
import { useCapabilities } from '../../lib/capabilities';
import { relativeTime } from '../../lib/relativeTime';
import { toastError, toastPending, toastSuccess } from '../../lib/toastStore';
import { writeJson } from '../../lib/writeJson';
import { isLive } from '../local-compute/localComputeFormat';
import { LocalMachineDetail } from '../local-compute/LocalMachineDetail';
import { PairMachineSection } from '../local-compute/PairMachineSection';
import { RunLog } from '../local-compute/RunLog';
import { useLocalComputeStream } from '../local-compute/useLocalComputeStream';
import type { ComputeNode, RunRow } from '../local-compute/localComputeTypes';
import { runsListHref } from '../iq/runsModel';
import { computersCommandAdapter } from './computersCommands';
import { computerRows, filterComputers, KIND_LABEL, LOCAL_KEY_PREFIX, type ComputerRow, type KindFilter } from './computersModel';
import { READ_ONLY_REASON, refuseInstruction } from './devboxReadOnly';
import { createLabInstructRoute, fetchLabTask } from './labInstruct';
import { SessionAnswers } from './SessionAnswers';
import { StartLabSection } from './StartLabSection';

const KIND_OPTIONS = [
  { value: '', label: 'All computers' },
  { value: 'local', label: KIND_LABEL.local },
  { value: 'lab', label: KIND_LABEL.lab },
];

export default function ComputersPage() {
  const { data: nodesData, error: nodesError, degraded: nodesDegraded, refresh: refreshNodes } = useFetch<{ nodes: ComputeNode[] }>('/api/local-compute/nodes', 15_000);
  const { data: runsData, error: runsError, degraded: runsDegraded, refresh: refreshRuns } = useFetch<{ runs: RunRow[] }>('/api/local-compute/runs', 15_000);
  const { can, ready } = useCapabilities();
  const canPair = ready && can('ConnectLocalCompute');
  // W-13 WB-54: the Runs list is a ManageBots page; a member is not offered a link to its lock page.
  const mayReadRuns = ready && can('ManageBots');
  const compute = useComputeOptional();
  const canDriveLab = !!compute?.canManage;
  // Read-only when the viewer can neither drive the lab (OperateDevbox: provision, rename, stop,
  // remove) nor hand it work (RunDevboxTask) — program-owner and member; since 11 November 2026
  // an org leader does both. The shell is a third right (ManageDevbox + OpenDevboxShell), and
  // ComputeHost withholds the terminal pane on its own.
  const labReadOnly = ready && !(can('OperateDevbox') || can('RunDevboxTask'));
  // Ledger CO-7: every refusal says why and what to do next; one route per page keeps the "send it again" memory.
  const instructLab = useMemo(() => createLabInstructRoute(fetchLabTask), []);

  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const selectedKey = params.get('computer');
  const selectedRunId = params.get('run');
  const setParam = (key: string, value: string | null) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace: true });

  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<KindFilter>('');
  const [pairOpen, setPairOpen] = useState(false);
  const [pendingAccept, setPendingAccept] = useState<Record<string, boolean>>({});
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [unpairTarget, setUnpairTarget] = useState<ComputeNode | null>(null);
  const [unpairBusy, setUnpairBusy] = useState<string | null>(null);
  const [stopBusy, setStopBusy] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // W-13 (WB-56): Start asks for an initiative first; Stop and Remove are confirmed.
  const [startOpen, setStartOpen] = useState(false);
  const [stopTarget, setStopTarget] = useState<ComputerRow | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ComputerRow | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const nodes = useMemo(
    () => (nodesData?.nodes ?? []).map((n) => (n.id in pendingAccept ? { ...n, acceptJobs: pendingAccept[n.id]! } : n)),
    [nodesData, pendingAccept],
  );
  const runs = runsData?.runs ?? [];
  const nodesFailure = nodesError ?? nodesDegraded;
  const runsFailure = runsError ?? runsDegraded;

  const rows = useMemo(() => computerRows(nodes, runs, compute?.computers ?? []), [nodes, runs, compute?.computers]);
  const visible = useMemo(() => filterComputers(rows, { query, kind }), [rows, query, kind]);
  const selectedRow = rows.find((r) => r.key === selectedKey) ?? null;
  const selectedNode = selectedRow?.kind === 'local' ? nodes.find((n) => n.id === selectedRow.nodeId) ?? null : null;

  // The clock behind "last seen" and the run clocks: it ticks only while a run is in flight.
  const now = useNow(runs.some((r) => isLive(r.status)));
  const { connected: streamLive } = useLocalComputeStream({ onChange: () => { void refreshNodes(); void refreshRuns(); } });

  // A selected row's working area opens below the table; bring it into view so the click visibly does something.
  useEffect(() => {
    if (!selectedKey) return;
    const id = window.setTimeout(() => document.querySelector('[data-testid="computer-detail"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 150);
    return () => window.clearTimeout(id);
  }, [selectedKey]);

  const refreshAll = () => { void refreshNodes(); void refreshRuns(); void compute?.refresh(); };

  const handleAcceptJobs = async (node: ComputeNode, acceptJobs: boolean) => {
    setAcceptError(null);
    setPendingAccept((prev) => ({ ...prev, [node.id]: acceptJobs }));
    const res = await writeJson<ComputeNode>(`/api/local-compute/nodes/${node.id}`, 'PATCH', { acceptJobs });
    if (!res.ok) setAcceptError(`Could not ${acceptJobs ? 'resume' : 'pause'} ${node.label}: ${res.error ?? 'request failed'}`);
    await refreshNodes();
    setPendingAccept((prev) => { const next = { ...prev }; delete next[node.id]; return next; });
  };

  // Unpair is a soft revoke server-side: the token dies at once, so the machine has to be paired
  // again to reconnect. Confirmed first, as before.
  const handleUnpair = async () => {
    if (!unpairTarget || unpairBusy) return;
    const node = unpairTarget;
    setUnpairBusy(node.id);
    const toastId = toastPending(`Unpairing ${node.label}…`);
    const res = await writeJson<{ ok: boolean }>(`/api/local-compute/nodes/${node.id}`, 'DELETE');
    setUnpairBusy(null);
    if (res.ok) {
      toastSuccess(toastId, `${node.label} unpaired`, 'Its token stopped working — pair it again to reconnect.');
      setUnpairTarget(null);
      if (selectedKey === `${LOCAL_KEY_PREFIX}${node.id}`) setParam('computer', null);
      await refreshNodes();
    } else {
      toastError(toastId, `Could not unpair ${node.label}`, res.error ?? 'request failed');
    }
  };

  const stopLab = async (row: ComputerRow) => {
    if (!compute || !row.sessionId || stopBusy) return;
    setStopBusy(row.key);
    try { await compute.stop(row.sessionId); await compute.refresh(); setStopTarget(null); } catch (e) {
      toastError(null, `Could not stop ${row.name}`, e instanceof Error ? e.message : 'request failed');
    }
    setStopBusy(null);
  };

  // A stopped lab machine can be taken off the list; its workspace is kept server-side.
  const removeLab = async (row: ComputerRow) => {
    if (!compute || removeBusy) return;
    setRemoveBusy(true);
    try {
      await compute.remove(row.key);
      await compute.refresh();
      setRemoveTarget(null);
      if (selectedKey === row.key) setParam('computer', null);
    } catch (e) {
      toastError(null, `Could not remove ${row.name}`, e instanceof Error ? e.message : 'request failed');
    }
    setRemoveBusy(false);
  };

  // W-13 (WB-57): rename in place, so two laptops with one hostname can be told apart.
  const renameLocal = async (node: ComputeNode, label: string) => {
    const res = await writeJson<ComputeNode>(`/api/local-compute/nodes/${node.id}`, 'PATCH', { label });
    if (!res.ok) toastError(null, `Could not rename ${node.label}`, res.error ?? 'request failed');
    await refreshNodes();
  };
  const renameLab = async (row: ComputerRow, label: string) => {
    if (!compute) return;
    try { await compute.rename(row.key, label); await compute.refresh(); } catch (e) {
      toastError(null, `Could not rename ${row.name}`, e instanceof Error ? e.message : 'request failed');
    }
  };

  const startLab = async (projectId: string | null) => {
    if (!compute || starting) return;
    setStarting(true);
    try {
      const created = await compute.create(projectId ? { projectId } : undefined);
      setStartOpen(false);
      setParam('computer', created.id);
    } catch (e) {
      toastError(null, 'Could not start a lab machine', e instanceof Error ? e.message : 'request failed');
    }
    setStarting(false);
  };

  const columns: DataTableColumn<ComputerRow>[] = [
    {
      key: 'name',
      header: 'Computer',
      render: (r) => <EntityCell label={r.name} className="min-w-0" />,
    },
    {
      key: 'kind',
      header: 'Kind',
      render: (r) => <Chip tone={r.kind === 'local' ? 'info' : 'purple'} size="xs">{KIND_LABEL[r.kind]}</Chip>,
    },
    {
      key: 'state',
      header: 'State',
      render: (r) => <Chip tone={r.tone} size="xs" dot={r.live ? 'pulse' : 'static'}>{r.state}</Chip>,
    },
    {
      key: 'running',
      header: 'Running',
      render: (r) => <T size="sm" className="block max-w-[16rem] truncate" title={r.running}>{r.running}</T>,
    },
    {
      key: 'seen',
      header: 'Last seen',
      render: (r) => (r.lastSeen ? <MetaLine size="xs" aria-live="off" items={[relativeTime(r.lastSeen)]} /> : <MetaLine size="xs" tone="tertiary" items={['never']} />),
    },
    {
      key: 'actions',
      header: '',
      render: (r) => {
        if (r.kind === 'local') {
          const node = nodes.find((n) => n.id === r.nodeId);
          if (!node) return null;
          return (
            <Inline gap="xs" align="center" justify="end" wrap={false}>
              <Switch
                checked={node.acceptJobs}
                disabled={!canPair || node.id in pendingAccept}
                aria-label={`Accepting work on ${node.label}`}
                onChange={(v) => { void handleAcceptJobs(node, v); }}
              />
              {canPair && (
                <IconButton
                  size="sm"
                  icon={<CloseIcon />}
                  disabled={unpairBusy === node.id}
                  onClick={(e) => { e.stopPropagation(); setUnpairTarget(node); }}
                  aria-label={`Unpair ${node.label}`}
                  title="Unpair"
                />
              )}
            </Inline>
          );
        }
        if (!canDriveLab) return null;
        return (
          <Inline gap="xs" align="center" justify="end" wrap={false}>
            {r.stoppable ? (
              <IconButton
                size="sm"
                icon={<PauseCircleIcon />}
                disabled={stopBusy === r.key}
                onClick={(e) => { e.stopPropagation(); setStopTarget(r); }}
                aria-label={`Stop ${r.name}`}
                title={stopBusy === r.key ? 'Stopping…' : 'Stop'}
              />
            ) : (
              <IconButton
                size="sm"
                icon={<TrashIcon />}
                disabled={removeBusy && removeTarget?.key === r.key}
                onClick={(e) => { e.stopPropagation(); setRemoveTarget(r); }}
                aria-label={`Remove ${r.name}`}
                title="Remove"
              />
            )}
          </Inline>
        );
      },
    },
  ];

  const adapter = computersCommandAdapter(visible, {
    setQuery, setKind, refresh: refreshAll, open: (key) => setParam('computer', key),
  });

  const headerActions = (
    <Inline gap="xs" align="center">
      {mayReadRuns && <Button size="sm" variant="link" onClick={() => navigate(runsListHref({ executor: 'local' }))} data-testid="local-runs-link">Runs on your machines</Button>}
      {canPair && <Button size="sm" variant="secondary" onClick={() => setPairOpen(true)} disabled={pairOpen}>Pair a machine</Button>}
      {canDriveLab && <Button size="sm" variant="primary" disabled={starting || startOpen} onClick={() => setStartOpen(true)}>{starting ? 'Starting…' : 'Start a lab machine'}</Button>}
    </Inline>
  );

  const labError = compute?.error ?? null;
  // W-13 (WB-57): "No computers yet" waits for the paired-machines read, so it never flashes while the page loads.
  const nodesLoaded = nodesData != null;
  const nothingAtAll = nodesLoaded && !nodesFailure && rows.length === 0;
  const missingSelection = !!selectedKey && nodesLoaded && !selectedRow;

  return (
    <CollectionCommandPage
      data-testid="computers-page"
      title="Computers"
      description="Your paired machines and the lab's machines in one list. Hand either kind work, and start or stop what you are allowed to."
      headerActions={headerActions}
    >
      <Stack gap="none" className="min-h-0 min-w-0 flex-1">
        <Stack gap="md" className="min-h-0 flex-1 overflow-auto px-[var(--ui-page-gutter)]">
          {nodesFailure && (
            <UnavailableNotice error={nodesFailure} what="your paired machines" source="Paired machines are read from Aurora" onRetry={refreshNodes} />
          )}
          {labError && <InlineAlert tone="warning">The lab's machines could not be read ({labError}); the list below shows your paired machines only.</InlineAlert>}
          {acceptError && <Banner variant="error">{acceptError}</Banner>}
          <PairMachineSection open={pairOpen} onClose={() => setPairOpen(false)} onPaired={() => { void refreshNodes(); }} />
          <StartLabSection
            open={startOpen && canDriveLab}
            projects={compute?.projects ?? []}
            starting={starting}
            onStart={(projectId) => { void startLab(projectId); }}
            onClose={() => setStartOpen(false)}
          />

          {nothingAtAll ? (
            <EmptyState
              title="No computers yet"
              description={canPair
                ? 'Pair a machine and it appears here; this page gives you a code and the command to run on it.'
                // A paired machine is seen only by the person who paired it, so nobody else can pair one for you.
                : 'A machine shows here only to the person who paired it, and pairing needs machine-pairing access, which your role does not have.'}
              {...(canPair ? { actionLabel: 'Pair a machine', onAction: () => setPairOpen(true) } : {})}
            />
          ) : (
            <>
              <CollectionToolbar
                label="Computer filters"
                search={{ value: query, onChange: setQuery, placeholder: 'Search by name, state or what it is running…', 'aria-label': 'Search computers' }}
                filters={[{ id: 'kind', label: 'Kind', value: kind, emptyValue: '', onChange: (v) => setKind(v as KindFilter), options: KIND_OPTIONS }]}
                summary={`${visible.length} of ${rows.length} computers`}
                onRefresh={refreshAll}
              />
              <DataTable<ComputerRow>
                data-testid="computers-table"
                data={visible}
                keyField={(r) => r.key}
                columns={columns}
                striped
                onRowClick={(r) => setParam('computer', r.key)}
                emptyMessage={rows.length > 0 ? 'No computer matches the search or kind.' : 'No computers.'}
              />
            </>
          )}

          {missingSelection && (
            <DetailSection data-testid="computer-missing" title="This computer is not in your list" actions={<Button size="sm" variant="ghost" onClick={() => setParam('computer', null)}>Close</Button>}>
              <T size="sm" tone="secondary">It may have been unpaired or stopped, or it was paired by someone else: a paired machine shows only to the person who paired it.</T>
            </DetailSection>
          )}

          {selectedRow?.kind === 'local' && selectedNode && (
            <DetailSection data-testid="computer-detail" title={selectedNode.label} hint={KIND_LABEL.local} actions={<Button size="sm" variant="ghost" onClick={() => setParam('computer', null)}>Close</Button>}>
              {canPair && (
                <InlineEditableText label="Name" required maxLength={80} value={selectedNode.label}
                  onCommit={(v) => { if (v.trim() && v !== selectedNode.label) void renameLocal(selectedNode, v.trim()); }} data-testid="computer-rename" />
              )}
              <LocalMachineDetail
                node={selectedNode}
                runs={runs}
                runsFailure={runsFailure}
                refreshRuns={() => { void refreshRuns(); }}
                now={now}
                streamLive={streamLive}
                onOpenRun={(id) => setParam('run', id)}
              />
            </DetailSection>
          )}

          {selectedRow?.kind === 'lab' && (
            <DetailSection data-testid="computer-detail" title={selectedRow.name} hint={KIND_LABEL.lab} actions={<Button size="sm" variant="ghost" onClick={() => setParam('computer', null)}>Close</Button>}>
              <Stack gap="sm">
                {canDriveLab && (
                  <InlineEditableText label="Name" required maxLength={80} value={selectedRow.name}
                    onCommit={(v) => { if (v.trim() && v !== selectedRow.name) void renameLab(selectedRow, v.trim()); }} data-testid="computer-rename" />
                )}
                {labReadOnly && <InlineAlert tone="info">{READ_ONLY_REASON}</InlineAlert>}
                <ComputerWorkspace computerId={selectedRow.key} onInstruct={labReadOnly ? refuseInstruction : instructLab} />
                {/* Ledger W-14: what this session asked and who answered it. */}
                {selectedRow.sessionId && <SessionAnswers sessionId={selectedRow.sessionId} />}
              </Stack>
            </DetailSection>
          )}

          {selectedRunId && (
            <DetailSection title="Log" actions={<Button variant="ghost" size="sm" onClick={() => setParam('run', null)}>Close</Button>}>
              {/* Keyed on the run id: RunLog's "have we reached done" state must not survive a switch of run. */}
              <RunLog key={selectedRunId} jobId={selectedRunId} />
            </DetailSection>
          )}
        </Stack>
        <CollectionCommandHost adapter={adapter} />
      </Stack>

      <ConfirmDialog
        open={unpairTarget !== null}
        tone="destructive"
        title={unpairTarget ? `Unpair ${unpairTarget.label}?` : 'Unpair this machine?'}
        body="Its token stops working immediately — any worker running on it loses its connection, and you'll need to pair it again from this page to reconnect."
        confirmLabel={unpairTarget && unpairBusy === unpairTarget.id ? 'Unpairing…' : 'Unpair'}
        confirmDisabled={unpairTarget !== null && unpairBusy === unpairTarget.id}
        onConfirm={() => void handleUnpair()}
        onCancel={() => setUnpairTarget(null)}
      />
      <ConfirmDialog
        open={stopTarget !== null}
        tone="destructive"
        title={stopTarget ? `Stop ${stopTarget.name}?` : 'Stop this machine?'}
        body="Whatever it is running ends now, for everyone who can see it. Its files are kept, and you can remove it from the list once it has stopped."
        confirmLabel={stopTarget && stopBusy === stopTarget.key ? 'Stopping…' : 'Stop'}
        confirmDisabled={stopTarget !== null && stopBusy === stopTarget.key}
        onConfirm={() => { if (stopTarget) void stopLab(stopTarget); }}
        onCancel={() => setStopTarget(null)}
      />
      <ConfirmDialog
        open={removeTarget !== null}
        tone="destructive"
        title={removeTarget ? `Remove ${removeTarget.name}?` : 'Remove this machine?'}
        body="It leaves the list for everyone who could see it. Start a new lab machine when you need one again."
        confirmLabel={removeBusy ? 'Removing…' : 'Remove'}
        confirmDisabled={removeBusy}
        onConfirm={() => { if (removeTarget) void removeLab(removeTarget); }}
        onCancel={() => setRemoveTarget(null)}
      />
    </CollectionCommandPage>
  );
}

// Design → Library. One catalog for everything the fleet is instructed by.
//
// This replaces "Overview" as the front door, and it is deliberately ONE page
// rather than a prompt browser plus an evaluator browser: they differ in who
// invokes them, which is a facet, not a separate product. Runbooks, not this
// page, are the catalogue of procedures.
//
// Selecting an asset opens the next pane beside the catalog rails. URL state
// restores both the selection and its filters through breadcrumbs and Back.

import { useMemo, useState } from 'react';
import type { ComposerPrompt } from '@connorhoehn/ui-components/social/rich-composer';
import { sendJson } from '../../lib/writeJson';
import { StackedCatalogLayout } from '../../components/shell/StackedCatalogLayout';
import { Link, useSearchParams, useParams, useNavigate } from 'react-router';
import {
  Button,
  FileKindMark,
  Select,
  Chip,
  DataTable,
  EmptyState,
  Inline,
  SearchInput,
  Stack,
  type DataTableColumn, T,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { useDebouncedSearch } from '../../hooks/useDebouncedSearch';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { useCapabilities } from '../../lib/capabilities';
import { useSession } from '../../lib/auth';
import { AssetDetail } from './AssetDetail';
import {
  KIND_HINT, KIND_LABEL, KIND_ORDER,
  TIER_HINT, TIER_LABEL, TIER_ORDER,
  LIBRARY_SOURCE, facetOptions, libraryEmptyKind,
} from './libraryFormat';
import type { AssetKind, AssetTier, LibraryAsset, LibraryResponse } from './types';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { collectionCommandAdapter, resolveCollectionTarget } from '../../components/collections/collectionCommands';
import { ASSET_INSTRUCTION_EXAMPLES, LIBRARY_GRAMMAR, NEW_ASSET_EXAMPLE, libraryTargets, looksLikeAssetInstruction, looksLikeNewAsset, type AssetProposal } from './libraryCommands';

// Same cadence TiersPage.tsx set for this exact pattern.
const SEARCH_DEBOUNCE_MS = 250;

export default function LibraryPage() {
  // Facets live in the URL so a filtered library is a shareable link — "the
  // security evaluators" is a thing people send each other.
  const [params, setParams] = useSearchParams();
  const kind = KIND_ORDER.includes(params.get('kind') as AssetKind) ? params.get('kind') as AssetKind : 'all';
  const tier = TIER_ORDER.includes(params.get('tier') as AssetTier) ? params.get('tier') as AssetTier : 'all';
  const status = params.get('status') ?? 'all';
  const { can, ready } = useCapabilities();
  const { session } = useSession();
  const canAuthor = ready && can('ManageCanary') && ['org-leader', 'hr-admin'].includes(session?.role ?? '');
  const setFilter = (key: string, value: string) => {
    cancelPending();
    const next = new URLSearchParams(params);
    next.delete('nav');
    if (value === 'all') next.delete(key); else next.set(key, value);
    navigate(`/iq/library?${next}`);
  };
  // `query` is what actually drives the fetch URL below; the box shows
  // `searchText` and only commits to `query` (and so only fires a new
  // request) `SEARCH_DEBOUNCE_MS` after typing stops — this used to put
  // every keystroke straight into the URL and re-fetch on each one.
  const query = params.get('q') ?? '';
  const setQuery = (value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set('q', value); else next.delete('q');
    setParams(next, { replace: true });
  };
  const { searchText, onSearchChange, cancelPending } = useDebouncedSearch(query, setQuery, SEARCH_DEBOUNCE_MS);
  // Opening a record pushes history; its parent breadcrumb closes it.
  const { assetId: routeAssetId } = useParams<{ assetId?: string }>();
  const navigate = useNavigate();
  const openId = routeAssetId ?? null;
  const setOpenId = (id: string | null) => {
    const next = new URLSearchParams(params);
    next.delete('nav');
    navigate(`/iq/library${id ? `/${encodeURIComponent(id)}` : ''}?${next}`);
  };


  // A retired asset is off the shelf: the API lists it only when Status asks for it (W-7).
  const url = `/api/library?limit=200&kind=${kind}&tier=${tier}${status === 'retired' ? '&status=retired' : ''}${query ? `&q=${encodeURIComponent(query)}` : ''}`;
  const { data, isLoading, error, degraded, refresh } = useFetch<LibraryResponse>(url, 60_000);
  const libraryFailure = error ?? degraded;

  const assets = useMemo(() => (data?.assets ?? []).filter((a) => status === 'all' || a.lifecycleStatus === status), [data, status]);
  const filtersApplied = status !== 'all' || kind !== 'all' || tier !== 'all' || query.trim().length > 0;
  const emptyKind = libraryEmptyKind(filtersApplied, assets.length);
  // /iq/library/:assetId — the trail reads the asset's name once the catalog
  // has it, not the shortened id.
  useCrumbLabel(routeAssetId, assets.find((a) => a.id === routeAssetId)?.name);
  // The composer drives the same URL state as the filter row: search is `q`,
  // the one filter is Kind, `open` is the row click. `reset` (kind '') clears
  // search and Kind in ONE navigation so the two writes cannot race.
  const commandKind = (value: string) => {
    if (value) { setFilter('kind', value); return; }
    cancelPending();
    const next = new URLSearchParams(params);
    next.delete('nav'); next.delete('kind'); next.delete('q');
    navigate(`/iq/library?${next}`);
  };
  const tableAdapter = collectionCommandAdapter(LIBRARY_GRAMMAR, {
    setQuery: (value) => { cancelPending(); setQuery(value); }, setFilter: commandKind, refresh,
    label: 'Agent library', id: 'agent-library-commands',
    scopeNote: 'Commands search the library, pick a Kind and open one asset; Tier and Status stay in the filter row, and nothing edits, promotes or retires an asset.',
    open: (target) => {
      const asset = resolveCollectionTarget(target, libraryTargets(assets));
      setOpenId(asset.id);
      return `Opening ${asset.title}.`;
    },
  });
  // W-7: with an asset open, an author's short instruction (rename, retire,
  // restore) is proposed by the library's record actions and applied from the
  // composer's own card — no form under the asset, no dialog.
  const [proposal, setProposal] = useState<AssetProposal | null>(null);
  const [detailVersion, setDetailVersion] = useState(0);
  const openAsset = assets.find((a) => a.id === openId);
  const adapter = openId && canAuthor ? {
    ...tableAdapter, does: 'commands' as const,
    examples: [...tableAdapter.examples, ...ASSET_INSTRUCTION_EXAMPLES],
    placeholder: 'Rename or retire this asset, search, or open another…',
    scopeNote: 'Commands search the library, pick a Kind and open one asset; on the open asset, rename it, retire it or restore it — each is proposed first and changes nothing until you apply it.',
    async execute(text: string) {
      if (!looksLikeAssetInstruction(text)) return tableAdapter.execute(text);
      const out = await sendJson<{ operations: Array<{ action: string; args: Record<string, unknown>; line: string }>; note?: string }>(
        `/api/library/${encodeURIComponent(openId)}/actions/proposal`, 'POST', { instruction: text });
      const op = out.operations[0];
      if (!op) throw new Error(out.note ?? 'Nothing to propose. No changes were made.');
      setProposal({ assetId: openId, assetName: openAsset?.name ?? openId, operation: { action: op.action, args: op.args }, line: op.line });
      return { message: `Proposed: ${op.line}. Apply it in the card, or keep the asset as it is.` };
    },
  } : !openId && canAuthor ? {
    // W-7: on the overview an author describes a new asset; the agent drafts it
    // and the composer's card creates it as a draft. Nothing exists until applied.
    ...tableAdapter, does: 'commands' as const,
    examples: [NEW_ASSET_EXAMPLE, ...tableAdapter.examples],
    placeholder: 'Describe a new asset ("a prompt that…"), search, or open one…',
    scopeNote: 'Describe a new prompt or evaluator and the agent drafts it for you to create; or search the library, pick a Kind and open one asset.',
    async execute(text: string) {
      if (!looksLikeNewAsset(text)) return tableAdapter.execute(text);
      const out = await sendJson<{ proposal: { name: string; kind: string; line: string; examples: unknown[] } }>('/api/library/new/proposal', 'POST', { instruction: text });
      setNewProposal({ instruction: text, name: out.proposal.name, line: out.proposal.line });
      return { message: `Proposed: ${out.proposal.line}. Create it in the card, or leave it.` };
    },
  } : tableAdapter;
  const [newProposal, setNewProposal] = useState<{ instruction: string; name: string; line: string } | null>(null);
  const newPrompts = useMemo<ComposerPrompt[]>(() => (!newProposal ? [] : [{
    id: `library-new:${newProposal.instruction}`, scope: 'agent-library', kind: 'confirm', eyebrow: 'New asset', title: newProposal.name,
    question: `${newProposal.line}. Create it as a draft?`,
    options: [{ id: 'apply', label: 'Create the draft', emphasis: 'primary' }, { id: 'keep', label: 'Leave it' }],
    onAnswer: async (answer) => {
      if (answer.kind !== 'confirm' || !answer.confirmed) { setNewProposal(null); return { receipt: 'Nothing was created.' }; }
      try {
        const made = await sendJson<{ id: string }>('/api/library/new/apply', 'POST', { instruction: newProposal.instruction });
        setNewProposal(null); refresh(); setOpenId(made.id);
        return { receipt: `Created ${newProposal.name} as a draft. Edit it in place, try it, then save v1.` };
      } catch (err) { return { error: err instanceof Error ? err.message : 'The draft was refused.' }; }
    },
  }]), [newProposal, refresh]);
  const prompts = useMemo<ComposerPrompt[]>(() => {
    if (!proposal || proposal.assetId !== openId) return [];
    return [{
      id: `library-action:${proposal.assetId}:${proposal.operation.action}:${JSON.stringify(proposal.operation.args)}`,
      scope: 'agent-library', kind: 'confirm', eyebrow: 'Agent library', title: proposal.assetName,
      question: `${proposal.line}?`,
      options: [{ id: 'apply', label: 'Apply', emphasis: proposal.operation.action === 'asset.retire' ? 'danger' : 'primary' }, { id: 'keep', label: 'Keep it' }],
      onAnswer: async (answer) => {
        if (answer.kind !== 'confirm' || !answer.confirmed) { setProposal(null); return { receipt: 'Kept. Nothing was changed.' }; }
        try {
          const done = await sendJson<{ applied: string }>(`/api/library/${encodeURIComponent(proposal.assetId)}/actions/apply`, 'POST', { operations: [proposal.operation] });
          setProposal(null); setDetailVersion((v) => v + 1); refresh();
          return { receipt: `Done: ${done.applied}.` };
        } catch (err) { return { error: err instanceof Error ? err.message : 'The change was refused.' }; }
      },
    }];
  }, [proposal, openId, refresh]);
  const kindOptions = useMemo(() => facetOptions(data?.facets.kind ?? {}, KIND_ORDER), [data]);

  const columns: DataTableColumn<LibraryAsset>[] = [
    {
      key: 'name', header: 'Asset', width: '44%', sortable: true,
      // One line: the mark, the name and a
      // draft chip. The description is the cell's title and the asset detail;
      // the row itself is the control — DataTable rows with onRowClick are
      // focusable and open on Enter/Space, so no text Button sits in the cell.
      render: (a) => (
        <Inline gap="sm" wrap={false} align="center" className="min-w-0" title={a.description ? `${a.name} — ${a.description}` : a.name}>
          <FileKindMark kind={a.kind === 'evaluator' ? 'workflow' : 'page'} size="md" variant="glyph" />
          <T as="div" size="sm" tone="primary" className="block min-w-0 truncate">{a.name}</T>
          {a.lifecycleStatus === 'draft' && <Chip tone="neutral" size="xs">draft</Chip>}
        </Inline>
      ),
    },
    {
      key: 'kind', header: 'Kind', width: '12%', sortable: true,
      // Narrow columns at 900px: one line, cut with an ellipsis (the hint is the title).
      render: (a) => <T as="div" size="sm" tone="secondary" className="block truncate" title={`${KIND_LABEL[a.kind]} — ${KIND_HINT[a.kind]}`}>{KIND_LABEL[a.kind]}</T>,
    },
    {
      key: 'tier', header: 'Tier', width: '12%', sortable: true,
      render: (a) => <T as="div" size="sm" tone="secondary" className="block truncate" title={`${TIER_LABEL[a.tier]} — ${TIER_HINT[a.tier]}`}>{TIER_LABEL[a.tier]}</T>,
    },
    {
      key: 'contract', header: 'Inputs', width: '12%',
      render: (a) => {
        const inputs = a.contract.variables.length ? `${a.contract.variables.length} variable${a.contract.variables.length === 1 ? '' : 's'}` : 'None';
        return <T as="div" size="sm" tone="secondary" className="block truncate" title={inputs}>{inputs}</T>;
      },
    },
    {
      key: 'usedBy', header: 'Used by', width: '17%',
      render: (a) => (
        <T as="div" title={a.usedBy.join(', ')} size="sm" tone={a.usedBy.length === 0 ? 'tertiary' : 'secondary'} className="block truncate">
          {a.usedBy.length ? `${a.usedBy[0].replace(/^bot:/, '').replace('portal:studio', 'Studio').replace('portal:designs', 'Designs')}${a.usedBy.length > 1 ? ` +${a.usedBy.length - 1}` : ''}` : 'Not used yet'}
        </T>
      ),
    },
    { key: 'open', header: '', width: '3%', align: 'right', render: () => <T aria-hidden className="inline-flex text-text-tertiary">›</T> },
  ];

  return (
    <StackedCatalogLayout
      catalogOverview narrow title="Agent library" group="Build" basePath="/iq/library" listTitle={kind === 'all' ? 'All assets' : KIND_LABEL[kind]}
      overviewDescription={canAuthor ? 'Reusable instructions and tools for your agents. Describe a new one in the box below and the agent drafts it.' : 'Reusable instructions and tools for your agents.'}
      overviewActions={canAuthor ? <Button variant="secondary" size="sm" onClick={() => navigate('/iq/prompts?mode=create')}>Prompt Studio</Button> : undefined}
      items={[
        ...[{ value: 'all', count: undefined }, ...kindOptions].map((option) => ({
          path: `/iq/library?${new URLSearchParams({ kind: option.value, tier, status, ...(query ? { q: query } : {}) })}`,
          label: option.value === 'all' ? 'All assets' : KIND_LABEL[option.value as AssetKind],
          count: option.count, group: 'Kind', active: kind === option.value,
        })),
      ]}
      rows={assets.map((asset) => ({ id: asset.id, title: asset.name, subline: KIND_LABEL[asset.kind] }))}
      selectedId={openId} selectedTitle={assets.find((asset) => asset.id === openId)?.name}
      onSelect={setOpenId}
      footer={openId ? <CollectionCommandHost inPlace adapter={adapter} prompts={prompts} /> : undefined}
      railHeader={<SearchInput value={searchText} onChange={onSearchChange} placeholder="Search assets…" aria-label="Search Agent library" className="w-full" />}
      railNotice={libraryFailure ? <UnavailableNotice error={libraryFailure} what="library assets" source={LIBRARY_SOURCE} onRetry={refresh} /> : isLoading && !data ? <EmptyState title="Loading assets…" /> : assets.length === 0 ? <EmptyState title="No assets in this view" /> : undefined}
    >
    {openId ? <AssetDetail key={`${openId}:${detailVersion}`} id={openId} onOpenAsset={setOpenId} onBack={() => setOpenId(null)} canAuthor={canAuthor} onChanged={refresh} /> :
    // The overview owns the table's command input; the input docks at the
    // bottom of the content column (CollectionCommandHost → ColumnDock).
    <Stack gap="none" className="min-w-0">

      <Inline gap="sm" wrap align="center" className="border-t border-border py-4 mb-2" data-testid="library-filters">
        <SearchInput size="sm" value={searchText} onChange={onSearchChange} placeholder="Search assets…" aria-label="Search assets" className="w-64 max-w-full" />
        <Select size="sm" className="w-auto min-w-28" aria-label="Asset kind" value={kind} onChange={(e) => setFilter('kind', e.target.value)} options={[{ value: 'all', label: 'Kind: All' }, ...KIND_ORDER.map((value) => ({ value, label: KIND_LABEL[value] }))]} />
        <Select size="sm" className="w-auto min-w-28" aria-label="Asset tier" value={tier} onChange={(e) => setFilter('tier', e.target.value)} options={[{ value: 'all', label: 'Tier: All' }, ...TIER_ORDER.map((value) => ({ value, label: TIER_LABEL[value] }))]} />
        <Select size="sm" className="w-auto min-w-28" aria-label="Asset status" value={status} onChange={(e) => setFilter('status', e.target.value)} options={[{ value: 'all', label: 'Status: All' }, ...[...new Set(['draft', 'published', 'retired', ...(data?.assets.map((a) => a.lifecycleStatus) ?? []), ...(status === 'all' ? [] : [status])])].map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }))]} />
        <T size="xs" className="ml-auto text-text-tertiary">{data ? `${assets.length} assets` : 'Loading…'}</T>
        <Link to="/iq/runbooks/proposals" className="text-sm text-primary hover:underline">Runbook proposals ↗</Link>
      </Inline>

      {/* See the shared list-page loading pattern comment in QueuePage.tsx:
          the toolbar above stays mounted through every state, and the body
          fills with DataTable's own skeleton rows on first load rather than
          swapping out for a bare LoadingState (which used to drop the table
          header and shove the toolbar's own filter counts around). */}
      {libraryFailure ? (
        <UnavailableNotice
          error={libraryFailure}
          what="the library"
          source={LIBRARY_SOURCE}
          onRetry={refresh}
        />
      ) : !(isLoading && !data) && emptyKind === 'filtered' ? (
        <EmptyState
          title="Nothing matches"
          description="No asset matches these facets. Clear a filter or widen the search."
          actionLabel="Clear filters"
          onAction={() => { cancelPending(); setParams(new URLSearchParams(), { replace: true }); }}
        />
      ) : !(isLoading && !data) && emptyKind === 'catalog-empty' ? (
        <EmptyState
          title="Agent library has no assets yet"
          description="Reusable assets include manually authored prompts, system prompts and evaluators. Procedures live in Runbooks."
          action={(
            <Link to="/iq/runbooks" className="text-xs font-semibold text-primary no-underline hover:underline">
              Open Runbooks →
            </Link>
          )}
        />
      ) : (
        <DataTable<LibraryAsset>
          data={assets}
          columns={columns}
          keyField={(a) => a.id}
          onRowClick={(a) => setOpenId(a.id)}
          frameless
          pageSize={8}
          data-testid="agent-library-table"
          emptyMessage="No assets"
          loading={isLoading && !data}
        />
      )}

      <CollectionCommandHost adapter={adapter} prompts={newPrompts} />
    </Stack>}
    </StackedCatalogLayout>
  );
}

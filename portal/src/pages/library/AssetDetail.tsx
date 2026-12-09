// One asset, in the page beside the list: what it takes and what sits next to it.
//
// The panels answer the questions the list cannot:
//
//   CONTRACT   — what inputs it takes, and crucially which of them are FENCED.
//                A variable's source is the trust boundary, so it is rendered
//                as a badge rather than buried in a schema view.
//   RELATED    — the top-k neighbours, each carrying WHY it is a neighbour.
//                An unexplained similarity list is not actionable.

import { useState } from 'react';
import {
  Card, Chip, ChoiceList, ChoiceRow, ConfirmButton, DetailSection, Inline, InlineAlert, InlinePlaceholder, LoadingState, MetaLine, PageHeader, ProgressBar, Stack, T,
} from '@connorhoehn/ui-components/shared';
import { sendJson } from '../../lib/writeJson';
import { useFetch } from '../../hooks/useFetch';
import { RecordNotFound, UnavailableNotice, isNotFoundError } from '../../components/UnavailableNotice';
import { AssetEvals } from './AssetEvals';
import { AssetWorkbench } from './AssetWorkbench';
import { useSession } from '../../lib/auth';
import { relativeTime } from '../../lib/relativeTime';
import { Link } from 'react-router';
import {
  KIND_HINT, KIND_LABEL, KIND_TONE, SOURCE_HINT, SOURCE_TONE,
  LIBRARY_SOURCE, TIER_HINT, TIER_LABEL, TIER_TONE, evalLabel, isFenced, readinessHint, readinessRows, usageLine,
} from './libraryFormat';
import type { AssetDetail } from './types';

/** The design review that ratified the asset, by its title (the id only while the title loads or cannot be read). */
function RatifyingDesign({ id }: { id: string }) {
  const { data } = useFetch<{ title?: string }>(`/api/designs/${encodeURIComponent(id)}`);
  return (
    <Link to={`/iq/designs/${id}`} className="text-primary no-underline hover:underline">
      {data?.title ?? 'its design review'}
    </Link>
  );
}

/**
 * W-7: rename (the title edits in place) and retire / restore, for those who
 * may author. The composer under the asset takes the same three as a short
 * instruction (LibraryPage); this is the fallback for a click.
 */
function useAssetWrites(id: string, onChanged: () => void) {
  const [error, setError] = useState<string | null>(null);
  const write = async (path: string, method: 'PATCH' | 'POST', body?: unknown) => {
    setError(null);
    try { await sendJson(`/api/library/${encodeURIComponent(id)}${path}`, method, body); onChanged(); }
    catch (err) { setError(err instanceof Error ? err.message : 'The change was refused.'); }
  };
  return {
    rename: (name: string) => write('', 'PATCH', { name }),
    retire: () => write('/retire', 'POST'),
    restore: () => write('/restore', 'POST'),
    error: error ? <InlineAlert tone="error" onDismiss={() => setError(null)} data-testid="asset-write-error">{error}</InlineAlert> : null,
  };
}

export function AssetDetail({ id, onOpenAsset, onBack, canAuthor = false, onChanged }: {
  id: string; onOpenAsset: (id: string) => void; onBack: () => void;
  /** May rename and retire (ManageCanary, the gate Prompt Studio's writes use). */
  canAuthor?: boolean;
  /** The asset changed: the list beside it reads again. */
  onChanged?: () => void;
}) {
  const { data, isLoading, error, refresh } = useFetch<AssetDetail>(`/api/library/${encodeURIComponent(id)}`, 0);
  const writes = useAssetWrites(id, () => { refresh(); onChanged?.(); });
  const { session } = useSession();

  if (error && isNotFoundError(error)) {
    return <RecordNotFound heading="Asset" size="md" title="Asset not found" body={`No library asset has the id "${id}".`} backLabel="All assets" onBack={onBack} />;
  }
  if (error) return <UnavailableNotice error={error} what="this asset" source={LIBRARY_SOURCE} onRetry={refresh} />;
  if (isLoading || !data) return <LoadingState label="Loading…" />;

  const { asset: a, readiness, related } = data;
  const rows = readinessRows(readiness);
  const vars = a.contract?.variables ?? [];
  const fencedCount = vars.filter((v) => isFenced(v.source)).length;
  const retired = a.lifecycleStatus === 'retired';

  return (
    <Stack gap="lg">
      <Stack gap="none">
        {/* The catalog layout's trail band draws the page's one 20px h1; the asset's name is its 14/600 headline, an h2 under it. */}
        <PageHeader
          as="h2"
          size="sm"
          title={a.name}
          {...(canAuthor ? { onTitleChange: (name: string) => { if (name.trim() && name !== a.name) void writes.rename(name); }, titleEditLabel: 'Asset name' } : {})}
          badge={(
            <Inline gap="xs" wrap>
              <Chip tone={KIND_TONE[a.kind]} size="xs" title={KIND_HINT[a.kind]}>{KIND_LABEL[a.kind]}</Chip>
              <Chip tone={TIER_TONE[a.tier]} size="xs" title={TIER_HINT[a.tier]}>{TIER_LABEL[a.tier]}</Chip>
              {retired && <Chip tone="neutral" size="xs" title="Off the shelf: the library, Prompt Studio and Search do not list it">Retired</Chip>}
            </Inline>
          )}
          actions={canAuthor ? (retired
            ? <ConfirmButton label="Restore" question="Put this asset back in the library, Prompt Studio and Search?" confirmLabel="Restore" size="sm" onConfirm={writes.restore} data-testid="asset-restore" />
            : <ConfirmButton label="Retire" question="Retire this asset? The library, Prompt Studio and Search stop listing it; Restore brings it back." confirmLabel="Retire" tone="destructive" size="sm" onConfirm={writes.retire} data-testid="asset-retire" />) : undefined}
          description={a.description}
        />
        {writes.error}
        <MetaLine
          className="mt-1.5"
          items={[`v${a.version}`, a.lifecycleStatus, a.ownerName ?? 'no owner', `updated ${relativeTime(a.updatedAt)}`]}
        />
      </Stack>

      {/* W-7: author, try, evaluate, release and watch it, from here. */}
      <AssetWorkbench assetId={a.id} gate={readiness.gate ?? []} canAuthor={canAuthor && !retired} me={session?.name ?? null} onChanged={() => { refresh(); onChanged?.(); }} />

      <DetailSection
        title="Contract"
        hint={vars.length === 0 ? 'takes no input' : fencedCount > 0 ? `${fencedCount} fenced` : undefined}
      >
        {vars.length === 0 ? (
          <InlinePlaceholder>No variables — the template ships as written.</InlinePlaceholder>
        ) : (
          <Card padding="none">
            {vars.map((v) => (
              <Inline key={v.name} gap="xs" wrap={false} className="items-start gap-2.5 border-b border-border px-3 py-2 last:border-b-0">
                <T size="xs" className="font-mono text-text-primary">{v.name}</T>
                <T size="xs" className="text-text-tertiary">{v.type}</T>
                {v.required && <Chip tone="neutral" size="xs">required</Chip>}
                <T className="flex-1" />
                <Chip tone={SOURCE_TONE[v.source]} size="xs" title={SOURCE_HINT[v.source]}>
                  {isFenced(v.source) ? `⚠ ${v.source}` : v.source}
                </Chip>
              </Inline>
            ))}
          </Card>
        )}
        {fencedCount > 0 && (
          <T size="xs" as="p" className="mt-2 mb-0 leading-relaxed text-text-tertiary">
            Fenced values are wrapped in a labelled block and defanged before they reach the model,
            so they cannot share a channel with the instructions.
          </T>
        )}
        {a.contract?.guardrailId && (
          <T size="xs" as="div" className="mt-2 text-text-tertiary">Guardrail: {a.contract.guardrailId}</T>
        )}
      </DetailSection>

      {/* The gate, as a checklist. A tier is a promise about blast radius, so
          the page shows what that promise costs rather than one verdict. */}
      {rows.length > 0 && (
        <DetailSection
          title="Release readiness"
          hint={readinessHint(readiness)}
        >
          {readiness.releaseBasis === 'simulated' && (
            <InlineAlert tone="warning" className="mb-2">
              Version {a.version} was released on a simulated eval, in development. No model run vouches for it.
            </InlineAlert>
          )}
          <Card padding="none">
            {rows.map((r) => (
              <Inline key={r.label} gap="xs" wrap={false} className="items-center gap-2 border-b border-border px-3 py-2 last:border-b-0">
                {/* A 12px glyph box: px-3 + 12 + gap-2 puts every label on the 32px inset. */}
                <T className={`w-3 shrink-0 text-center ${r.met ? 'text-success' : 'text-danger'}`} aria-hidden>
                  {r.met ? '✓' : '✕'}
                </T>
                <T size="xs" className="text-text-primary">{r.label}</T>
                {r.detail && <T size="xs" className="text-text-tertiary">{r.detail}</T>}
              </Inline>
            ))}
          </Card>
          {a.designReviewId && (
            <T size="xs" as="div" className="mt-2 text-text-tertiary">
              Ratified by&nbsp;
              <RatifyingDesign id={a.designReviewId} />
            </T>
          )}
        </DetailSection>
      )}

      {/* The eval set that produces the pass rate the gate reads. It sits
          directly above Health & usage because "89%" is meaningless until you
          can see which cases produced it. */}
      <DetailSection title="Evals">
        <AssetEvals assetId={a.id} version={a.version} />
      </DetailSection>

      <DetailSection title="Health & usage">
        <Stack gap="sm">
          <div>
            <T size="xs" as="div" className="mb-1 text-text-tertiary">
              Eval pass rate — {evalLabel(a.evalPassRate, readiness.checks.evalSource)}
            </T>
            {readiness.checks.evalSource === 'none' ? (
              <InlinePlaceholder>This server has no eval runner, so no pass rate can vouch for a version above the sandbox tier.</InlinePlaceholder>
            ) : a.evalPassRate != null ? (
              <ProgressBar
                value={Math.round(a.evalPassRate * 100)}
                max={100}
                size="sm"
                showRatio={false}
                color={a.evalPassRate < 0.8 ? 'var(--color-danger)' : undefined}
                aria-label="Eval pass rate"
              />
            ) : (
              <InlinePlaceholder>Never evaluated — which blocks deploy above the sandbox tier.</InlinePlaceholder>
            )}
          </div>
          <T size="xs" as="div" className="text-text-secondary">Used by: {usageLine(a)}</T>
          {a.roles.length > 0 && (
            <Inline gap="xs" wrap>
              <T size="xs" className="text-text-tertiary">For:</T>
              {a.roles.map((r) => <Chip key={r} tone="info" size="xs">{r}</Chip>)}
            </Inline>
          )}
        </Stack>
      </DetailSection>

      {related.length > 0 && (
        <DetailSection title="Related" hint="closest by shared tags, then kind">
          {/* ChoiceRow: name + one line (kind and why it is related). This was
              a two-line label in a ghost `Button`, which the one-box-per-size
              button (2.407.14) clips. */}
          <ChoiceList data-testid="asset-related">
            {related.map((r) => (
              <ChoiceRow
                key={r.asset.id}
                title={r.asset.name}
                description={`${KIND_LABEL[r.asset.kind]} · ${r.reason}`}
                onSelect={() => onOpenAsset(r.asset.id)}
                data-testid={`asset-related-${r.asset.id}`}
              />
            ))}
          </ChoiceList>
        </DetailSection>
      )}
    </Stack>
  );
}

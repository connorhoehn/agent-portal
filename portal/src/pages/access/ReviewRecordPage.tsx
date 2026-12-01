// /access/reviews/:id — one access review campaign (docs/access-tenant-design.md
// A10, lane A2): its standing grants as a table, each with its keep / revoke
// decision. GET /api/access/reviews/:id answers the campaign and the items the
// viewer may see (everything with DecideAccess, otherwise only their own). The
// campaign's owner or an access admin decides an item (`item.can.decide`,
// computed by the server: never their own grant, never twice, never on a
// closed campaign) through ConfirmDialog; a revoke states its reason and
// becomes a pre-approved revocation request revoked at once, which the row
// links to. The campaign closes when every item is decided.
//
// A collection record on the house frame: the shared command composer
// (collection commands over the items — search, filter, refresh, open) docks
// at the bottom like every other access collection; it never decides.

import { ofTotal } from '../../lib/plural';
import {
  Button,
  CheckIcon,
  Chip,
  CloseIcon,
  CollectionToolbar,
  ConfirmDialog,
  DataTable,
  EmptyState,
  FormField,
  Inline,
  InlineAlert,
  LoadingState,
  PageHeader,
  ProgressBar,
  Stack,
  T,
  Textarea,
  type DataTableColumn,
  Link,
} from '@connorhoehn/ui-components/shared';
import { ConfirmButton } from '@connorhoehn/ui-components/shared';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { CollectionCommandPage } from '../../components/collections/CollectionCommandPage';
import { isNotFoundError, UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { useCapabilities } from '../../lib/capabilities';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { relativeTime } from '../../lib/relativeTime';
import { writeJson } from '../../lib/writeJson';
import {
  ACCESS_API,
  TENANT_LABELS,
  filterReviewItems,
  ownReviewStanding,
  reviewDeadlineLabel,
  roleLabel,
  requestHref,
  reviewDecisionProblem,
  reviewItemTitle,
  reviewProgressLabel,
  type AccessReview,
  type AccessReviewItem,
  type ReviewDecision,
  type ReviewRecord,
} from '../../lib/accessRequests';
import { accessCollectionAdapter, resolveAccessTarget } from './accessCollectionCommands';
import { ACCESS_SURFACES } from './accessSurfaces';

const DECISION_OPTIONS = [
  { value: '', label: 'Every item' },
  { value: 'open', label: 'Undecided' },
  { value: 'keep', label: 'Kept' },
  { value: 'revoke', label: 'Revoked' },
];

export default function ReviewRecordPage() {
  const { id } = useParams();
  const { session } = useSession();
  // A new identity or campaign is a new page: no comment or dialog carries across.
  return <ReviewRecord key={`${session?.sub}:${session?.role}:${id}`} id={id ?? ''} />;
}

function ReviewRecord({ id }: { id: string }) {
  const navigate = useNavigate();
  // Who reads every item (DecideAccess: approver, access admin) sees the campaign's progress and its items;
  // a requester reads only their own standing (UX walk D: "2 of 4 decided" over an empty table).
  const { can, ready } = useCapabilities();
  const reviewer = ready && can('DecideAccess');
  const { data, error, isLoading, refresh } = useFetch<ReviewRecord>(id ? `${ACCESS_API}/reviews/${encodeURIComponent(id)}` : null);
  const [query, setQuery] = useState('');
  const [decision, setDecision] = useState('');
  const [pending, setPending] = useState<{ item: AccessReviewItem; decision: ReviewDecision } | null>(null);
  const [comment, setComment] = useState('');
  const [closeReason, setCloseReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  useCrumbLabel(id, data ? data.review.title : null);
  const back = { label: 'Reviews', to: '/access/reviews', onClick: (e: { preventDefault: () => void }) => { e.preventDefault(); navigate('/access/reviews'); } };

  const all = data?.items ?? [];
  const rows = filterReviewItems(all, query, decision);
  const adapter = accessCollectionAdapter('review', {
    setQuery, setFilter: setDecision, refresh,
    open(target) {
      if (!data || error) throw new Error('Wait for the campaign to load before opening an item.');
      const item = resolveAccessTarget(target, rows.map((row) => ({ ...row, title: reviewItemTitle(row) })));
      if (item.revocationRequestId) { navigate(requestHref(item.revocationRequestId)); return `Opened the revocation for ${reviewItemTitle(item)}. Nothing was decided.`; }
      setQuery(item.user.displayName);
      return `Showing ${reviewItemTitle(item)}. Nothing was decided.`;
    },
  });

  if (error && !data) {
    return (
      <Stack gap="md" data-testid="access-review-missing">
        <PageHeader density="compact" title="Review" back={back} />
        {isNotFoundError(error) || /404|not found/i.test(error) ? (
          <EmptyState testId="access-review-unavailable" align="start" title="Campaign not found" description="No review campaign is here. It may have been removed." />
        ) : (
          <UnavailableNotice error={error} what="this review campaign" source="Campaigns are read from access_reviews" onRetry={refresh} />
        )}
      </Stack>
    );
  }
  if (!data) return <LoadingState label={isLoading ? 'Loading campaign…' : 'Loading…'} />;
  const review: AccessReview = data.review;

  async function decide() {
    if (!pending) return;
    const { item, decision: d } = pending;
    setPending(null); setBusy(true); setNotice(null);
    const res = await writeJson<{ review: AccessReview; item: AccessReviewItem }>(
      `${ACCESS_API}/reviews/${encodeURIComponent(review.id)}/items/${encodeURIComponent(item.id)}/decide`, 'POST',
      // A last role was named in the confirmation (ledger AC-4); the server refuses it otherwise.
      { decision: d, ...(comment.trim() ? { comment: comment.trim() } : {}), ...(d === 'revoke' && item.lastRole ? { lastRole: 'confirmed' } : {}) });
    setBusy(false);
    if (!res.ok) { setNotice({ tone: 'error', text: res.error ?? `The server refused (HTTP ${res.status}). Nothing changed.` }); refresh(); return; }
    setComment('');
    setNotice({ tone: 'success', text: d === 'keep'
      ? `Kept ${reviewItemTitle(item)}.`
      : `Revoked ${reviewItemTitle(item)} through a revocation request; their sessions end at their next request.` });
    refresh();
  }

  async function closeEarly() {
    setBusy(true); setNotice(null);
    const res = await writeJson(`${ACCESS_API}/reviews/${encodeURIComponent(review.id)}/close`, 'POST', { reason: closeReason.trim() });
    setBusy(false);
    if (!res.ok) { setNotice({ tone: 'error', text: res.error ?? `The server refused (HTTP ${res.status}). Nothing changed.` }); refresh(); return; }
    setCloseReason('');
    setNotice({ tone: 'success', text: 'Campaign closed. The grants nobody decided stay as they are.' });
    refresh();
  }

  const columns: DataTableColumn<AccessReviewItem>[] = [
    { key: 'user', header: 'Person', sortable: true, compare: (a, b) => a.user.displayName.localeCompare(b.user.displayName), render: (i) => i.user.displayName },
    { key: 'role', header: 'Role', width: '144px', render: (i) => <T size="sm">{roleLabel(i.role)}</T> },
    {
      key: 'decision', header: 'Decision', width: '112px',
      render: (i) => (i.decision ? <Chip tone={i.decision === 'keep' ? 'success' : 'warning'} size="xs">{i.decision === 'keep' ? 'kept' : 'revoked'}</Chip> : i.lastRole ? <Chip tone="caution" size="xs" title="Revoking it leaves them no role anywhere">only role</Chip> : <Chip tone="info" size="xs">undecided</Chip>),
    },
    { key: 'decidedBy', header: 'Decided by', render: (i) => i.decidedBy?.displayName ?? <T size="xs" tone="tertiary">—</T> },
    { key: 'comment', header: 'Comment', render: (i) => (i.comment ? <T size="sm" tone="secondary" title={i.comment} className="block max-w-[20rem] truncate">{i.comment}</T> : <T size="xs" tone="tertiary">—</T>) },
    {
      key: 'revocation', header: 'Revocation', width: '112px',
      // The revocation request as the cell's one link (an SPA navigation): an
      // item is decided in its row, so only a revoked item has a page to open.
      render: (i) => (i.revocationRequestId
        ? <Link href={requestHref(i.revocationRequestId)} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(requestHref(i.revocationRequestId!)); }}
            data-testid={`access-review-revocation-${i.id}`}><T size="sm">View revocation</T></Link>
        : <T size="xs" tone="tertiary">—</T>),
    },
    { key: 'decidedAt', header: 'Decided', numeric: true, render: (i) => (i.decidedAt ? relativeTime(i.decidedAt) : '—') },
  ];
  const anyDecidable = all.some((i) => i.can.decide);
  const commentProblem = pending ? reviewDecisionProblem(pending.decision, comment) : null;

  const page = ACCESS_SURFACES.review;
  return (
    <CollectionCommandPage data-testid="access-review-record" title={review.title} back={back}
      description={`${TENANT_LABELS[review.tenant] ?? review.tenant} · opened ${relativeTime(review.openedAt)}${review.owner ? ` by ${review.owner.displayName}` : ''}${review.closedAt ? ` · closed ${relativeTime(review.closedAt)}` : reviewDeadlineLabel(review) ? ` · ${reviewDeadlineLabel(review)}` : ''}`}>
      <Stack gap="none" className="min-h-0 min-w-0 flex-1">
        <Stack gap="md" className="min-h-0 flex-1 overflow-auto px-[var(--ui-page-gutter)]">
          {!reviewer && <EmptyState align="start" testId="access-review-own-standing" {...ownReviewStanding(all)} />}
          {reviewer && <ProgressBar size="sm" value={review.progress.decided} max={Math.max(review.progress.total, 1)} completeTone="success"
            label={<T size="sm">{review.status === 'closed' ? (review.progress.decided < review.progress.total ? 'Closed early' : 'Closed: every item decided') : `Progress${reviewDeadlineLabel(review) ? ` · ${reviewDeadlineLabel(review)}` : ''}`}</T>}
            valueLabel={`${reviewProgressLabel(review.progress)} · ${review.progress.kept} kept · ${review.progress.revoked} revoked`}
            data-testid="access-review-progress" aria-label={reviewProgressLabel(review.progress)} />}
          {reviewer && <CollectionToolbar {...{
            label: 'Review item filters',
            search: { value: query, onChange: setQuery, placeholder: 'Search items', 'aria-label': 'Search review items' },
            filters: [{ id: 'decision', label: 'Decision', value: decision, onChange: setDecision, options: DECISION_OPTIONS }],
            summary: `${ofTotal(rows.length, all.length, 'item')}`,
            notices: [review.can.decide
              ? 'Keep or revoke each grant. A revoke removes it at once through a pre-approved revocation request; nobody decides their own grant.'
              : `${page.description} Only the campaign’s owner or an access admin decides; you see ${all.length ? 'the items you may see' : 'no item of yours here'}.`],
            onRefresh: refresh, refreshing: isLoading,
          }} />}
          {review.status === 'open' && review.can.decide && (
            <Inline gap="sm" align="end" wrap data-testid="access-review-close">
              <FormField label="Close early" hint="Undecided grants stay as they are. At least 10 characters; recorded in the trail.">
                {(wiring) => <Textarea {...wiring} rows={1} value={closeReason} placeholder="Why the campaign ends now" onChange={(e) => setCloseReason(e.target.value)} data-testid="access-review-close-reason" />}
              </FormField>
              <ConfirmButton label="Close campaign" question={`Close ${review.title} with ${review.progress.total - review.progress.decided} grants undecided?`} confirmLabel="Close it" cancelLabel="Keep it open"
                tone="destructive" actionKind="cancel" busy={busy} disabled={closeReason.trim().length < 10} onConfirm={() => closeEarly()} data-testid="access-review-close-submit" />
            </Inline>
          )}
          {notice && <InlineAlert tone={notice.tone} onDismiss={() => setNotice(null)} data-testid="access-review-notice">{notice.text}</InlineAlert>}
          {(reviewer || all.length > 0) && <DataTable narrow
            data-testid="access-review-items"
            data={rows}
            columns={columns}
            keyField={(i) => i.id}
            pageSize={50}
            staticRows="An item is decided in its row (Keep or Revoke); a revoked item links its revocation request in the Revocation column."

            {...(anyDecidable ? {
              rowActions: (i: AccessReviewItem) => (i.can.decide ? (
                <Inline gap="xs" wrap={false}>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setComment(''); setPending({ item: i, decision: 'keep' }); }} data-testid={`access-review-keep-${i.id}`}><CheckIcon />Keep</Button>
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => { setComment(''); setPending({ item: i, decision: 'revoke' }); }} data-testid={`access-review-revoke-${i.id}`}><CloseIcon />Revoke</Button>
                </Inline>
              ) : null),
            } : {})}
            emptyMessage={query.trim() || decision ? 'No item matches this search and decision.' : 'No standing grant is in this campaign.'}
          />}
        </Stack>
        <CollectionCommandHost adapter={adapter} disabled={busy} />
      </Stack>
      <ConfirmDialog
        open={!!pending}
        title={pending?.decision === 'revoke' ? `Revoke ${pending ? reviewItemTitle(pending.item) : ''}?` : `Keep ${pending ? reviewItemTitle(pending.item) : ''}?`}
        body={pending?.decision === 'revoke'
          ? `${pending.item.lastRole ? `This is ${pending.item.user.displayName}’s only role: after it they cannot sign in to any workspace until someone grants them a role again. ` : ''}${pending.item.user.displayName} loses ${roleLabel(pending.item.role)} in ${TENANT_LABELS[pending.item.tenant]} at once, and every session they hold is signed out at its next request. A pre-approved revocation request records it.`
          : pending ? `${pending.item.user.displayName} keeps ${roleLabel(pending.item.role)} in ${TENANT_LABELS[pending.item.tenant]}. The decision is recorded on the campaign.` : ''}
        confirmLabel={pending?.decision === 'revoke' ? (pending.item.lastRole ? 'Revoke their only role' : 'Revoke') : 'Keep'}
        confirmDisabled={!!commentProblem}
        cancelLabel="Not now"
        tone={pending?.decision === 'revoke' ? 'destructive' : 'info'}
        onConfirm={() => void decide()}
        onCancel={() => setPending(null)}
      >
        <FormField label="Comment" hint={pending?.decision === 'revoke' ? 'Required: it becomes the revocation’s reason, sent to the person.' : 'Optional; recorded on the item.'} required={pending?.decision === 'revoke'}>
          {(wiring) => <Textarea {...wiring} rows={2} value={comment} onChange={(e) => setComment(e.target.value)} data-testid="access-review-comment" />}
        </FormField>
      </ConfirmDialog>
    </CollectionCommandPage>
  );
}

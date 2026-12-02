// /access/reviews/:id — one access review campaign (docs/access-tenant-design.md
// A10, lane A2): its standing grants as a table, each with its keep / revoke
// decision. GET /api/access/reviews/:id answers the campaign and the items the
// viewer may see (everything with DecideAccess, otherwise only their own). The
// campaign's owner or an access admin decides an item (`item.can.decide`,
// computed by the server: never their own grant, never twice, never on a
// closed campaign) in the item's own row (ledger AC-6): Keep confirms in place,
// Revoke opens its reason field in the row and confirms in place; a revoke states its reason and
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
  DataTable,
  EmptyState,
  FormField,
  Inline,
  InlineAlert,
  Input,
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
  REVIEW_SCOPE,
  TENANT_LABELS,
  filterReviewItems,
  ownReviewStanding,
  reviewDeadlineLabel,
  roleLabel,
  requestHref,
  reviewDecisionBody, reviewDecisionProblem,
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
  // The row whose Keep or Revoke is open: its comment and confirmation sit on their own line under
  // that row, so the question never widens the table (ledger AC-7).
  const [deciding, setDeciding] = useState<{ item: AccessReviewItem; decision: ReviewDecision } | null>(null);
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

  async function decide(item: AccessReviewItem, d: ReviewDecision) {
    setDeciding(null); setBusy(true); setNotice(null);
    const res = await writeJson<{ review: AccessReview; item: AccessReviewItem }>(
      `${ACCESS_API}/reviews/${encodeURIComponent(review.id)}/items/${encodeURIComponent(item.id)}/decide`, 'POST',
      // A last role was named in the confirmation (ledger AC-4); the server refuses it otherwise.
      reviewDecisionBody(d, comment, !!item.lastRole));
    setBusy(false);
    if (!res.ok) { setNotice({ tone: 'error', text: res.error ?? `The server refused (HTTP ${res.status}). Nothing changed.` }); refresh(); return; }
    setNotice({ tone: 'success', text: d === 'keep'
      ? `Kept ${reviewItemTitle(item)}${comment.trim() ? ', with your comment in the trail' : ''}.`
      : `Revoked ${reviewItemTitle(item)} through a revocation request; their sessions end at their next request.` });
    setComment('');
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
  const commentProblem = deciding ? reviewDecisionProblem(deciding.decision, comment) : null;
  const DECIDE_LINE = ':decide';
  const open = (i: AccessReviewItem, d: ReviewDecision) => { if (deciding?.item.id !== i.id) setComment(''); setDeciding({ item: i, decision: d }); };
  // The decide line: a child row of the same table, one cell across every column.
  const decideLine = (i: AccessReviewItem, d: ReviewDecision) => (d === 'revoke' ? (
    <Inline gap="xs" align="center" wrap data-testid={`access-review-revoke-row-${i.id}`}>
      <Input size="sm" className="w-72" value={comment} placeholder="Why (sent to them)" aria-label={`Reason to revoke ${reviewItemTitle(i)}`}
        onChange={(e) => setComment(e.target.value)} data-testid="access-review-comment" />
      <ConfirmButton size="sm" label={<><CloseIcon />{i.lastRole ? 'Revoke their only role' : 'Revoke'}</>}
        question={i.lastRole
          ? `Revoke ${i.user.displayName}’s only role? They cannot sign in anywhere until granted one again.`
          : `Revoke ${roleLabel(i.role)} in ${TENANT_LABELS[i.tenant]} from ${i.user.displayName} now?`}
        confirmLabel="Revoke" cancelLabel="Not now" tone="destructive" actionKind="reject" busy={busy} disabled={!!commentProblem}
        onConfirm={() => decide(i, 'revoke')} data-testid={`access-review-revoke-confirm-${i.id}`} />
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDeciding(null)}>Cancel</Button>
    </Inline>
  ) : (
    <Inline gap="xs" align="center" wrap data-testid={`access-review-keep-row-${i.id}`}>
      <Input size="sm" className="w-72" value={comment} placeholder="Why it stays (optional, in the trail)" aria-label={`Comment on keeping ${reviewItemTitle(i)}`}
        onChange={(e) => setComment(e.target.value)} data-testid="access-review-comment" />
      <ConfirmButton size="sm" variant="secondary" label={<><CheckIcon />Keep</>}
        question={`Keep ${roleLabel(i.role)} for ${i.user.displayName}?`} confirmLabel="Keep" cancelLabel="Not now"
        actionKind="approve" busy={busy} onConfirm={() => decide(i, 'keep')} data-testid={`access-review-keep-confirm-${i.id}`} />
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDeciding(null)}>Cancel</Button>
    </Inline>
  ));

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
              ? `Keep or revoke each grant in its row. A revoke removes it at once through a pre-approved revocation request; nobody decides their own grant. ${REVIEW_SCOPE}`
              : `${page.description} Only the campaign’s owner or an access admin decides; you see ${all.length ? 'the items you may see' : 'no item of yours here'}. ${REVIEW_SCOPE}`],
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
            staticRows="An item is decided from its row: Keep or Revoke opens a line under it for the comment and the question; a revoked item links its revocation request in the Revocation column."

            {...(anyDecidable ? {
              rowActions: (i: AccessReviewItem) => (i.can.decide && !i.id.endsWith(DECIDE_LINE) ? (
                <Inline gap="xs" wrap={false}>
                  <Button size="sm" variant="secondary" disabled={busy} aria-pressed={deciding?.item.id === i.id && deciding.decision === 'keep'}
                    onClick={() => open(i, 'keep')} data-testid={`access-review-keep-${i.id}`}><CheckIcon />Keep</Button>
                  <Button size="sm" variant="danger" disabled={busy} aria-pressed={deciding?.item.id === i.id && deciding.decision === 'revoke'}
                    onClick={() => open(i, 'revoke')} data-testid={`access-review-revoke-${i.id}`}><CloseIcon />Revoke</Button>
                </Inline>
              ) : null),
              rowChildren: (i: AccessReviewItem) => (deciding?.item.id === i.id ? [{ ...i, id: `${i.id}${DECIDE_LINE}` }] : undefined),
              expandedKeys: deciding ? [deciding.item.id] : [],
              onExpandedChange: (keys: string[]) => { if (deciding && !keys.includes(deciding.item.id)) setDeciding(null); },
              childColumns: { user: { colSpan: columns.length, render: (_child: AccessReviewItem, parent: AccessReviewItem) => (deciding ? decideLine(parent, deciding.decision) : null) } },
            } : {})}
            emptyMessage={query.trim() || decision ? 'No item matches this search and decision.' : 'No standing grant is in this campaign.'}
          />}
        </Stack>
        <CollectionCommandHost adapter={adapter} disabled={busy} />
      </Stack>
    </CollectionCommandPage>
  );
}

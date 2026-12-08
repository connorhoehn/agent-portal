// /access/requests/:id — one request: its
// approval chain, the decision controls the actor may use NOW (`can.decide`,
// computed by the server from the live approver resolver and the two row rules:
// nobody decides their own request, a step is decided once), Withdraw for the
// requester or beneficiary (`can.withdraw`), the separation-of-duties check and
// the request's audit events.
//
// The conversation (decision A8) is the request's thread `access:req:<id>`,
// shown in the shell's right pane with ONE composer docked at the bottom of the
// content column — the team scorecard's arrangement.
// The gateway admits the thread to whoever
// passes this record's read rule now (the requester, the beneficiary, the
// beneficiary's manager, live approvers and past deciders, access admins —
// middleware lib/access/thread.ts) standing in `access`, and posts under
// ViewAccess, the same authority as reading. The page mounts the conversation
// only once the record has loaded, so it never subscribes to a request the
// server answered 404.
//
// Lane A2: when a blocking separation-of-duties conflict applies now and no
// override is recorded, an access admin (`can.overrideSod`, ManageAccessPolicy,
// never a party) records one with a reason of at least 20 characters — an
// approved request then provisions. An active grant shows Revoke to whoever
// holds ProvisionAccess (`can.revoke`), with its reason a field on the page.
// Every decision confirms in place (ConfirmButton, ledger AC-5): no dialog. A
// revocation created by an access review says which campaign it came from.
//
// Ledger AC-3: an ended grant says when it was revoked or ended, never
// "Expires in"; a live one counts down by the server's clock. Inside its
// warning window a party (or an access admin) asks to renew it in place: the
// renewal is a new request through the same approval, and each record links
// to the other.

import { plural } from '../../lib/plural';
import { SidePane } from '@connorhoehn/ui-components';
import {
  Button,
  CheckIcon,
  Chip,
  CloseIcon,
  CommentIcon,
  ConfirmButton,
  DataTable,
  DetailSection,
  EmptyState,
  FormField,
  Inline,
  InlineAlert,
  KeyValue,
  LoadingState,
  Stack,
  T,
  Textarea,
  WorkflowStepper,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { useCallback, useState, type ComponentProps, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { isNotFoundError, UnavailableNotice } from '../../components/UnavailableNotice';
import { CollectionRecordFrame } from '../../components/collections/CollectionRecordFrame';
import { ACCESS_SURFACES } from './accessSurfaces';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { ConversationComposer } from '../../lib/conversationComposer';
import { ConversationOwner, ConversationThread, type ConversationRuntime } from '../../components/chat/ConversationThread';
import { OFFLINE_REASON } from '../../components/chat/chatConnection';
import { useCapabilities } from '../../lib/capabilities';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { relativeTime } from '../../lib/relativeTime';
import { writeJson } from '../../lib/writeJson';
import {
  ACCESS_API,
  DURATION_LABELS,
  KIND_LABELS,
  STEP_KIND_LABELS,
  TENANT_LABELS,
  chainSteps,
  currentStep,
  eligibleLabel,
  escalationLabel,
  requestTitle,
  requestsLanding,
  statusLabel,
  statusTone,
  stepTone,
  type AccessEvent,
  type AccessRequest,
  type Decision,
  type ItemsResponse,
  type RequestStep,
  overrideProblem,
  reviewHref,
  requestHref,
  expiryLine,
  JUSTIFICATION_MIN,
  TERMINAL,
} from '../../lib/accessRequests';
import { EVENT_COLUMNS } from './accessColumns';

/** Why a reader cannot post: ViewAccess is the thread's write authority. */
export const THREAD_READ_ONLY = 'Your current role cannot post to request discussions.';
/** Said on the composer while the record (and so the thread) is still loading. */
export const THREAD_LOADING = 'The discussion opens once the request has loaded.';

const stepColumns = (status: AccessRequest['status']): DataTableColumn<RequestStep>[] => [
  { key: 'step', header: 'Step', numeric: true, width: '64px', render: (s) => s.step },
  { key: 'kind', header: 'Approver', render: (s) => STEP_KIND_LABELS[s.kind] ?? s.kind },
  { key: 'status', header: 'Status', width: '128px', render: (s) => <Chip tone={stepTone(s.status)} size="xs">{statusLabel(s.status)}</Chip> },
  {
    key: 'who', header: 'Decided by / eligible',
    render: (s) => (
      <Inline gap="xs" align="center" wrap={false}>
        <T size="sm" title={eligibleLabel(s, status)} className="block max-w-[16rem] truncate">{eligibleLabel(s, status)}</T>
        {s.escalated && !s.decidedBy && <Chip tone="caution" size="xs" title={s.escalated}>escalated</Chip>}
      </Inline>
    ),
  },
  { key: 'decidedAt', header: 'Decided', numeric: true, render: (s) => (s.decidedAt ? relativeTime(s.decidedAt) : '—') },
  { key: 'comment', header: 'Comment', render: (s) => (s.comment ? <T size="sm" tone="secondary" title={s.comment} className="block max-w-[20rem] truncate">{s.comment}</T> : <T size="xs" tone="tertiary">—</T>) },
];

const DECISION_LABELS: Record<Decision, string> = { approve: 'approve', reject: 'reject', info: 'request information' };

export default function RequestRecordPage() {
  const { id } = useParams();
  const { session } = useSession();
  // A new identity or request is a new page: no comment or dialog carries across.
  return <RequestRecord key={`${session?.sub}:${session?.role}:${id}`} id={id ?? ''} />;
}

function RequestRecord({ id }: { id: string }) {
  const navigate = useNavigate();
  const { session } = useSession();
  const { data: request, error, isLoading, refresh } = useFetch<AccessRequest>(id ? `${ACCESS_API}/requests/${encodeURIComponent(id)}` : null);
  const audit = useFetch<ItemsResponse<AccessEvent>>(request?.can.viewAudit ? `${ACCESS_API}/audit?requestId=${encodeURIComponent(id)}` : null);
  const [comment, setComment] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [revokeReason, setRevokeReason] = useState('');
  const [renewWhy, setRenewWhy] = useState('');
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { can, ready } = useCapabilities();
  const maySend = can('ViewAccess');
  // The list rail (ledger S-13): the viewer's own requests list, as the Requests page lands on it, beside the record.
  const listScope = ready ? requestsLanding({ admin: can('ManageAccessCatalog'), decides: can('DecideAccess') }).scope : null;
  const list = useFetch<ItemsResponse<AccessRequest>>(listScope ? `${ACCESS_API}/requests?scope=${listScope}` : null, 30_000);
  const [query, setQuery] = useState('');
  const [conversation, setConversationState] = useState<ConversationRuntime | null>(null);
  const setConversation = useCallback((next: ConversationRuntime | null) => setConversationState(next), []);
  useCrumbLabel(id, request ? requestTitle(request) : null);
  // One record frame (ledger S-13): the requests list as the flush list rail, the record beside it, the discussion
  // in the far-right pane — the shape of the policy record.
  const listed = list.data?.items ?? [];
  const railItems = request && !listed.some((r) => r.id === request.id) ? [request, ...listed] : listed;
  const needle = query.trim().toLowerCase();
  const shown = needle ? railItems.filter((r) => `${requestTitle(r)} ${r.beneficiary.displayName}`.toLowerCase().includes(needle)) : railItems;
  const frame = (record: ReactNode, extra: Partial<ComponentProps<typeof CollectionRecordFrame>> = {}) => (
    <CollectionRecordFrame
      title={ACCESS_SURFACES.requests.title}
      listTitle="Requests"
      listLabel="requests"
      {...(list.data ? { count: railItems.length } : {})}
      search={{ value: query, onChange: setQuery, placeholder: 'Find a request' }}
      groups={[{ id: 'open', title: 'Open', count: railItems.filter((r) => !TERMINAL.has(r.status)).length }, { id: 'closed', title: 'Closed', count: railItems.filter((r) => TERMINAL.has(r.status)).length }]}
      rows={shown.map((r) => ({ id: r.id, groupId: TERMINAL.has(r.status) ? 'closed' : 'open', title: requestTitle(r), subline: `${r.beneficiary.displayName} · ${statusLabel(r.status)}` }))}
      currentId={id}
      onOpen={(next) => navigate(requestHref(next))}
      loading={list.isLoading && !list.data}
      error={list.error && !list.data ? list.error : null}
      onRetry={list.refresh}
      railType="app"
      data-testid="access-request-explorer"
      {...extra}
    >
      {record}
    </CollectionRecordFrame>
  );

  const thread = request?.thread ?? `access:req:${id}`;
  const title = request ? `${requestTitle(request)} discussion` : 'Request discussion';
  const pane = (
    <SidePane title="Discussion" subtitle={request ? requestTitle(request) : 'This request'} paneId="access-request" closeLabel="Collapse request discussion" data-testid="access-request-thread-pane">
      <Stack gap="none" className="min-h-0 flex-1" data-testid="access-request-thread">
        {conversation ? (
          <ConversationThread key={conversation.channel} conversation={conversation} title={title} input="below" notices
            readOnlyReason={maySend ? null : THREAD_READ_ONLY} reactions={maySend}
            emptyState={<EmptyState testId="access-request-thread-empty" align="start" title="No messages yet"
              description="One thread per request, for the requester, the beneficiary, the approvers and access admins." />}
            data-testid="access-request-thread-panel" />
        ) : <LoadingState label="Loading discussion…" />}
      </Stack>
    </SidePane>
  );
  const composer = conversation ? (
    <ConversationComposer channel={conversation.channel} chat={conversation.chat} context={{ kind: 'conversation', id: thread, title }}
      capabilities={{ maySend, readOnlyReason: THREAD_READ_ONLY }}
      offline={conversation.connected ? null : OFFLINE_REASON}
      identity={{ userId: conversation.userId, displayName: conversation.displayName }} reply={conversation.quote}
      offModes={{ agent: 'Requests have no agent', terminal: 'Requests have no terminal' }}
      label="Request discussion" inputLabel="Message the request discussion" presentation="compact"
      modePlaceholders={{ chat: 'Message the request discussion…' }}
      data-testid="access-request-composer-dock" composerTestId="access-request-composer" />
  ) : (
    <ConversationComposer channel={null} context={{ kind: 'conversation', id: thread, title }}
      capabilities={{ maySend: false, readOnlyReason: THREAD_LOADING }} disabled persistDraft={false}
      offModes={{ agent: 'Requests have no agent', terminal: 'Requests have no terminal' }}
      label="Request discussion" inputLabel="Message the request discussion" presentation="compact"
      modePlaceholders={{ chat: THREAD_LOADING }}
      data-testid="access-request-composer-dock" composerTestId="access-request-composer" />
  );

  if (error && !request) {
    return (
      frame(<Stack gap="md" data-testid="access-request-missing">
        {isNotFoundError(error) || /404|not found/i.test(error) ? (
          <EmptyState testId="access-request-unavailable" align="start" title="Request not found"
            description={`There is no request here that you may read. You can read a request you made or benefit from, one you may decide, or any as an access admin.`} />
        ) : (
          <UnavailableNotice error={error} what="this request" source="Requests are read from access_requests" onRetry={refresh} />
        )}
      </Stack>)
    );
  }
  if (!request) return frame(<LoadingState label={isLoading ? 'Loading request…' : 'Loading…'} />);

  const step = currentStep(request);
  const mayDecide = request.can.decide && !!step;
  // A delegate decides for their delegator (2026-10-14): the hint says for whom.
  const onBehalfOf = step?.eligible.find((p) => p.id === session?.sub)?.onBehalfOf ?? null;

  // Ledger AC-4: a question waits on the requester or the person it is for; their answer returns the step to its approver.
  const asking = step?.status === 'info-requested' ? step : null;
  const mayAnswer = !!asking && !!session?.sub && (session.sub === request.requester.id || session.sub === request.beneficiary.id);
  async function sendAnswer() {
    setBusy(true); setWriteError(null); setNotice(null);
    const res = await writeJson<AccessRequest>(`${ACCESS_API}/requests/${encodeURIComponent(request!.id)}/steps/${asking!.step}/answer`, 'POST', { answer: answer.trim() });
    setBusy(false);
    if (!res.ok) { setWriteError(res.error ?? `The server refused (HTTP ${res.status}). Nothing changed.`); refresh(); return; }
    setAnswer('');
    setNotice(`Answer sent. Step ${asking!.step} is back with ${asking!.decidedBy?.displayName ?? 'its approver'} to decide.`);
    refresh(); audit.refresh();
  }

  async function renew() {
    setBusy(true); setWriteError(null); setNotice(null);
    const res = await writeJson<AccessRequest>(`${ACCESS_API}/requests/${encodeURIComponent(request!.id)}/renew`, 'POST', { justification: renewWhy.trim(), duration: request!.duration });
    setBusy(false);
    if (!res.ok || !res.data) { setWriteError(res.error ?? `The server refused (HTTP ${res.status}). Nothing changed.`); refresh(); return; }
    setRenewWhy('');
    navigate(requestHref(res.data.id));
  }

  async function act(kind: Decision | 'withdraw' | 'override' | 'keep-blocked' | 'revoke') {
    setBusy(true); setWriteError(null); setNotice(null);
    const base = `${ACCESS_API}/requests/${encodeURIComponent(request!.id)}`;
    const res = kind === 'withdraw' ? await writeJson<AccessRequest>(`${base}/withdraw`, 'POST')
      : kind === 'override' ? await writeJson<AccessRequest>(`${base}/sod-override`, 'POST', { reason: overrideReason.trim() })
      : kind === 'keep-blocked' ? await writeJson<AccessRequest>(`${base}/sod-override`, 'POST', { reason: overrideReason.trim(), decision: 'reject' })
      : kind === 'revoke' ? await writeJson<AccessRequest>(`${base}/revoke`, 'POST', { reason: revokeReason.trim() })
      : await writeJson<AccessRequest>(`${base}/steps/${step!.step}/decide`, 'POST', { decision: kind, comment: comment.trim() });
    setBusy(false);
    if (!res.ok) { setWriteError(res.error ?? `The server refused (HTTP ${res.status}). Nothing changed.`); refresh(); return; }
    if (kind === 'override' || kind === 'keep-blocked') {
      setOverrideReason('');
      setNotice(kind === 'keep-blocked' ? 'Rejected; the policy stands and nothing was granted.'
        : res.data?.status === 'active' ? 'Override recorded; the request is provisioned.'
        : res.data?.status === 'submitted' ? 'Override recorded; the request goes to its approvers.' : 'Override recorded.');
    } else if (kind === 'revoke') {
      setRevokeReason('');
      setNotice('Access revoked. Every session the beneficiary holds is signed out at its next request.');
    } else {
      setComment('');
      setNotice(kind === 'withdraw' ? 'Request withdrawn.' : `Recorded: ${DECISION_LABELS[kind]} on step ${step!.step}.`);
    }
    refresh(); audit.refresh();
  }

  const overrideBlocked = overrideProblem(overrideReason);
  const headerActions = [
    request.can.withdraw && <ConfirmButton key="withdraw" label="Withdraw" question="Withdraw this request? Nothing is provisioned." confirmLabel="Withdraw" cancelLabel="Keep it"
      tone="destructive" variant="secondary" actionKind="cancel" busy={busy} onConfirm={() => act('withdraw')} data-testid="access-request-withdraw" />,
  ].filter(Boolean);

  return frame(
    <Stack gap="md" className="min-w-0" data-testid="access-request-record">
        {/* The view's title stays "Requests"; the request's own headline is the record's first heading (as the policy record). */}
        {writeError && <InlineAlert tone="error" onDismiss={() => setWriteError(null)}>{writeError}</InlineAlert>}
        {notice && <InlineAlert tone="success" onDismiss={() => setNotice(null)}>{notice}</InlineAlert>}

        <DetailSection variant="heading" first title={requestTitle(request)} data-testid="access-request-summary"
          hint={<Chip tone={statusTone(request.status)} size="xs">{statusLabel(request.status)}</Chip>}
          description={`Requested by ${request.requester.displayName} ${relativeTime(request.submittedAt)}`}>
          {/* grid: 12px labels over 14px values (T size="sm"), the app's 12/14 scale. */}
          <KeyValue layout="grid" items={[
            { label: 'For', value: <T size="sm">{request.beneficiary.displayName}</T> },
            { label: request.kind === 'revocation' ? 'Revoked by' : 'Asked by', value: <T size="sm">{request.requester.displayName}</T> },
            { label: request.kind === 'revocation' ? 'Grant' : 'Item', value: <T size="sm">{`${request.item.title} · ${KIND_LABELS[request.item.kind]} · ${TENANT_LABELS[request.item.tenant] ?? request.item.tenant}`}</T> },
            ...(request.kind === 'revocation' ? [{
              label: 'From review',
              value: request.reviewId
                ? <Button size="sm" variant="link" onClick={() => navigate(reviewHref(request.reviewId!))} data-testid="access-request-review-link">Open the review campaign</Button>
                : <T size="sm" tone="tertiary">—</T>,
            }] : [
              { label: 'Duration', value: <T size="sm">{DURATION_LABELS[request.duration] ?? request.duration}</T> },
              ...(request.entryRole ? [{ label: 'Also grants', value: <T size="sm" data-testid="access-request-entry-role">{`${request.entryRole.title}, so the item can be used`}</T> }] : []),
              { label: TERMINAL.has(request.status) ? 'Ended' : 'Expires', value: <T size="sm" tone={request.expiresAt || TERMINAL.has(request.status) ? undefined : 'tertiary'} data-testid="access-request-expiry">{expiryLine(request, relativeTime)}</T> },
              ...(request.renewsRequestId ? [{ label: 'Renews', value: <Button size="sm" variant="link" onClick={() => navigate(requestHref(request.renewsRequestId!))} data-testid="access-request-renews-link">Open the grant it continues</Button> }] : []),
              ...(request.renewal?.requestId ? [{ label: 'Renewal', value: <Button size="sm" variant="link" onClick={() => navigate(requestHref(request.renewal!.requestId!))} data-testid="access-request-renewal-link">Open the renewal</Button> }] : []),
            ]),
            // The justification is prose an approver reads first: it wraps
            // inside its cell (KeyValue's value cell truncates by default,
            // which cut it off mid-word at the Discussion pane's edge).
            { label: 'Why', value: <T as="p" size="sm" wrap className="m-0 whitespace-normal break-words" data-testid="access-request-justification">{request.justification}</T> },
          ]} />
        </DetailSection>

        <DetailSection variant="heading" title="Approval chain" hint={plural(request.steps.length, 'step')} data-testid="access-request-chain">
          <Stack gap="md">
            <WorkflowStepper size="compact" steps={chainSteps(request.steps)} aria-label={step ? `Waiting on step ${step.step} of ${request.steps.length}` : `Chain of ${plural(request.steps.length, 'step')}`} />
            <DataTable narrow data-testid="access-request-steps" data={request.steps} columns={stepColumns(request.status)} keyField={(s) => String(s.step)}
              staticRows="The request's approval steps, read in place; each is decided on this record"
              emptyMessage="No approval steps were computed for this request." />
            {request.steps.filter((s) => s.answer).map((s) => (
              <KeyValue key={`qa-${s.step}`} layout="grid" data-testid={`access-request-answer-${s.step}`} items={[
                { label: `Step ${s.step} asked`, value: <T as="p" size="sm" wrap className="m-0 whitespace-normal break-words">{`${s.question ?? ''}${s.askedBy ? ` — ${s.askedBy.displayName}` : ''}`}</T> },
                { label: 'Answered', value: <T as="p" size="sm" wrap className="m-0 whitespace-normal break-words">{`${s.answer}${s.answeredBy ? ` — ${s.answeredBy.displayName}` : ''}${s.answeredAt ? `, ${relativeTime(s.answeredAt)}` : ''}`}</T> },
              ]} />
            ))}
            {mayAnswer && (
              <Stack gap="sm" data-testid="access-request-answer-form">
                <InlineAlert tone="info">{`Waiting on you: ${asking!.decidedBy?.displayName ?? 'the approver'} asked “${asking!.comment ?? ''}”`}</InlineAlert>
                <FormField label="Your answer" required hint="Sent to the approver who asked; the step goes back to them to decide.">
                  {(wiring) => <Textarea {...wiring} rows={2} value={answer} onChange={(e) => setAnswer(e.target.value)} data-testid="access-request-answer" />}
                </FormField>
                <Inline gap="sm">
                  <Button size="sm" variant="primary" disabled={busy || !answer.trim()} onClick={() => void sendAnswer()} data-testid="access-request-answer-submit"><CheckIcon />Send answer</Button>
                </Inline>
              </Stack>
            )}
            {request.steps.filter((s) => s.escalated && !s.decidedBy).map((s) => (
              <T key={s.step} size="xs" tone="secondary" data-testid={`access-request-escalated-${s.step}`}>{`Step ${s.step} (${STEP_KIND_LABELS[s.kind]}): ${s.escalated}`}</T>
            ))}
            {step && escalationLabel(step) && (
              // The escalation timer (2026-10-14): where the waiting step stands and when it moves to the next tier.
              <T size="xs" tone="secondary" data-testid="access-request-escalation-timer">{`Step ${step.step} (${STEP_KIND_LABELS[step.kind]}): ${escalationLabel(step)}`}</T>
            )}
          </Stack>
        </DetailSection>

        {mayDecide && (
          <DetailSection variant="heading" title="Your decision" hint={`Step ${step!.step} · ${STEP_KIND_LABELS[step!.kind]}${onBehalfOf ? ` · for ${onBehalfOf.displayName}` : ''}`} data-testid="access-request-decision">
            <Stack gap="sm">
              <FormField label="Comment" hint="Recorded on the step and in the audit trail. Required to reject or to ask for information.">
                {(wiring) => <Textarea {...wiring} rows={3} value={comment} onChange={(e) => setComment(e.target.value)} data-testid="access-request-comment" />}
              </FormField>
              <Inline gap="sm">
                <ConfirmButton label={<><CheckIcon />Approve</>} question={`Approve step ${step!.step}?`} confirmLabel="Approve" cancelLabel="Keep it"
                  variant="primary" actionKind="approve" busy={busy} onConfirm={() => act('approve')} data-testid="access-request-approve" />
                <ConfirmButton label={<><CloseIcon />Reject</>} question="Reject this request?" confirmLabel="Reject" cancelLabel="Keep it"
                  tone="destructive" actionKind="reject" busy={busy} disabled={!comment.trim()} onConfirm={() => act('reject')} data-testid="access-request-reject" />
                <Button size="sm" variant="secondary" disabled={busy || !comment.trim()} onClick={() => void act('info')} data-testid="access-request-info"><CommentIcon />Request information</Button>
              </Inline>
            </Stack>
          </DetailSection>
        )}

        <DetailSection variant="heading" title="Policy check" hint={request.sod.verdict} data-testid="access-request-sod">
          {request.sod.conflicts.length === 0 ? (
            <T size="sm" tone="secondary">No separation-of-duties conflict for {request.beneficiary.displayName}.</T>
          ) : (
            <Stack gap="sm">
              {request.sod.conflicts.map((c) => (
                <InlineAlert key={c.policyId} tone={c.severity === 'block' ? 'error' : 'warning'}>{`${c.title ?? 'Separation of duties'}: ${c.reason}`}</InlineAlert>
              ))}
              {request.sod.overriddenBy && (
                <T size="sm" tone="secondary">{`Overridden by ${request.sod.overriddenBy.displayName}: ${request.sod.overrideReason ?? 'no reason recorded'}`}</T>
              )}
              {request.status === 'blocked' && !request.can.overrideSod && (
                <InlineAlert tone="warning" data-testid="access-request-blocked">
                  {request.sod.conflicts.some((c) => c.noOverride)
                    ? 'Blocked by a policy that allows no exception. Nothing will be granted.'
                    : `Blocked by policy: ${request.beneficiary.displayName} holds a role this policy keeps apart from ${request.item.title}. An access admin who is not part of this request decides: they may override the policy with a written reason, or reject it. Nobody approves it until then.`}
                </InlineAlert>
              )}
              {request.status !== 'blocked' && !request.sod.overriddenBy && request.sod.verdict === 'block' && !request.can.overrideSod && (
                <T size="sm" tone="secondary">{request.status === 'approved'
                  ? 'Approved, but not provisioned: an access admin must record an override before the grant is written.'
                  : 'An access admin must record an override before this can be provisioned.'}</T>
              )}
              {request.can.overrideSod && (
                <Stack gap="sm" data-testid="access-request-override">
                  <FormField label={request.status === 'blocked' ? 'Reason for your decision' : 'Override reason'} hint={`Recorded on the request and in the audit trail. At least 20 characters.${request.status === 'approved' ? ' The request is provisioned once the override is recorded.' : request.status === 'blocked' ? ' An override sends the request to its approvers with the policy waived; a rejection ends it.' : ''}`}>
                    {(wiring) => <Textarea {...wiring} rows={2} value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} data-testid="access-request-override-reason" />}
                  </FormField>
                  <Inline gap="sm" align="center">
                    <ConfirmButton label="Record override" question={`Let ${request.beneficiary.displayName} hold ${request.item.title} despite the policy?`} confirmLabel="Record override"
                      cancelLabel="Keep it blocked" busy={busy} disabled={!!overrideBlocked} onConfirm={() => act('override')} data-testid="access-request-override-submit" />
                    {request.status === 'blocked' && (
                      <ConfirmButton label="Reject" question="Reject this request and keep the policy?" confirmLabel="Reject" cancelLabel="Keep it open"
                        tone="destructive" actionKind="reject" busy={busy} disabled={!!overrideBlocked} onConfirm={() => act('keep-blocked')} data-testid="access-request-override-reject" />
                    )}
                    {overrideBlocked && overrideReason.trim() && <T size="xs" tone="secondary">{overrideBlocked}</T>}
                  </Inline>
                </Stack>
              )}
            </Stack>
          )}
        </DetailSection>

        {request.can.renew && (
          <DetailSection variant="heading" title="Renew" hint="Inside the warning window" data-testid="access-request-renew-section">
            <Stack gap="sm">
              <FormField label="Why it should continue" required hint={`At least ${JUSTIFICATION_MIN} characters. A new request for another ${DURATION_LABELS[request.duration] ?? request.duration}, through the same approval; once approved it starts where this one ends.`}>
                {(wiring) => <Textarea {...wiring} rows={2} value={renewWhy} onChange={(e) => setRenewWhy(e.target.value)} data-testid="access-request-renew-reason" />}
              </FormField>
              <Inline gap="sm">
                <ConfirmButton label="Ask to renew" question={`Ask to keep ${request.item.title} for another ${DURATION_LABELS[request.duration] ?? request.duration}?`} confirmLabel="Ask to renew" cancelLabel="Not now"
                  busy={busy} disabled={renewWhy.trim().length < JUSTIFICATION_MIN} onConfirm={() => renew()} data-testid="access-request-renew" />
              </Inline>
            </Stack>
          </DetailSection>
        )}

        {request.can.revoke && (
          <DetailSection variant="heading" title="Revoke" hint="Removes the access at once" data-testid="access-request-revoke-section">
            <Stack gap="sm">
              <FormField label="Reason" hint={`Sent to ${request.beneficiary.displayName} and the requester, and recorded in the audit trail. Every session they hold is signed out at its next request.`} required>
                {(wiring) => <Textarea {...wiring} rows={2} value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} data-testid="access-request-revoke-reason" />}
              </FormField>
              <Inline gap="sm">
                <ConfirmButton label="Revoke" question={`Revoke ${request.item.title} from ${request.beneficiary.displayName} now?`} confirmLabel="Revoke" cancelLabel="Keep it"
                  tone="destructive" actionKind="delete" busy={busy} disabled={!revokeReason.trim()} onConfirm={() => act('revoke')} data-testid="access-request-revoke" />
              </Inline>
            </Stack>
          </DetailSection>
        )}

        {request.can.viewAudit && (
          <DetailSection variant="heading" title="Audit" hint={audit.data ? plural(audit.data.items.length, 'event') : undefined} data-testid="access-request-audit">
            {audit.error ? (
              <UnavailableNotice error={audit.error} what="this request's events" source="Events are read from access_events" onRetry={audit.refresh} />
            ) : (
              <DataTable narrow data-testid="access-request-events" data={audit.data?.items ?? []} columns={EVENT_COLUMNS.filter((c) => c.key !== 'requestId')}
                keyField={(e) => e.id} loading={audit.isLoading && !audit.data}
                staticRows="This request's audit events, read in place; the Audit page holds the full trail" emptyMessage="No events recorded for this request yet." />
            )}
          </DetailSection>
        )}
      {/* The thread's ONE runtime, shared by the pane and the docked composer; mounted only for a loaded record. */}
      <ConversationOwner key={request.thread} channel={request.thread} maySend={maySend} onChange={setConversation} />
      {pane}
    </Stack>,
    {
      ...(headerActions.length ? { actions: <Inline gap="sm">{headerActions}</Inline> } : {}),
      // The discussion composer docks under the record, as the list pages dock their command host.
      footer: <Stack gap="none" className="shrink-0 min-w-0" data-testid="access-request-composer-column">{composer}</Stack>,
    },
  );
}

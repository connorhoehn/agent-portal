import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  Button,
  FormField,
  FormWizard,
  Inline,
  LockIcon,
  PageSection,
  RadioGroup,
  Stack,
  T,
  Textarea,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { usePageSwitchOffer } from '../../lib/usePageSwitchOffer';
import { writeJson } from '../../lib/writeJson';
import { toastSuccess } from '../../lib/toastStore';
import { DURATION_LABELS, type AccessDuration, type AccessRequest } from '../../lib/accessRequests';
import {
  DEFAULT_QUICK_DURATION,
  JUSTIFICATION_MIN,
  QUICK_DURATIONS,
  QUICK_REQUEST_API,
  mineUrl,
  openStatusText,
  quickRequestProblem,
  quickRequestState,
  requestHref,
} from './budgetAccessModel';
import type { BudgetAccessLocked } from './types';

// The budgets read tier on the Initiatives page (decided 2026-10-13): a locked
// figure, and the one quick request that unlocks it from here. Composed from
// library primitives only (LockIcon, T, Inline, PageSection, FormWizard, FormField,
// Textarea, RadioGroup, Button); the request is the ordinary access request the
// middleware files through routes/access-requests-quick.ts.

/** A withheld dollar figure: a lock and "Locked", with the server's reason as its title. Never a zero. */
export function LockedFigure({ lock, testId }: { lock: BudgetAccessLocked; testId?: string }) {
  return (
    <Inline gap="xs" align="center" data-testid={testId ?? 'budget-locked'}>
      <LockIcon size={12} aria-hidden />
      <T size="xs" tone="tertiary" title={lock.reason}>Locked</T>
    </Inline>
  );
}

/**
 * The budgets request, split in two (ledger S-7, SW-10: no modals): `action`
 * is the header control — "Request budget access", or, while a request is
 * open, its status and who it waits on, with the Access record linked when the
 * reader can open Access (otherwise the bell carries the decision); `form` is
 * the request form as a section at the top of the page body, shown once the
 * button is pressed. `autoOpen` opens the form on arrival (a locked budget
 * answer links here with ?request=budget-access); `onClosed` lets the page
 * drop that query. With no lock both are null.
 */
export function useBudgetAccessRequest({ lock, autoOpen = false, onClosed }: {
  lock: BudgetAccessLocked | null;
  autoOpen?: boolean;
  onClosed?: () => void;
}): { action: ReactNode; form: ReactNode } {
  const navigate = useNavigate();
  const { session, setRole } = useSession();
  // `requestable: false`: a session with no directory account (the demo persona) has filed nothing and cannot file
  // (routes/access-requests-quick.ts); it is offered the role switch that shows budgets when it holds one.
  const mine = useFetch<{ items: AccessRequest[]; requestable?: false; reason?: string }>(lock ? mineUrl(lock.requestItemId) : null);
  const state = quickRequestState(mine.data?.items);
  const [open, setOpen] = useState(false);
  // Once per page for the demo identity (lib/usePageSwitchOffer.ts); otherwise the plain reason below.
  const offer = usePageSwitchOffer(session, 'see budgets', lock != null && mine.data?.requestable === false);

  useEffect(() => {
    if (autoOpen && mine.data && state.kind === 'none') setOpen(true);
  }, [autoOpen, mine.data, state.kind]);

  const close = () => { setOpen(false); onClosed?.(); };

  if (!lock || mine.data == null) return { action: null, form: null };

  if (mine.data.requestable === false) {
    return {
      form: null,
      action: offer ? (
        <Button size="sm" variant="secondary" onClick={() => { void setRole(offer.role); }} title={mine.data.reason} data-testid="budget-access-switch">
          {offer.label}
        </Button>
      ) : (
        <Inline gap="xs" align="center" data-testid="budget-access-unavailable">
          <LockIcon size={12} aria-hidden />
          <T size="xs" tone="tertiary">{mine.data.reason}</T>
        </Inline>
      ),
    };
  }

  if (state.kind === 'none') {
    return {
      action: (
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)} disabled={open} data-testid="budget-access-request">
          Request budget access
        </Button>
      ),
      form: (
        <QuickAccessForm
          open={open}
          itemId={lock.requestItemId}
          title="Request budget access"
          doneTitle="Budget access requested"
          intro={`${lock.reason} Your manager, then the budget owner, decide it in Access; once it is granted the figures appear here without signing out.`}
          testId="budget-access"
          onClose={close}
          onFiled={() => { mine.refresh(); close(); }}
        />
      ),
    };
  }

  const href = requestHref(state.request.id, session?.grants);
  const text = state.kind === 'open' ? openStatusText(state)
    : state.kind === 'approved' ? 'Approved — being provisioned'
    : 'Granted — the figures appear within two minutes';
  return {
    form: null,
    action: (
      <Inline gap="sm" align="center" data-testid="budget-access-status">
        <LockIcon size={12} aria-hidden />
        <T size="sm" tone="secondary">{text}</T>
        {href ? (
          <Button size="sm" variant="ghost" onClick={() => navigate(href)}>View request</Button>
        ) : (
          <T size="xs" tone="tertiary">The bell tells you when it is decided</T>
        )}
      </Inline>
    ),
  };
}

/**
 * The in-tenant quick request form (POST /api/access-requests/quick): why and for how long, for one catalog item.
 * The budgets tier files `capability:orgiq:budgets-read` through it; a page the role cannot open files the role
 * item that opens it (components/NoAccessPage.tsx). A section of the page where its host renders it, never a modal
 * (ledger S-7, SW-10); nothing while closed.
 */
export function QuickAccessForm({ open, itemId, title, doneTitle, intro, testId, onClose, onFiled }: {
  open: boolean;
  itemId: string;
  title: string;
  /** The toast once it is filed: "Budget access requested". */
  doneTitle: string;
  intro: string;
  testId: string;
  onClose: () => void;
  onFiled: () => void;
}) {
  const [justification, setJustification] = useState('');
  const [duration, setDuration] = useState<AccessDuration>(DEFAULT_QUICK_DURATION);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = quickRequestProblem(justification, duration);

  const submit = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    const res = await writeJson<AccessRequest & { requestId?: string }>(`${QUICK_REQUEST_API}/quick`, 'POST',
      { itemId, justification: justification.trim(), duration });
    setBusy(false);
    // A 409 naming an open request is the same outcome: there is a request to wait on.
    if (res.ok || (res.status === 409 && res.data?.requestId)) {
      toastSuccess(null, doneTitle, 'Your approvers have been notified.');
      setJustification('');
      onFiled();
      return;
    }
    setError(res.error);
  };

  const n = justification.trim().length;
  if (!open) return null;
  return (
    <PageSection size="sm" title={title} data-testid={`${testId}-section`}>
      <Stack gap="md">
        <T as="p" size="sm" tone="secondary">{intro}</T>
        <FormWizard
          aria-label={title}
          data-testid={testId}
          onSubmit={submit}
          submitLabel="Send request"
          submittingLabel="Requesting…"
          submitting={busy}
          submitError={error}
          onDismissError={() => setError(null)}
          secondaryActions={<Button type="button" size="sm" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>}
          sections={[
            {
              key: 'why', title: 'Why do you need it?', error: n >= JUSTIFICATION_MIN ? null : problem,
              content: (
                <FormField label="Justification" hint={`${n} of at least ${JUSTIFICATION_MIN} characters`} required>
                  {(wiring) => (
                    <Textarea {...wiring} rows={4} value={justification} onChange={(e) => setJustification(e.target.value)}
                      data-testid={`${testId}-justification`} />
                  )}
                </FormField>
              ),
            },
            {
              key: 'how-long', title: 'For how long?', description: 'Access ends on its own when the time is up.',
              content: (
                <RadioGroup<AccessDuration> name={`${testId}-duration`} aria-label="Duration" value={duration} onChange={setDuration} orientation="horizontal"
                  options={QUICK_DURATIONS.map((d) => ({ value: d, label: DURATION_LABELS[d] }))} />
              ),
            },
          ]}
        />
      </Stack>
    </PageSection>
  );
}

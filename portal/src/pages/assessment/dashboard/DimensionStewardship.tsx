// AT-4: a dimension's N/A request and its evidence, managed in the page.
//   - ExceptionPanel: the pending, denied or approved N/A with who asked and
//     why; "Request N/A" for anyone who may score; Approve / Deny / Change
//     decision for a lead who did not ask (the one who did reads who can).
//   - ManagedEvidence: the dimension's evidence, scored and awaiting, with
//     "Add evidence", Correct (its author, while undecided) and Withdraw (its
//     author or a lead, with a reason). Withdrawn items stay, struck.
// Every reason is an inline field in the pane; there are no dialogs.

import { useState } from 'react';
import {
  Button,
  Card,
  Chip,
  DetailSection,
  FormField,
  Inline,
  InlineAlert,
  InlinePlaceholder,
  MetaLine,
  Stack,
  Textarea,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../../hooks/useFetch';
import { useCapabilities } from '../../../lib/capabilities';
import { useOptionalSession } from '../../../lib/auth';
import { sendJson } from '../../../lib/writeJson';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { fmtDate, type Dimension, type TeamEvidenceItem, type TeamException } from '../types';
import {
  currentException, decisionAccess, exceptionSentence, mayCorrect, mayRequest, mayWithdraw, withdrawnSentence, type Viewer,
} from './dimensionStewardshipModel';

function useViewer(): Viewer {
  const { can } = useCapabilities();
  return { sub: useOptionalSession()?.sub ?? null, canScore: can('ScoreAssessment'), canDecide: can('ApproveException') };
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A labelled text field with Save and Cancel, inline where the act starts. */
export function InlineTextForm({ label, hint, initial = '', submitLabel, required = true, onSubmit, onCancel, testId }: {
  label: string; hint?: string; initial?: string; submitLabel: string; required?: boolean;
  onSubmit: (text: string) => Promise<void>; onCancel: () => void; testId: string;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try { await onSubmit(text.trim()); } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  return (
    <Stack gap="xs" data-testid={testId}>
      <FormField label={label} hint={hint} required={required}>
        {(wiring) => <Textarea {...wiring} minRows={2} autoResize value={text} onChange={(e) => setText(e.target.value)} />}
      </FormField>
      {error && <InlineAlert tone="error" data-testid={`${testId}-error`}>{error}</InlineAlert>}
      <Inline gap="sm">
        <Button variant="primary" size="sm" disabled={busy || (required && !text.trim())} onClick={submit} data-testid={`${testId}-submit`}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
      </Inline>
    </Stack>
  );
}

type ExceptionsResponse = { exceptions: TeamException[] };
type ExceptionForm = null | 'request' | 'deny' | 'change';

export function ExceptionPanel({ teamId, dimension, onChanged }: { teamId: string; dimension: Dimension; onChanged: () => void }) {
  const viewer = useViewer();
  const base = `/api/assessment/teams/${encodeURIComponent(teamId)}/exceptions`;
  const { data, refresh } = useFetch<ExceptionsResponse>(base);
  const [form, setForm] = useState<ExceptionForm>(null);
  const [busy, setBusy] = useState(false);
  const ex = currentException(data?.exceptions ?? [], dimension.id);
  const sentence = exceptionSentence(ex);
  const access = ex ? decisionAccess(ex, viewer) : null;

  const done = async (message: string) => {
    toastSuccess(null, message);
    setForm(null);
    refresh();
    onChanged();
  };
  const decide = (status: 'approved' | 'denied', reason?: string) =>
    sendJson(`${base}/${encodeURIComponent(dimension.id)}`, 'PATCH', { status, ...(reason ? { reason } : {}) });

  if (!sentence && !mayRequest(ex, viewer)) return null;
  return (
    <Stack gap="xs" data-testid="dimension-exception">
      {sentence && (
        <InlineAlert tone={ex?.status === 'denied' ? 'warning' : 'info'} data-testid={`dimension-exception-${ex?.status}`}>
          {sentence}
        </InlineAlert>
      )}
      {ex && access?.kind !== 'decide' && ex.status === 'requested' && access && (
        <MetaLine size="xs" items={[access.note]} data-testid="dimension-exception-who-decides" />
      )}
      {form === null && (
        <Inline gap="sm">
          {ex?.status === 'requested' && access?.kind === 'decide' && (
            <>
              <Button variant="primary" size="sm" disabled={busy} data-testid="dimension-exception-approve"
                onClick={async () => {
                  setBusy(true);
                  try { await decide('approved'); await done('N/A approved.'); } catch (err) { toastError(null, 'Not approved', errText(err)); } finally { setBusy(false); }
                }}>
                Approve N/A
              </Button>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setForm('deny')} data-testid="dimension-exception-deny">Deny</Button>
            </>
          )}
          {ex && ex.status !== 'requested' && access?.kind === 'decide' && (
            <Button variant="secondary" size="sm" onClick={() => setForm('change')} data-testid="dimension-exception-change">Change decision</Button>
          )}
          {mayRequest(ex, viewer) && (
            <Button variant="secondary" size="sm" onClick={() => setForm('request')} data-testid="dimension-request-na">
              {ex?.status === 'denied' ? 'Request N/A again' : 'Request N/A'}
            </Button>
          )}
        </Inline>
      )}
      {form === 'request' && (
        <InlineTextForm label="Why does this dimension not apply to the team?" submitLabel="Request N/A" testId="dimension-request-na-form"
          onCancel={() => setForm(null)}
          onSubmit={async (reason) => { await sendJson(base, 'POST', { dimension_id: dimension.id, reason }); await done('N/A requested. A lead will decide.'); }} />
      )}
      {form === 'deny' && (
        <InlineTextForm label="Why is the request denied?" submitLabel="Deny" testId="dimension-exception-deny-form"
          onCancel={() => setForm(null)}
          onSubmit={async (reason) => { await decide('denied', reason); await done('N/A denied.'); }} />
      )}
      {form === 'change' && ex && (
        <InlineTextForm label={`Why change this to ${ex.status === 'approved' ? 'denied' : 'approved'}?`}
          hint="The earlier decision stays in the history." submitLabel={ex.status === 'approved' ? 'Change to denied' : 'Change to approved'}
          testId="dimension-exception-change-form" onCancel={() => setForm(null)}
          onSubmit={async (reason) => { await decide(ex.status === 'approved' ? 'denied' : 'approved', reason); await done('Decision changed.'); }} />
      )}
    </Stack>
  );
}

type EvidenceResponse = { evidence: TeamEvidenceItem[] };

function EvidenceItem({ item, teamId, viewer, decided, onChanged }: {
  item: TeamEvidenceItem; teamId: string; viewer: Viewer; decided: boolean; onChanged: () => void;
}) {
  const [form, setForm] = useState<null | 'correct' | 'withdraw'>(null);
  const url = `/api/assessment/teams/${encodeURIComponent(teamId)}/evidence/${encodeURIComponent(item.evidence_id)}`;
  const withdrawn = withdrawnSentence(item);
  const corrections = item.corrections ?? [];
  return (
    <Card padding="sm" className={item.scored ? undefined : 'border-dashed border-warning'} data-testid={`evidence-item-${item.evidence_id}`}>
      <Stack gap="xs">
        <Inline justify="between" align="center" gap="sm">
          <Inline gap="xs" align="center">
            <Chip size="xs" uppercase>{item.source_type}</Chip>
            {withdrawn && <Chip size="xs" tone="neutral">Withdrawn</Chip>}
          </Inline>
          <MetaLine size="xs" items={[
            item.scored ? (item.supports_level === null ? 'assessed' : `supports L${item.supports_level}`) : 'awaiting assessment',
            item.captured_by ? `recorded by ${item.captured_by}` : null,
            fmtDate(item.captured_at),
          ].filter((x): x is string => !!x)} />
        </Inline>
        <Stack gap="none" className={withdrawn ? 'text-sm text-text-tertiary line-through' : 'text-sm text-text-primary'} data-testid="evidence-item-text">
          {item.excerpt}
        </Stack>
        {withdrawn && <MetaLine size="xs" items={[withdrawn]} data-testid="evidence-item-withdrawn" />}
        {corrections.map((c, i) => (
          <MetaLine key={i} size="xs" items={[`Corrected by ${c.corrected_by} on ${fmtDate(c.corrected_at)}. It read: “${c.previous_excerpt}”`]} />
        ))}
        {form === null && (mayCorrect(item, viewer, decided) || mayWithdraw(item, viewer)) && (
          <Inline gap="sm">
            {mayCorrect(item, viewer, decided) && (
              <Button variant="ghost" size="sm" onClick={() => setForm('correct')} data-testid="evidence-item-correct">Correct</Button>
            )}
            {mayWithdraw(item, viewer) && (
              <Button variant="ghost" size="sm" onClick={() => setForm('withdraw')} data-testid="evidence-item-withdraw">Withdraw</Button>
            )}
          </Inline>
        )}
        {form === 'correct' && (
          <InlineTextForm label="Corrected text" hint="The earlier text stays in the history." initial={item.excerpt} submitLabel="Save correction"
            testId="evidence-correct-form" onCancel={() => setForm(null)}
            onSubmit={async (excerpt) => { await sendJson(url, 'PATCH', { excerpt }); toastSuccess(null, 'Evidence corrected.'); setForm(null); onChanged(); }} />
        )}
        {form === 'withdraw' && (
          <InlineTextForm label="Why withdraw this evidence?" hint="It stays in the record, struck, and stops counting toward the grade."
            submitLabel="Withdraw" testId="evidence-withdraw-form" onCancel={() => setForm(null)}
            onSubmit={async (reason) => { await sendJson(`${url}/withdraw`, 'POST', { reason }); toastSuccess(null, 'Evidence withdrawn.'); setForm(null); onChanged(); }} />
        )}
      </Stack>
    </Card>
  );
}

export function ManagedEvidence({ teamId, dimension, onChanged }: { teamId: string; dimension: Dimension; onChanged: () => void }) {
  const viewer = useViewer();
  const { data, refresh, isLoading } = useFetch<EvidenceResponse>(`/api/assessment/teams/${encodeURIComponent(teamId)}/evidence`);
  const [adding, setAdding] = useState(false);
  const items = (data?.evidence ?? []).filter((e) => e.dimension_id === dimension.id);
  const decided = dimension.is_na || dimension.current_level !== null;
  const changed = () => { refresh(); onChanged(); };
  const scored = items.filter((e) => e.scored);
  const awaiting = items.filter((e) => !e.scored);
  const list = (rows: TeamEvidenceItem[]) => (
    <Stack gap="sm">
      {rows.map((item) => <EvidenceItem key={item.evidence_id} item={item} teamId={teamId} viewer={viewer} decided={decided} onChanged={changed} />)}
    </Stack>
  );
  return (
    <Stack gap="lg" data-testid="dimension-evidence">
      {viewer.canScore && (adding ? (
        <InlineTextForm label="Evidence for this dimension" hint="Recorded under your name." submitLabel="Add evidence" testId="evidence-add-form"
          onCancel={() => setAdding(false)}
          onSubmit={async (excerpt) => {
            await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}/evidence`, 'POST', { dimension_id: dimension.id, source_type: 'document', excerpt });
            toastSuccess(null, 'Evidence added.');
            setAdding(false);
            changed();
          }} />
      ) : (
        <Inline><Button variant="secondary" size="sm" onClick={() => setAdding(true)} data-testid="evidence-add">Add evidence</Button></Inline>
      ))}
      {!isLoading && items.length === 0 && <InlinePlaceholder>No evidence captured yet.</InlinePlaceholder>}
      {scored.length > 0 && <DetailSection title="Used in the assessment" hint={String(scored.length)} first>{list(scored)}</DetailSection>}
      {awaiting.length > 0 && (
        <DetailSection title="Ingested, awaiting assessment" hint={String(awaiting.length)}>
          <Stack gap="xs">
            <InlinePlaceholder>Captured at intake and linked to this dimension. It has not been assessed against the rubric yet.</InlinePlaceholder>
            {list(awaiting)}
          </Stack>
        </DetailSection>
      )}
    </Stack>
  );
}

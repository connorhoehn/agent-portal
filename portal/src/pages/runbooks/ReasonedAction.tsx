// Ledger W-10 (audit WB-37): a decision that needs a reason, made in place. Pressed, the button opens a
// reason field beside it; the confirm asks once more in the same spot (ConfirmButton), and what the server
// refuses is said under the field. Retiring a runbook and withdrawing a proposal both use it; no modal.
import { useState } from 'react';
import { Button, ConfirmButton, FormField, Inline, Stack, Textarea } from '@connorhoehn/ui-components/shared';

export function ReasonedAction({ label, fieldLabel, hint, placeholder, question, confirmLabel, onConfirm, testId }: {
  label: string;
  fieldLabel: string;
  hint: string;
  placeholder: string;
  question: string;
  confirmLabel: string;
  /** Resolves to the refusal to show, or null when it is done. */
  onConfirm: (reason: string) => Promise<string | null>;
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) return <Button variant="secondary" size="sm" onClick={() => setOpen(true)} data-testid={`${testId}-open`}>{label}</Button>;
  const confirm = async () => {
    setBusy(true); setError(null);
    const refused = await onConfirm(reason.trim());
    setBusy(false);
    if (refused) setError(refused); else { setOpen(false); setReason(''); }
  };
  return (
    <Stack gap="sm" data-testid={`${testId}-form`}>
      <FormField label={fieldLabel} required hint={hint} {...(error ? { error } : {})}>
        {({ labelId: _l, ...w }) => (
          <Textarea {...w} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} data-testid={`${testId}-reason`} />
        )}
      </FormField>
      <Inline gap="sm" align="center">
        <ConfirmButton size="sm" label={label} question={question} confirmLabel={confirmLabel} cancelLabel="Not now" tone="destructive"
          busy={busy} disabled={!reason.trim()} onConfirm={() => confirm()} data-testid={`${testId}-confirm`} />
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setOpen(false); setError(null); }}>Cancel</Button>
      </Inline>
    </Stack>
  );
}

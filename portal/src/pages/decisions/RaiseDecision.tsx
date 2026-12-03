// Ledger W-4 (audit WP-8): "Raise a decision" in the page, on an initiative's
// Decisions tab and on a work item's Brief (linked to that item). Pressed, the
// form opens in place: what needs deciding, its context, the options and who
// decides (the initiative's own people; its owner when nobody is chosen). It
// posts to POST /api/graph/decisions, which checks the same things.

import { useState } from 'react';
import { Button, FormField, IconButton, Inline, InlineAlert, Input, Select, Stack, T, Textarea } from '@connorhoehn/ui-components/shared';
import { sendJson } from '../../lib/writeJson';
import { toastSuccess } from '../../lib/toastStore';
import { EMPTY_RAISE, raiseBody, raiseProblem, type RaiseForm } from './raiseDecisionModel';

export interface RaisePerson { personId: string; name: string }

export function RaiseDecision({ initiativeId, people, ownerName, workItemId = null, onRaised, testId = 'raise-decision', byHand = false }: {
  initiativeId: string;
  /** Who may be named the decider: the initiative's owner and contributors. */
  people: RaisePerson[];
  ownerName: string | null;
  workItemId?: string | null;
  onRaised: (id: string) => void;
  testId?: string;
  /** W-16: in Work the agent raises decisions from an instruction; the form opens from a quiet "fill in by hand" link. */
  byHand?: boolean;
}) {
  const [form, setForm] = useState<RaiseForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!form) {
    return <Button size="sm" variant={byHand ? 'link' : 'secondary'} onClick={() => setForm({ ...EMPTY_RAISE, options: ['', ''] })} data-testid={`${testId}-open`}>
      {byHand ? 'Fill in a decision by hand' : 'Raise a decision'}
    </Button>;
  }
  const set = (patch: Partial<RaiseForm>) => setForm({ ...form, ...patch });
  const problem = raiseProblem(form);
  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const created = await sendJson<{ id: string }>('/api/graph/decisions', 'POST', raiseBody(initiativeId, form, workItemId));
      toastSuccess(null, 'Decision raised');
      setForm(null);
      onRaised(created.id);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The decision could not be raised. Try again.');
    } finally { setBusy(false); }
  };
  return (
    <Stack gap="sm" data-testid={`${testId}-form`}>
      {/* W-4: the actions sit at the top, beside the heading, where the opener was: at the foot of
          a long form they fell behind the composer at the bottom of a 900px window. */}
      <Inline wrap align="center" justify="between" gap="sm">
        <T weight="semibold">{workItemId ? 'Raise a decision this item needs' : 'Raise a decision'}</T>
        <Inline gap="sm" data-testid={`${testId}-actions`}>
          <Button size="sm" variant="primary" disabled={busy || problem != null} title={problem ?? undefined} onClick={() => void submit()}
            data-testid={`${testId}-submit`}>Raise it</Button>
          <Button size="sm" variant="ghost" onClick={() => { setForm(null); setError(null); }}>Cancel</Button>
        </Inline>
      </Inline>
      {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}
      <FormField label="What needs deciding" required>
        {({ id }) => <Input id={id} value={form.title} maxLength={280} onChange={(e) => set({ title: e.target.value })}
          placeholder="Which judge model scores the canary?" data-testid={`${testId}-title`} />}
      </FormField>
      <FormField label="Context" hint="What the decider needs to know.">
        {({ id }) => <Textarea id={id} rows={2} value={form.context} maxLength={1000} onChange={(e) => set({ context: e.target.value })}
          data-testid={`${testId}-context`} />}
      </FormField>
      <FormField label="Options" hint="Two or more, or leave them empty and the decider answers in their own words.">
        {() => (
          <Stack gap="xs">
            {form.options.map((o, i) => (
              <Inline key={i} gap="xs" wrap={false}>
                <Input aria-label={`Option ${i + 1}`} value={o} maxLength={120}
                  onChange={(e) => set({ options: form.options.map((x, j) => (j === i ? e.target.value : x)) })}
                  data-testid={`${testId}-option-${i + 1}`} />
                <IconButton icon="✕" size="sm" variant="ghost" aria-label={`Remove option ${i + 1}`}
                  onClick={() => set({ options: form.options.filter((_, j) => j !== i) })} />
              </Inline>
            ))}
            {form.options.length < 6 && (
              <Button size="sm" variant="link" onClick={() => set({ options: [...form.options, ''] })}>Add an option</Button>
            )}
          </Stack>
        )}
      </FormField>
      <FormField label="Who decides" hint={ownerName ? `Left empty, ${ownerName}, the initiative's owner, decides.` : 'Left empty, the initiative\'s owner decides.'}>
        {({ id }) => (
          <Select id={id} value={form.deciderId} onChange={(e) => set({ deciderId: e.target.value })} data-testid={`${testId}-decider`}
            options={[{ value: '', label: "The initiative's owner" }, ...people.map((p) => ({ value: p.personId, label: p.name }))]} />
        )}
      </FormField>
    </Stack>
  );
}

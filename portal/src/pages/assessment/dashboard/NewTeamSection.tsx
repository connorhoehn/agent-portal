// "New team" — the dashboard's ScoreAssessment create path, `POST /teams`
// (routes/assessment.ts). Deterministic id (`TEAM-0NN`) is minted server-side;
// this form only sends name/cohort/assessment_lead. It is a section at the top
// of the assessor's desk (ledger S-7, AS-13), not a modal.

import { useEffect, useState } from 'react';
import {
  Button,
  FormField,
  Inline,
  InlineAlert,
  Input,
  PageSection,
  PersonPicker,
  Select,
  Stack,
} from '@connorhoehn/ui-components/shared';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { sendJson } from '../../../lib/writeJson';
import { validateNewTeamForm, type NewTeamFormState } from '../assessmentFormat';
import { MOTIONS, type Cohort } from '../types';
import { useLeadCandidates } from './leadCandidates';

const EMPTY_FORM: NewTeamFormState = { name: '', cohort: '', assessment_lead: '' };

export interface CreatedTeam {
  id: string;
  name: string;
}

export function NewTeamSection({ open, onClose, onCreated }: {
  open: boolean;
  onClose: () => void;
  onCreated: (team: CreatedTeam) => void;
}) {
  const [form, setForm] = useState<NewTeamFormState>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const candidates = useLeadCandidates(open);

  useEffect(() => { if (open) { setForm(EMPTY_FORM); setError(null); } }, [open]);

  const set = (patch: Partial<NewTeamFormState>) => setForm((f) => ({ ...f, ...patch }));

  async function submit() {
    const check = validateNewTeamForm(form);
    if (!check.ok) { setError(check.error); return; }
    setBusy(true);
    setError(null);
    try {
      const body = await sendJson<{ id?: string; name?: string }>('/api/assessment/teams', 'POST', check.value);
      toastSuccess(null, 'Team created', `${check.value.name} is ready to assess.`);
      if (body.id) onCreated({ id: body.id, name: body.name ?? check.value.name });
      onClose();
    } catch (err) {
      setError((err as Error).message);
      toastError(null, 'Could not create team', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <PageSection size="md" title="New team" data-testid="new-team-section">
      <Stack gap="md" className="max-w-xl">
        {error ? <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert> : null}

        <FormField label="Name" required>
          {({ id }) => (
            <Input
              id={id}
              value={form.name}
              placeholder="e.g. Checkout Experience"
              onChange={(e) => set({ name: e.target.value })}
            />
          )}
        </FormField>

        <FormField label="Cohort" required>
          {({ id }) => (
            <Select
              id={id}
              value={form.cohort}
              onChange={(e) => set({ cohort: e.target.value as Cohort })}
              options={[
                { value: '', label: 'Select a cohort…' },
                ...MOTIONS.map((m) => ({ value: m.cohort, label: m.title })),
              ]}
            />
          )}
        </FormField>

        <FormField label="Assessment lead" hint="Optional — can be set later from the scorecard's Actions menu">
          {(w) => (
            <PersonPicker
              {...w}
              size="sm"
              value={candidates.idFor(form.assessment_lead)}
              people={candidates.people}
              loading={candidates.loading}
              placeholder="Search people"
              emptyMessage="Nobody in this tenant matches"
              onChange={(pid) => set({ assessment_lead: candidates.nameFor(pid) })}
            />
          )}
        </FormField>

        <Inline gap="sm" justify="end">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? 'Creating…' : 'Create team'}
          </Button>
        </Inline>
      </Stack>
    </PageSection>
  );
}

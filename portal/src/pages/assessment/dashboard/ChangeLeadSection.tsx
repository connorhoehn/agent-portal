// Change lead (AT-10): edited in the page, under the team header — the owner's
// rule is no modals for a feature surface. The version the edit started from
// is captured when the section opens, so a change someone else saves while it
// is open is refused (AT-5, audit AS-36) and the server's sentence naming who
// changed the team is shown here.

import { useState } from 'react';
import { Button, FormField, Inline, InlineAlert, PersonPicker, Stack, T } from '@connorhoehn/ui-components/shared';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { HttpError, sendJson } from '../../../lib/writeJson';
import { leadSaveBody } from './scorecardLive';
import { useLeadCandidates } from './leadCandidates';

interface ChangeLeadSectionProps {
  teamId: string;
  currentLead: string;
  /** The team's updated_at when the section opened. */
  version?: string;
  onClose: () => void;
  /** Saved, or refused as stale — refetch the team. */
  onChanged: () => void;
}

export function ChangeLeadSection({ teamId, currentLead, version, onClose, onChanged }: ChangeLeadSectionProps) {
  const candidates = useLeadCandidates();
  const [pickedId, setPickedId] = useState<string | null>(null);
  // Until someone is picked, the current lead (found by name) is selected.
  const value = pickedId ?? candidates.idFor(currentLead);
  const lead = pickedId ? candidates.nameFor(pickedId) : currentLead;
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  const [editingFrom, setEditingFrom] = useState<string | undefined>(version);

  async function save() {
    setBusy(true);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}`, 'PATCH', leadSaveBody(lead, editingFrom ?? version));
      toastSuccess(null, 'Assessment lead updated');
      onChanged();
      onClose();
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) {
        // Shown in place; the scorecard refetches so the next save is against the new version.
        setConflict(err.message);
        setEditingFrom(undefined);
        onChanged();
      } else {
        toastError(null, 'Could not update lead', (err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="sm" className="px-[var(--ui-page-gutter)] py-3 border-b border-border" data-testid="team-change-lead-section">
      <T size="sm" weight="semibold">Change assessment lead</T>
      {conflict && <InlineAlert tone="warning" data-testid="lead-save-conflict">{conflict}</InlineAlert>}
      <Inline gap="sm" align="end" wrap>
        <FormField label="Assessment lead"
          hint={currentLead && !candidates.idFor(currentLead) && !candidates.loading ? `${currentLead} is not one of this tenant's people; pick who leads now.` : undefined}>
          {(w) => (
            <PersonPicker {...w} size="sm" value={value} people={candidates.people} loading={candidates.loading}
              onChange={(id) => setPickedId(id)} placeholder="Search people" emptyMessage="Nobody in this tenant matches"
              data-testid="team-change-lead-input" />
          )}
        </FormField>
        <Button variant="primary" size="sm" onClick={() => void save()} disabled={busy || !lead.trim() || lead === currentLead} data-testid="team-change-lead-save">
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
      </Inline>
    </Stack>
  );
}

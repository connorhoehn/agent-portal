// Team actions — the scorecard header's Change lead / Reset assessment /
// Archive team controls (plus Create review deck, gated on RunAssessmentAgent),
// mirroring the source app's TeamActionsMenu. Change lead is gated on
// `ScoreAssessment`; Reset and Archive on `ManageTeamLifecycle` (AT-3: the
// lead assessor and the program lead, not the assessor) — the same actions
// `PATCH /teams/:id`, `POST reset-assessment` and `DELETE /teams/:id` gate on
// server-side (routes/assessment.ts), so an item is absent, not merely
// disabled, for a role that lacks it. Archive is restorable from the desk's
// Archived filter; nothing is destroyed.

import { useEffect, useState } from 'react';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  FormField,
  Inline,
  InlineAlert,
  Input,
  Modal,
  Stack,
  T,
} from '@connorhoehn/ui-components/shared';
import { resetConfirmLines, teamActionKeys, type TeamActionKey } from './teamLifecycleModel';
import { useCapabilities } from '../../../lib/capabilities';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { HttpError, sendJson } from '../../../lib/writeJson';
import { leadSaveBody } from './scorecardLive';
import { useNavigate } from 'react-router';
import { deckPaths } from '../decks/decksApi';

interface TeamActionsMenuProps {
  teamId: string;
  teamName: string;
  currentLead: string;
  /** The team's updated_at when the page loaded — sent with Change lead so a stale save is refused (AT-5). */
  version?: string;
  /** The scorecard's open follow-up count, named in the reset confirmation. */
  openQuestions?: number;
  /** PATCH (lead) or POST reset-assessment succeeded — refetch the team detail. */
  onChanged: () => void;
  /** Archive succeeded — the team has left the desk, navigate away from its scorecard. */
  onDeleted: () => void;
}

export function TeamActionsMenu({ teamId, teamName, currentLead, version, openQuestions = 0, onChanged, onDeleted }: TeamActionsMenuProps) {
  const { can, ready } = useCapabilities();
  const [leadOpen, setLeadOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const navigate = useNavigate();
  const [lead, setLead] = useState(currentLead);
  const [busy, setBusy] = useState(false);
  // AT-5 (audit AS-36): the server's sentence when someone else changed the team first.
  const [leadConflict, setLeadConflict] = useState<string | null>(null);
  // The version the edit started from: captured when the dialog opens, so a
  // change someone else saves while it is open is refused rather than overwritten.
  const [editingFrom, setEditingFrom] = useState<string | undefined>(undefined);

  useEffect(() => { if (leadOpen) { setLead(currentLead); setLeadConflict(null); } }, [leadOpen, currentLead]);

  const canScore = ready && can('ScoreAssessment');
  const canDeck = ready && can('RunAssessmentAgent');
  const canLifecycle = ready && can('ManageTeamLifecycle');
  if (!canScore && !canDeck && !canLifecycle) return null;

  async function saveLead() {
    setBusy(true);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}`, 'PATCH', leadSaveBody(lead, editingFrom ?? version));
      toastSuccess(null, 'Assessment lead updated');
      setLeadOpen(false);
      onChanged();
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) {
        // Shown in place; the scorecard refetches so the next save is against the new version.
        setLeadConflict(err.message);
        setEditingFrom(undefined); // the next save goes against the refetched version
        onChanged();
      } else {
        toastError(null, 'Could not update lead', (err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function resetAssessment() {
    setBusy(true);
    try {
      const res = await sendJson<{ note?: string }>(`/api/assessment/teams/${encodeURIComponent(teamId)}/reset-assessment`, 'POST');
      toastSuccess(null, 'Assessment reset', res?.note ?? `${teamName}'s scoring is back to a clean slate; the previous result is kept.`);
      setResetOpen(false);
      onChanged();
    } catch (err) {
      toastError(null, 'Could not reset', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function archiveTeam() {
    setBusy(true);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}`, 'DELETE');
      toastSuccess(null, 'Team archived', `${teamName} (${teamId}) has left the desk. Restore it from the desk's Archived filter.`);
      setDeleteOpen(false);
      onDeleted();
    } catch (err) {
      toastError(null, 'Could not archive', (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ITEMS: Record<TeamActionKey, { label: string; danger?: boolean; onSelect: () => void }> = {
    deck: { label: 'Create review deck', onSelect: () => navigate(deckPaths.newPage(teamId)) },
    lead: { label: 'Change lead', onSelect: () => { setEditingFrom(version); setLeadOpen(true); } },
    reset: { label: 'Reset assessment', onSelect: () => setResetOpen(true) },
    archive: { label: 'Archive team', danger: true, onSelect: () => setDeleteOpen(true) },
  };

  return (
    <>
      <DropdownMenu
        trigger="⋯"
        triggerLabel={`Actions for ${teamName}`}
        align="end"
        sections={[{
          items: teamActionKeys({ canDeck, canScore, canLifecycle }).map((key) => ITEMS[key]),
        }]}
      />

      <Modal
        open={leadOpen}
        onClose={() => setLeadOpen(false)}
        title="Change assessment lead"
        maxWidth={420}
        footer={
          <Inline gap="sm" justify="end">
            <Button variant="ghost" onClick={() => setLeadOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" onClick={() => void saveLead()} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </Inline>
        }
      >
        <Stack gap="sm">
          {leadConflict && <InlineAlert tone="warning" data-testid="lead-save-conflict">{leadConflict}</InlineAlert>}
          <FormField label="Assessment lead">
            {({ id }) => <Input id={id} value={lead} placeholder="e.g. Dana Ko" onChange={(e) => setLead(e.target.value)} />}
          </FormField>
        </Stack>
      </Modal>

      <ConfirmDialog
        open={resetOpen}
        onConfirm={() => void resetAssessment()}
        onCancel={() => setResetOpen(false)}
        title="Reset assessment?"
        tone="caution"
        confirmLabel={busy ? 'Resetting…' : 'Reset assessment'}
        confirmDisabled={busy}
        body={`Resetting ${teamName} changes this:`}
      >
        <Stack as="ul" gap="xs" className="list-disc pl-5" data-testid="reset-confirm-lines">
          {resetConfirmLines({ openQuestions, lead: currentLead }).map((line) => (
            <li key={line}><T size="sm" tone="secondary" wrap>{line}</T></li>
          ))}
        </Stack>
      </ConfirmDialog>

      <ConfirmDialog
        open={deleteOpen}
        onConfirm={() => void archiveTeam()}
        onCancel={() => setDeleteOpen(false)}
        title="Archive team?"
        tone="caution"
        confirmLabel={busy ? 'Archiving…' : 'Archive team'}
        confirmDisabled={busy}
        body={`${teamName} (${teamId}) leaves the desk and the lists. Its scores, evidence, submissions and history are kept, a lead can restore it from the desk's Archived filter, and ${currentLead.trim() || 'its lead'} is told.`}
      />
    </>
  );
}

// Archive team (S-7): confirmed in the page, under the team header, not in a
// dialog. The consequence is spelled out where the button is — the team
// leaves the desk and the lists, nothing is destroyed, it can be restored from
// the desk's Archived filter, and its lead is told.

import { useState } from 'react';
import { Button, Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { sendJson } from '../../../lib/writeJson';

interface ArchiveTeamSectionProps {
  teamId: string;
  teamName: string;
  currentLead: string;
  onClose: () => void;
  /** Archived — the team has left the desk; navigate away from its scorecard. */
  onArchived: () => void;
}

/** The sentence under "Archive this team?": what archiving does and does not do. */
export function archiveConsequence(teamName: string, teamId: string, currentLead: string): string {
  return `${teamName} (${teamId}) leaves the desk and the lists. Its scores, evidence, submissions and history are kept, a lead can restore it from the desk's Archived filter, and ${currentLead.trim() || 'its lead'} is told.`;
}

export function ArchiveTeamSection({ teamId, teamName, currentLead, onClose, onArchived }: ArchiveTeamSectionProps) {
  const [busy, setBusy] = useState(false);

  async function archive() {
    setBusy(true);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}`, 'DELETE');
      toastSuccess(null, 'Team archived', `${teamName} (${teamId}) has left the desk. Restore it from the desk's Archived filter.`);
      onArchived();
    } catch (err) {
      toastError(null, 'Could not archive', (err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Stack gap="sm" className="px-[var(--ui-page-gutter)] py-3 border-b border-border" data-testid="team-archive-section"
      role="group" aria-label="Archive this team?">
      <T size="sm" weight="semibold">Archive this team?</T>
      <T size="sm" tone="secondary" wrap data-testid="team-archive-consequence">{archiveConsequence(teamName, teamId, currentLead)}</T>
      <Inline gap="sm">
        <Button variant="danger" size="sm" onClick={() => void archive()} disabled={busy} data-testid="team-archive-confirm">
          {busy ? 'Archiving…' : 'Archive team'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>Keep it</Button>
      </Inline>
    </Stack>
  );
}

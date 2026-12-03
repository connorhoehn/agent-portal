// Team actions — the scorecard header's Change lead (opens the in-page
// section, ChangeLeadSection: AT-10) / Start a new round (AT-2) /
// Archive team controls (plus Create review deck, gated on RunAssessmentAgent),
// mirroring the source app's TeamActionsMenu. Change lead is gated on
// `ScoreAssessment`; Reset and Archive on `ManageTeamLifecycle` (AT-3: the
// lead assessor and the program lead, not the assessor) — the same actions
// `PATCH /teams/:id`, `POST reset-assessment` and `DELETE /teams/:id` gate on
// server-side (routes/assessment.ts), so an item is absent, not merely
// disabled, for a role that lacks it. Archive is restorable from the desk's
// Archived filter; nothing is destroyed. Archive is confirmed in the page under
// the header (ArchiveTeamSection, S-7), not in a dialog.

import { DropdownMenu } from '@connorhoehn/ui-components/shared';
import { teamActionKeys, type TeamActionKey } from './teamLifecycleModel';
import { useCapabilities } from '../../../lib/capabilities';
import { useNavigate } from 'react-router';
import { deckPaths } from '../decks/decksApi';

interface TeamActionsMenuProps {
  teamId: string;
  teamName: string;
  /** Change lead chosen — the scorecard opens its in-page section (AT-10). */
  onChangeLead: () => void;
  /** The scorecard's open follow-up count, named in the reset confirmation. */
  openQuestions?: number;
  /** Start a new round chosen: the scorecard opens its Rounds & reports tab (AT-2). */
  onStartRound: () => void;
  onChanged?: () => void;
  /** Archive team chosen — the scorecard opens its in-page confirmation (ArchiveTeamSection, S-7). */
  onArchive: () => void;
}

export function TeamActionsMenu({ teamId, teamName, onChangeLead, onStartRound, onArchive }: TeamActionsMenuProps) {
  const { can, ready } = useCapabilities();
  const navigate = useNavigate();

  const canScore = ready && can('ScoreAssessment');
  const canDeck = ready && can('RunAssessmentAgent');
  const canLifecycle = ready && can('ManageTeamLifecycle');
  if (!canScore && !canDeck && !canLifecycle) return null;

  const ITEMS: Record<TeamActionKey, { label: string; danger?: boolean; onSelect: () => void }> = {
    deck: { label: 'Create review deck', onSelect: () => navigate(deckPaths.newPage(teamId)) },
    lead: { label: 'Change lead', onSelect: onChangeLead },
    // AT-2: a reset starts the next round, with a reason, on the Rounds & reports tab (in place, no dialog).
    reset: { label: 'Start a new round', onSelect: onStartRound },
    archive: { label: 'Archive team', danger: true, onSelect: onArchive },
  };

  return (
    <DropdownMenu
      trigger="⋯"
      triggerLabel={`Actions for ${teamName}`}
      align="end"
      sections={[{
        items: teamActionKeys({ canDeck, canScore, canLifecycle }).map((key) => ITEMS[key]),
      }]}
    />
  );
}

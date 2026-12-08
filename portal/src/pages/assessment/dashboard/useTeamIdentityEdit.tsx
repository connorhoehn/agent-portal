// AT-8 (AS-17): renaming a team and changing its cohort, in place on the scorecard header.
// The title edits through PageHeader's onTitleChange; the cohort pill becomes a pill Select for
// anyone who may score (PATCH /teams/:id is ScoreAssessment). A save against a version someone
// else has changed is refused by the route (409); the scorecard refetches and says so.

import { useState } from 'react';
import { Chip, Select } from '@connorhoehn/ui-components/shared';
import { HttpError, sendJson } from '../../../lib/writeJson';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { COHORT_OPTIONS, teamIdentityBody, type TeamCohort } from './scorecardLive';

interface TeamIdentity { id: string; name: string; cohort: TeamCohort; cohort_label: string; updated_at?: string }

export function useTeamIdentityEdit(team: TeamIdentity | null, mayEdit: boolean, refresh: () => void) {
  const [busy, setBusy] = useState(false);
  async function save(next: { name?: string; cohort?: TeamCohort }) {
    if (!team || busy) return;
    const body = teamIdentityBody(team, next, team.updated_at);
    if (!body) return;
    setBusy(true);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(team.id)}`, 'PATCH', body);
      toastSuccess(null, body.name ? `Renamed to ${body.name}` : 'Cohort changed');
    } catch (err) {
      const stale = err instanceof HttpError && err.status === 409;
      toastError(null, stale ? 'Someone changed this team first' : 'Could not save the team', stale ? 'The scorecard now shows their version; make the change again.' : (err as Error).message);
    } finally {
      setBusy(false);
      refresh();
    }
  }
  const onTitleChange = team && mayEdit ? (name: string) => { void save({ name }); } : undefined;
  const cohortPill = !team ? null : mayEdit ? (
    <Select
      variant="pill"
      tone="accent"
      size="sm"
      aria-label="Cohort"
      options={COHORT_OPTIONS}
      value={team.cohort}
      disabled={busy}
      onChange={(e) => { void save({ cohort: e.target.value as TeamCohort }); }}
      data-testid="scorecard-cohort"
    />
  ) : (
    <Chip tone="accent" uppercase size="xs">{team.cohort_label}</Chip>
  );
  return { onTitleChange, cohortPill };
}

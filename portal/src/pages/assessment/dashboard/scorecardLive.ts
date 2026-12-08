// AT-5 (audit AS-36): two people on one scorecard. The open page refetches when
// the tenant's events stream says someone else changed this team, or a run on
// it finished; a lead change carries the version the page was opened at, so
// the server can refuse a stale save by name (409) instead of overwriting.
import type { AssessmentSSEEvent } from '../knowledge/types.ts';

/** The notice to show after refetching for this event, or null when the event is not a reason to. */
export function scorecardRefetchNotice(event: AssessmentSSEEvent, teamId: string, mySub: string | null, since?: string): string | null {
  // The stream replays its buffer on connect; what happened before the page
  // loaded is already in what it fetched.
  if (since && 'ts' in event && event.ts && event.ts < since) return null;
  if (event.type === 'team.changed') {
    if (event.team_id !== teamId || event.by === mySub) return null;
    return `${event.by_name || 'Someone'} changed this team. The scorecard is up to date.`;
  }
  if (event.type === 'run.completed') {
    if (event.team_id !== teamId) return null;
    return `A ${event.command} run finished on this team. The scorecard is up to date.`;
  }
  return null;
}

/** PATCH /teams/:id body for Change lead. */
export function leadSaveBody(lead: string, version: string | undefined): { assessment_lead: string; expected_updated_at?: string } {
  return version ? { assessment_lead: lead.trim(), expected_updated_at: version } : { assessment_lead: lead.trim() };
}

export type TeamCohort = 'white_glove' | 'self_service' | 'general';
export const COHORT_OPTIONS: { value: TeamCohort; label: string }[] = [
  { value: 'white_glove', label: 'White Glove' },
  { value: 'self_service', label: 'Self-Service' },
  { value: 'general', label: 'General' },
];

/**
 * AT-8 (AS-17): PATCH /teams/:id body for a rename or a cohort change, made in place on the
 * scorecard header. Null when nothing changed or the name is blank.
 */
export function teamIdentityBody(
  current: { name: string; cohort: TeamCohort },
  next: { name?: string; cohort?: TeamCohort },
  version: string | undefined,
): { name?: string; cohort?: TeamCohort; expected_updated_at?: string } | null {
  const out: { name?: string; cohort?: TeamCohort; expected_updated_at?: string } = {};
  const name = next.name?.trim();
  if (name && name !== current.name) out.name = name;
  if (next.cohort && next.cohort !== current.cohort) out.cohort = next.cohort;
  if (!out.name && !out.cohort) return null;
  if (version) out.expected_updated_at = version;
  return out;
}

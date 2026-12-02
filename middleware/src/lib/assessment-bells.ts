// AT-5 (audit AS-26): the bell carries assessment work.
//
//   an N/A request        -> every lead who may decide it, never its requester
//   a decision on one     -> its requester (a run's launcher when a run asked), never the decider
//   a reset or an archive -> the team's assessors (routes/assessment.ts calls notifyAssessmentTeamLifecycle)
//   a publication, a sign-off -> the team's assessors, linking to it (notifyAssessmentTeamPublished)
//   a finished/failed run -> the person who launched it, unless they stopped it themselves
//
// The producers live in social-notify.ts beside the Social and Candidates ones;
// this module only gathers the names they print. Every function here never
// throws: the write it follows has already happened.
import { assessmentBroker } from './assessment-broker.js';
import { notifyAssessmentNaDecided, notifyAssessmentNaRequested, notifyAssessmentRunFinished } from './social-notify.js';
import * as M from '../mock/assessment.js';

async function teamName(teamId: string): Promise<string> {
  try {
    const { getTeamDetail } = await import('../providers/assessment.js');
    return (await getTeamDetail(teamId))?.team.name ?? teamId;
  } catch {
    return teamId;
  }
}

const dimensionTitle = (dimensionId: string): string => M.rubricDimension(dimensionId)?.title ?? `Dimension ${dimensionId}`;

/** A request was opened on a dimension (by a person, or by a run on its launcher's behalf). */
export async function naRequestedBell(teamId: string, ex: M.TeamException): Promise<string[]> {
  try {
    const requester = ex.requested_by && !ex.requested_by.startsWith('agent:') ? ex.requested_by : null;
    return await notifyAssessmentNaRequested({
      teamId, teamName: await teamName(teamId), dimensionId: ex.dimension_id, dimensionTitle: dimensionTitle(ex.dimension_id),
      requesterId: requester, requesterName: ex.requested_by_name || 'A scoring run', reason: ex.reason,
    });
  } catch {
    return [];
  }
}

/** A lead decided (or changed the decision on) a request. */
export async function naDecidedBell(teamId: string, ex: M.TeamException, decider: { sub: string; name: string }): Promise<string[]> {
  try {
    if (ex.status !== 'approved' && ex.status !== 'denied') return [];
    return await notifyAssessmentNaDecided({
      teamId, teamName: await teamName(teamId), dimensionId: ex.dimension_id, dimensionTitle: dimensionTitle(ex.dimension_id),
      requesterId: ex.requested_by ?? null, deciderId: decider.sub, deciderName: decider.name,
      status: ex.status, reason: ex.decision_reason ?? null,
    });
  } catch {
    return [];
  }
}

/** A run reached completed or failed: tell its launcher. */
export async function runFinishedBell(runId: string): Promise<string[]> {
  try {
    const { getRun } = await import('../providers/assessment.js');
    const run = await getRun(runId);
    if (!run || (run.status !== 'completed' && run.status !== 'failed')) return [];
    return await notifyAssessmentRunFinished({
      runId, command: run.command, teamId: run.team_id, teamName: run.team_id ? await teamName(run.team_id) : null,
      launchedBy: run.launched_by, stoppedBy: run.stopped_by ?? null, status: run.status, summary: run.summary || run.error || '',
    });
  } catch {
    return [];
  }
}

let stopListening: (() => void) | null = null;

/** Listens for terminal run events once per process; every completion path publishes one. */
export function startAssessmentBells(): void {
  if (stopListening) return;
  stopListening = assessmentBroker.subscribe((buffered) => {
    const ev = buffered.event;
    if (ev.type === 'run.completed' || ev.type === 'run.failed') void runFinishedBell(ev.run_id);
  });
}

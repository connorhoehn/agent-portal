// AT-2 (audit AS-2, AS-3): an assessment closes. A team is assessed in
// rounds; a lead publishes the round's result (each publication is stored with
// the result it published and never changes after), signs a round off, which
// locks it, and starts the next round on purpose, with a reason.
//
// Both stores take the same plan: the mock keeps the round on the team row and
// the publications in their own fixture; Aurora keeps the round in
// assessment_teams.current_round (JSONB) and the publications in
// assessment_team_publications (schema/assessment_schema.sql).

import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import * as M from '../mock/assessment.js';
import * as A from './assessment-aurora.js';
import { dimensionCertification, listRuns, type TeamActor } from './assessment.js';

/** The round a team is in now; a team that never started another is in round 1, opened when it was created. */
export function currentRound(team: M.MockTeam): M.AssessmentRound {
  return team.current_round ?? {
    number: 1, opened_at: team.created_at, opened_by: team.assessment_lead || 'the program', reason: null,
    signed_off_at: null, signed_off_by: null,
  };
}

/** "2 Dec 2026", the date as a reader says it. */
function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** The sentence a write to a locked round is refused with. */
export function lockedSentence(team: M.MockTeam, round: M.AssessmentRound): string {
  return `Round ${round.number} of ${team.name} was signed off by ${round.signed_off_by ?? 'a lead'} on ${dateLabel(round.signed_off_at ?? round.opened_at)} and is locked, `
    + `so its scores, evidence and exceptions cannot change. A lead can start round ${round.number + 1} to assess again.`;
}

async function readTeam(id: string): Promise<M.MockTeam | null> {
  return config.mock.aurora ? M.activeTeams().find((t) => t.id === id) ?? null : A.fetchTeam(id);
}

async function readDims(id: string): Promise<Record<string, M.MockDimensionScore>> {
  return (config.mock.aurora ? M.scoresFor(id) : await A.fetchDimensionScores(id)) ?? {};
}

async function targetLevel(): Promise<number> {
  return config.mock.aurora ? M.configuration().target_level : (await A.fetchConfiguration()).target_level;
}

/**
 * Null when team `id` may be written; otherwise the plain sentence the write is
 * refused with (its round is signed off). An unknown team is not this check's
 * business: the write's own 404 says so.
 */
export async function lockedRefusal(id: string): Promise<string | null> {
  const team = await readTeam(id);
  if (!team) return null;
  const round = currentRound(team);
  return round.signed_off_at ? lockedSentence(team, round) : null;
}

/** What the team's result is right now, as a publication freezes it. */
function snapshot(team: M.MockTeam, dims: Record<string, M.MockDimensionScore>, target: number): Pick<M.TeamPublication, 'dimensions' | 'exceptions' | 'target_level'> {
  const round = currentRound(team);
  const inRound = (e: M.Evidence) => !e.withdrawn_at && (round.number === 1 || e.captured_at >= round.opened_at);
  return {
    target_level: target,
    dimensions: M.DIMENSION_IDS.map((d): M.PublicationDimension => {
      const score = dims[d];
      if (!score) return { dimension_id: d, level: null, is_na: false, verified_level: null, claimed_level: null, evidence_counted: 0 };
      const cert = dimensionCertification(score, target);
      return {
        dimension_id: d, level: score.current_level, is_na: score.is_na,
        verified_level: cert.verified_level, claimed_level: cert.claimed_level,
        evidence_counted: score.evidence.filter(inRound).length,
      };
    }),
    exceptions: team.exceptions
      .filter((e) => e.status === 'requested' || e.status === 'denied')
      .map((e): M.PublicationException => ({
        dimension_id: e.dimension_id, status: e.status, reason: e.reason,
        requested_by_name: e.requested_by_name ?? null, decision_reason: e.decision_reason ?? null,
      })),
  };
}

export type PublishResult =
  | { ok: true; publication: M.TeamPublication; round: M.AssessmentRound }
  | { ok: false; status: number; reason: string };

/**
 * Publish team `id`'s result: refused while one of its runs is in flight or an
 * N/A request waits for a decision (each named), and on a signed-off round.
 * `signOff` also closes the round: the signer and the time go on the round and
 * it locks. The caller has checked the actor may sign off.
 */
export async function publishTeamReport(
  id: string, actor: TeamActor, opts: { note?: unknown; signOff: boolean },
): Promise<PublishResult> {
  const team = await readTeam(id);
  if (!team) return { ok: false, status: 404, reason: `team ${id} not found` };
  const round = currentRound(team);
  if (round.signed_off_at) return { ok: false, status: 409, reason: lockedSentence(team, round) };
  const running = await listRuns({ team: id, status: 'running' });
  if (running.length) {
    const names = running.map((r) => r.command).join(', ');
    return { ok: false, status: 409, reason: `${team.name} has a run in flight (${names}), so its result is still changing. Publish when it finishes.` };
  }
  const pending = team.exceptions.filter((e) => e.status === 'requested');
  if (pending.length) {
    const which = pending.map((e) => `dimension ${e.dimension_id}${e.requested_by_name ? ` (asked by ${e.requested_by_name})` : ''}`).join(', ');
    return { ok: false, status: 409, reason: `An N/A request on ${which} is waiting for a lead's decision. Decide it before publishing.` };
  }
  const note = typeof opts.note === 'string' && opts.note.trim() ? opts.note.trim().slice(0, 2000) : null;
  const now = clock.nowIso();
  const publication: M.TeamPublication = {
    id: `PUB-${randomUUID().slice(0, 8)}`, team_id: id, round_number: round.number,
    kind: opts.signOff ? 'sign_off' : 'report', published_at: now, published_by: actor.sub, published_by_name: actor.name, note,
    ...snapshot(team, await readDims(id), await targetLevel()),
  };
  const nextRound: M.AssessmentRound = opts.signOff ? { ...round, signed_off_at: now, signed_off_by: actor.name } : round;
  if (config.mock.aurora) {
    M.publicationsFixture.rows().push(publication);
    if (opts.signOff) { team.current_round = nextRound; team.updated_at = now; }
  } else {
    await A.withTeamTransaction(id, async () => {
      await A.insertPublication(publication);
      if (opts.signOff) await A.setCurrentRound(id, nextRound);
    });
  }
  return { ok: true, publication, round: nextRound };
}

/** Team `id`'s publications, newest first; null for an unknown team. */
export async function listPublications(id: string): Promise<{ round: M.AssessmentRound; publications: M.TeamPublication[] } | null> {
  const team = await readTeam(id);
  if (!team) return null;
  const all = config.mock.aurora ? M.publications().filter((p) => p.team_id === id) : await A.fetchPublications(id);
  return { round: currentRound(team), publications: [...all].sort((a, b) => b.published_at.localeCompare(a.published_at)) };
}

export async function getPublication(id: string, publicationId: string): Promise<M.TeamPublication | null> {
  if (config.mock.aurora) return M.publications().find((p) => p.team_id === id && p.id === publicationId) ?? null;
  return A.fetchPublication(id, publicationId);
}

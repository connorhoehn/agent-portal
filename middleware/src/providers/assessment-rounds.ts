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
import { assertRoundsOpen, dimensionCertification, getProvenance, listRuns, resetAssessment, type ResetOutcome, type TeamActor } from './assessment.js';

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
  const confirmed = new Set((round.confirmed ?? []).map((c) => c.provenance_id));
  const inRound = (e: M.Evidence) => !e.withdrawn_at
    && (round.number === 1 || e.captured_at >= round.opened_at || confirmed.has(e.source_ref));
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
    notes: await roundNotesFor(id, round.number),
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
export async function listPublications(id: string): Promise<{ round: M.AssessmentRound; publications: M.TeamPublication[]; notes: M.RoundNote[] } | null> {
  const team = await readTeam(id);
  if (!team) return null;
  const all = config.mock.aurora ? M.publications().filter((p) => p.team_id === id) : await A.fetchPublications(id);
  const round = currentRound(team);
  return {
    round, publications: [...all].sort((a, b) => b.published_at.localeCompare(a.published_at)),
    notes: await roundNotesFor(id, round.number),
  };
}

/** AT-6 (AS-37): the notes kept on team `id`'s round `round`, oldest first. */
export async function roundNotesFor(id: string, round: number): Promise<M.RoundNote[]> {
  if (!config.mock.aurora) return A.fetchRoundNotes(id, round);
  return M.roundNotes().filter((n) => n.team_id === id && n.round_number === round).sort((a, b) => a.saved_at.localeCompare(b.saved_at));
}

/**
 * AT-6 (AS-37): keep a note on team `id`'s current round, recorded with who
 * and when. A signed-off round refuses it in the lock's sentence
 * (assertRoundsOpen throws). Null for an unknown team.
 */
export async function addRoundNote(
  id: string, actor: TeamActor,
  input: { dimension_id: string | null; title: string; text: string; draft_run_id: string | null; source: M.RoundNote['source'] },
): Promise<M.RoundNote | null> {
  await assertRoundsOpen([id]);
  const team = await readTeam(id);
  if (!team) return null;
  const note: M.RoundNote = {
    id: `RN-${randomUUID().slice(0, 8)}`, team_id: id, round_number: currentRound(team).number, dimension_id: input.dimension_id,
    source: input.source, title: input.title.slice(0, 200), text: input.text.slice(0, 8000), draft_run_id: input.draft_run_id,
    saved_by: actor.sub, saved_by_name: actor.name, saved_at: clock.nowIso(),
  };
  if (config.mock.aurora) M.roundNotesFixture.rows().push(note);
  else await A.withTeamTransaction(id, () => A.insertRoundNote(note));
  return note;
}

export async function getPublication(id: string, publicationId: string): Promise<M.TeamPublication | null> {
  if (config.mock.aurora) return M.publications().find((p) => p.team_id === id && p.id === publicationId) ?? null;
  return A.fetchPublication(id, publicationId);
}

export type NextRoundResult =
  | { ok: true; round: M.AssessmentRound; outcome: ResetOutcome; closed: M.TeamPublication | null }
  | { ok: false; status: number; reason: string };

/**
 * Start team `id`'s next round (AT-2; this is what Reset became). A lead's
 * explicit act with a reason. What carries forward: the previous round's
 * levels stay on the team as its previous result (the starting reference the
 * scorecard shows) and every piece of evidence stays, but the new round's
 * scores start unassessed and evidence captured before the round opened is not
 * counted in its publications until it is recorded again. A round nobody
 * signed off is kept as a 'round_closed' publication first, so re-assessing
 * never loses a result. The caller has checked the actor may do this.
 */
export async function startNextRound(id: string, actor: TeamActor, reasonRaw: unknown): Promise<NextRoundResult> {
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim().slice(0, 500) : '';
  if (!reason) return { ok: false, status: 400, reason: 'Say why a new round is starting; the reason is kept with the round.' };
  const team = await readTeam(id);
  if (!team) return { ok: false, status: 404, reason: `team ${id} not found` };
  const running = await listRuns({ team: id, status: 'running' });
  if (running.length) {
    return { ok: false, status: 409, reason: `${team.name} has a run in flight (${running.map((r) => r.command).join(', ')}). Start the new round when it finishes.` };
  }
  const round = currentRound(team);
  const now = clock.nowIso();
  const closed: M.TeamPublication | null = round.signed_off_at ? null : {
    id: `PUB-${randomUUID().slice(0, 8)}`, team_id: id, round_number: round.number, kind: 'round_closed',
    published_at: now, published_by: actor.sub, published_by_name: actor.name,
    note: `Closed without sign-off when round ${round.number + 1} started: ${reason}`,
    ...snapshot(team, await readDims(id), await targetLevel()),
    notes: await roundNotesFor(id, round.number),
  };
  const next: M.AssessmentRound = { number: round.number + 1, opened_at: now, opened_by: actor.name, reason, signed_off_at: null, signed_off_by: null };
  const lead = `Round ${next.number} started by ${actor.name}, ${dateLabel(now)}: ${reason}.`;
  let outcome: ResetOutcome | null;
  if (config.mock.aurora) {
    if (closed) M.publicationsFixture.rows().push(closed);
    outcome = await resetAssessment(id, actor, { lead });
    if (outcome) team.current_round = next;
  } else {
    outcome = await A.withTeamTransaction(id, async () => {
      if (closed) await A.insertPublication(closed);
      const o = await resetAssessment(id, actor, { lead });
      if (o) await A.setCurrentRound(id, next);
      return o;
    });
  }
  if (!outcome) return { ok: false, status: 404, reason: `team ${id} not found` };
  return { ok: true, round: next, outcome, closed };
}

export type ConfirmEvidenceResult =
  | { ok: true; round: M.AssessmentRound; confirmation: M.RoundConfirmation }
  | { ok: false; status: number; reason: string };

/**
 * AT-8: carry one earlier round's ledger entry into the current round. A new
 * round counts only what is captured after it opened; evidence that still
 * holds is confirmed here by a person, under their own session, rather than
 * recorded again. The confirmation is kept on the round (who, when), so the
 * round's publication counts it and the ledger says who carried it. Refused on
 * a signed-off round, in round 1 (nothing came before), for an entry that
 * already counts, and for one the ledger does not hold. Confirming twice is
 * the first confirmation, unchanged.
 */
export async function confirmEarlierEvidence(id: string, actor: TeamActor, provenanceRaw: unknown): Promise<ConfirmEvidenceResult> {
  const provenanceId = typeof provenanceRaw === 'string' ? provenanceRaw.trim() : '';
  if (!provenanceId) return { ok: false, status: 400, reason: 'Say which ledger entry to confirm (provenance_id).' };
  const team = await readTeam(id);
  if (!team) return { ok: false, status: 404, reason: `team ${id} not found` };
  const round = currentRound(team);
  if (round.signed_off_at) return { ok: false, status: 409, reason: lockedSentence(team, round) };
  if (round.number === 1) return { ok: false, status: 409, reason: `${team.name} is in its first round, so there is no earlier evidence to confirm.` };
  const ledger = await getProvenance(id);
  const entry = ledger?.items.find((i) => i.provenance_id === provenanceId);
  if (!entry) return { ok: false, status: 404, reason: 'No such entry in this team\'s evidence ledger.' };
  if (entry.captured_at >= round.opened_at) {
    return { ok: false, status: 409, reason: `This evidence was recorded in round ${round.number}, so it already counts.` };
  }
  const existing = round.confirmed?.find((c) => c.provenance_id === provenanceId);
  if (existing) return { ok: true, round, confirmation: existing };
  const confirmation: M.RoundConfirmation = { provenance_id: provenanceId, confirmed_by: actor.name, confirmed_at: clock.nowIso() };
  const next: M.AssessmentRound = { ...round, confirmed: [...(round.confirmed ?? []), confirmation] };
  if (config.mock.aurora) team.current_round = next;
  else await A.setCurrentRound(id, next);
  return { ok: true, round: next, confirmation };
}

/** AT-2: each live team's newest publication, by team id (the Reports page's "last published"). */
export async function latestPublicationsByTeam(): Promise<Record<string, M.TeamPublication>> {
  const all = config.mock.aurora ? M.publications() : await A.fetchLatestPublications();
  const out: Record<string, M.TeamPublication> = {};
  for (const p of all) {
    const seen = out[p.team_id];
    if (!seen || p.published_at > seen.published_at) out[p.team_id] = p;
  }
  return out;
}

/**
 * AT-2: the Reports page's "Publish report", stored. A portfolio publication
 * is a snapshot of every live team's latest published result at that moment
 * (a team that never published says so), with who and when. Teams publish
 * their own results; this records which results the portfolio stood on.
 */
export async function publishPortfolio(actor: TeamActor, noteRaw: unknown): Promise<M.PortfolioPublication> {
  const teams = config.mock.aurora ? M.activeTeams() : await A.fetchAllTeams();
  const latest = await latestPublicationsByTeam();
  const note = typeof noteRaw === 'string' && noteRaw.trim() ? noteRaw.trim().slice(0, 2000) : null;
  const publication: M.PortfolioPublication = {
    id: `PPUB-${randomUUID().slice(0, 8)}`, published_at: clock.nowIso(), published_by: actor.sub, published_by_name: actor.name,
    note, target_level: await targetLevel(),
    teams: [...teams].sort((a, b) => a.name.localeCompare(b.name)).map((t): M.PortfolioTeamEntry => {
      const p = latest[t.id];
      return {
        team_id: t.id, team_name: t.name, publication_id: p?.id ?? null, round_number: p?.round_number ?? null,
        kind: p?.kind ?? null, published_at: p?.published_at ?? null, published_by_name: p?.published_by_name ?? null,
      };
    }),
  };
  if (config.mock.aurora) M.portfolioPublicationsFixture.rows().push(publication);
  else await A.insertPortfolioPublication(publication);
  return publication;
}

/** AT-2: stored portfolio publications, newest first, and each team's latest publication now. */
export async function listPortfolioPublications(): Promise<{ publications: M.PortfolioPublication[]; latest_by_team: Record<string, M.TeamPublication> }> {
  const all = config.mock.aurora ? [...M.portfolioPublications()] : await A.fetchPortfolioPublications();
  return { publications: all.sort((a, b) => b.published_at.localeCompare(a.published_at)), latest_by_team: await latestPublicationsByTeam() };
}

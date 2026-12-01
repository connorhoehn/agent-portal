// Retention's own statements on tables nobody else deletes from (row I6.3; SHARED-FILES: "RETENTION's deletion log
// and its redaction of a candidate's contact details live in lib/interviews/retention/"): the consents and the
// scorecards of interviews past their record period, and a candidate's contact details on request, with the free-text
// reasons written on their applications' stage moves (the stage, the time and who moved it stay).
//
// Memory half over the registered fixtures (mock/interviews.ts, mock/interviews-consents.ts), chosen as every
// interviews store chooses; the SQL half over the Data API's `exec`, injected so the tests run against canned rows.
// Each answers how many rows it changed, so a repeat answers 0.

import type { SqlParameter } from '@aws-sdk/client-rds-data';
import { config } from '../../../config.js';
import { interviewApplicationsFixture, interviewCandidatesFixture, interviewScorecardsFixture, interviewsFixture } from '../../../mock/interviews.js';
import { interviewConsentsFixture } from '../../../mock/interviews-consents.js';
import type { SqlExec } from '../store-sql.js';
import type { CompetencyRating } from '../types.js';
import { REDACTED_CONTACT, REDACTED_REASON, isRedacted, redactCandidateText } from './rules.js';

export interface RecordStatements {
  eraseConsents(interviewIds: readonly string[]): Promise<number>;
  eraseScorecards(interviewIds: readonly string[]): Promise<number>;
  /** Take the candidate's contact details out (rules.ts REDACTED_CONTACT). 1 when it changed the row, 0 when already done or unknown. */
  redactCandidate(candidateId: string): Promise<number>;
  /**
   * Every reason written on a stage move of the candidate's applications becomes REDACTED_REASON (a move without a reason keeps
   * none). How many applications it changed: 0 when already done or unknown.
   */
  redactStageReasons(candidateId: string): Promise<number>;
  /**
   * The candidate's name and address replaced with rules.ts CANDIDATE_PLACEHOLDER in the submitted scorecards of their
   * interviews (the summary and each rating's note), every version. Run before `redactCandidate`, which takes the name it
   * matches. How many scorecards it changed: 0 when already done, unknown, or already redacted.
   */
  redactScorecardText(candidateId: string): Promise<number>;
}

/** One scorecard's text after the redaction, or null when nothing in it names the candidate. */
export function redactedScorecardText(card: { summary: string; ratings: CompetencyRating[] }, who: { name: string; email: string }): { summary: string; ratings: CompetencyRating[] } | null {
  const summary = redactCandidateText(card.summary, who);
  const ratings = card.ratings.map((r) => ({ ...r, note: redactCandidateText(r.note, who) }));
  const changed = summary !== card.summary || ratings.some((r, i) => r.note !== card.ratings[i]!.note);
  return changed ? { summary, ratings } : null;
}

function spliceWhere<T>(rows: T[], drop: (r: T) => boolean): number {
  let n = 0;
  for (let i = rows.length - 1; i >= 0; i -= 1) if (drop(rows[i]!)) { rows.splice(i, 1); n += 1; }
  return n;
}

export class MemoryRecordStatements implements RecordStatements {
  async eraseConsents(ids: readonly string[]): Promise<number> {
    return spliceWhere(interviewConsentsFixture.rows(), (r) => ids.includes(r.interviewId));
  }
  async eraseScorecards(ids: readonly string[]): Promise<number> {
    return spliceWhere(interviewScorecardsFixture.rows(), (r) => ids.includes(r.interviewId));
  }
  async redactCandidate(candidateId: string): Promise<number> {
    const row = interviewCandidatesFixture.rows().find((c) => c.id === candidateId);
    if (!row || isRedacted(row)) return 0;
    Object.assign(row, REDACTED_CONTACT);
    return 1;
  }
  async redactStageReasons(candidateId: string): Promise<number> {
    let n = 0;
    for (const app of interviewApplicationsFixture.rows()) {
      if (app.candidateId !== candidateId) continue;
      const changes = app.history.filter((h) => h.reason !== null && h.reason !== REDACTED_REASON);
      for (const h of changes) h.reason = REDACTED_REASON;
      if (changes.length) n += 1;
    }
    return n;
  }
  async redactScorecardText(candidateId: string): Promise<number> {
    const who = interviewCandidatesFixture.rows().find((c) => c.id === candidateId);
    if (!who || isRedacted(who)) return 0;
    const apps = new Set(interviewApplicationsFixture.rows().filter((a) => a.candidateId === candidateId).map((a) => a.id));
    const ivs = new Set(interviewsFixture.rows().filter((i) => apps.has(i.applicationId)).map((i) => i.id));
    let n = 0;
    for (const card of interviewScorecardsFixture.rows()) {
      if (!ivs.has(card.interviewId)) continue;
      const next = redactedScorecardText(card, who);
      if (next) { Object.assign(card, next); n += 1; }
    }
    return n;
  }
}

/** `IN (:id0, :id1, …)` and its parameters. The Data API has no array parameter. */
function idList(ids: readonly string[]): { sql: string; params: SqlParameter[] } {
  const params = ids.map((id, i) => ({ name: `id${i}`, value: { stringValue: id } }));
  return { sql: params.map((p) => `:${p.name}`).join(', '), params };
}

export const eraseConsentsSql = (list: string): string => `DELETE FROM interview_consents WHERE interview_id IN (${list}) RETURNING interview_id`;
export const eraseScorecardsSql = (list: string): string => `DELETE FROM interview_scorecards WHERE interview_id IN (${list}) RETURNING id`;
/** The candidate's own fields, and the lower-cased address their applications hold for the one-per-opening rule, so it goes with the address. */
export const REDACT_CANDIDATE_SQL = `WITH keys AS (
    UPDATE interview_applications SET email_key = NULL WHERE candidate_id = :id AND email_key IS NOT NULL RETURNING id)
  UPDATE interview_candidates
  SET name = :name, email = :email, headline = :headline, location = :location, notes = :notes
  WHERE id = :id AND NOT (name = :name AND email = :email)
  RETURNING id`;

/** Each application of the candidate that still holds a reason of its own: every non-null reason in `history` set to the phrase, in order. */
export const REDACT_STAGE_REASONS_SQL = `UPDATE interview_applications a
  SET history = (SELECT jsonb_agg(CASE WHEN e->>'reason' IS NULL THEN e ELSE jsonb_set(e, '{reason}', to_jsonb(:phrase::text)) END ORDER BY i)
                 FROM jsonb_array_elements(a.history) WITH ORDINALITY AS h(e, i))
  WHERE a.candidate_id = :id
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(a.history) AS x(e) WHERE x.e->>'reason' IS NOT NULL AND x.e->>'reason' <> :phrase)
  RETURNING a.id`;

/** The candidate's name and address, while they still hold them. */
export const CANDIDATE_CONTACT_SQL = 'SELECT name, email FROM interview_candidates WHERE id = :id';
/** Every submitted scorecard (every version) of the candidate's interviews. */
export const CANDIDATE_SCORECARDS_SQL = `SELECT s.id, s.summary, s.ratings::text AS ratings FROM interview_scorecards s
  JOIN interviews i ON i.id = s.interview_id
  JOIN interview_applications a ON a.id = i.application_id
  WHERE a.candidate_id = :id`;
/** One scorecard's text, rewritten by redactedScorecardText (the same function the memory half uses). */
export const REDACT_SCORECARD_TEXT_SQL = 'UPDATE interview_scorecards SET summary = :summary, ratings = CAST(:ratings AS jsonb) WHERE id = :sid RETURNING id';

export class SqlRecordStatements implements RecordStatements {
  constructor(private readonly exec: SqlExec) {}
  async eraseConsents(ids: readonly string[]): Promise<number> {
    if (!ids.length) return 0;
    const l = idList(ids);
    return (await this.exec(eraseConsentsSql(l.sql), l.params)).length;
  }
  async eraseScorecards(ids: readonly string[]): Promise<number> {
    if (!ids.length) return 0;
    const l = idList(ids);
    return (await this.exec(eraseScorecardsSql(l.sql), l.params)).length;
  }
  async redactCandidate(candidateId: string): Promise<number> {
    const t = (name: string, value: string): SqlParameter => ({ name, value: { stringValue: value } });
    const r = REDACTED_CONTACT;
    return (await this.exec(REDACT_CANDIDATE_SQL, [t('id', candidateId), t('name', r.name), t('email', r.email), t('headline', r.headline), t('location', r.location), t('notes', r.notes)])).length;
  }
  async redactStageReasons(candidateId: string): Promise<number> {
    const t = (name: string, value: string): SqlParameter => ({ name, value: { stringValue: value } });
    return (await this.exec(REDACT_STAGE_REASONS_SQL, [t('id', candidateId), t('phrase', REDACTED_REASON)])).length;
  }
  async redactScorecardText(candidateId: string): Promise<number> {
    const t = (name: string, value: string): SqlParameter => ({ name, value: { stringValue: value } });
    const [row] = await this.exec(CANDIDATE_CONTACT_SQL, [t('id', candidateId)]);
    if (!row) return 0;
    const who = { name: String(row['name'] ?? ''), email: String(row['email'] ?? '') };
    if (isRedacted(who)) return 0;
    let n = 0;
    for (const card of await this.exec(CANDIDATE_SCORECARDS_SQL, [t('id', candidateId)])) {
      const raw = card['ratings'];
      const ratings = (typeof raw === 'string' ? JSON.parse(raw) : Array.isArray(raw) ? raw : []) as CompetencyRating[];
      const next = redactedScorecardText({ summary: String(card['summary'] ?? ''), ratings }, who);
      if (!next) continue;
      n += (await this.exec(REDACT_SCORECARD_TEXT_SQL, [t('sid', String(card['id'])), t('summary', next.summary), t('ratings', JSON.stringify(next.ratings))])).length;
    }
    return n;
  }
}

let current: RecordStatements | null = null;
export function recordStatements(): RecordStatements {
  return (current ??= config.mock?.aurora
    ? new MemoryRecordStatements()
    : new SqlRecordStatements(async (sql, params) => (await import('../../../providers/aurora.js')).exec(sql, params)));
}
export function setRecordStatements(next: RecordStatements | null): void { current = next; }

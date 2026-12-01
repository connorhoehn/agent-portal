// Retention's own statements (lib/interviews/retention/records.ts): consents and scorecards by interview, and the
// redaction of a candidate's contact details, in memory over the fixtures and as SQL.
jest.mock('../../../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));
import { fixtureRegistry } from '../../../../mock/core/index.js';
import { interviewConsentsFixture } from '../../../../mock/interviews-consents.js';
import { interviewApplicationsFixture, interviewCandidatesFixture, interviewScorecardsFixture } from '../../../../mock/interviews.js';
import { CANDIDATE_CONTACT_SQL, CANDIDATE_SCORECARDS_SQL, MemoryRecordStatements, REDACT_CANDIDATE_SQL, REDACT_SCORECARD_TEXT_SQL, REDACT_STAGE_REASONS_SQL, SqlRecordStatements } from '../records.js';
import { redactCandidateText } from '../rules.js';
import { REDACTED_REASON } from '../rules.js';

afterEach(() => fixtureRegistry.resetAll('default'));

describe('in memory', () => {
  const r = new MemoryRecordStatements();
  it('erases the consents and scorecards of the named interviews only, and a repeat erases nothing', async () => {
    expect(await r.eraseConsents(['iv-d7q4n9xe', 'iv-f2b6t5zh'])).toBe(2);
    expect(await r.eraseConsents(['iv-d7q4n9xe'])).toBe(0);
    expect(interviewConsentsFixture.rows().map((c) => c.interviewId)).not.toContain('iv-d7q4n9xe');
    expect(interviewConsentsFixture.rows().length).toBeGreaterThan(0);
    const before = interviewScorecardsFixture.rows().length;
    expect(await r.eraseScorecards(['iv-j6x2d9sb'])).toBeGreaterThan(0);
    expect(interviewScorecardsFixture.rows().length).toBeLessThan(before);
  });
  it('redacts a candidate once', async () => {
    expect(await r.redactCandidate('cand-88j9dpte')).toBe(1);
    expect(await r.redactCandidate('cand-88j9dpte')).toBe(0);
    expect(await r.redactCandidate('cand-nobody')).toBe(0);
    expect(interviewCandidatesFixture.rows().find((c) => c.id === 'cand-88j9dpte')).toMatchObject({ name: 'Name removed', email: '', location: '', source: 'Careers page' });
  });
  it('replaces every reason on the candidate\'s stage moves with the one phrase, keeps the stage, time and mover, and a repeat changes nothing', async () => {
    const before = structuredClone(interviewApplicationsFixture.rows().find((a) => a.id === 'app-7b69njmx')!.history);
    const others = structuredClone(interviewApplicationsFixture.rows().filter((a) => a.candidateId !== 'cand-rx6tcaqj'));
    expect(before.some((h) => h.reason !== null)).toBe(true);
    expect(await r.redactStageReasons('cand-rx6tcaqj')).toBe(1);
    const after = interviewApplicationsFixture.rows().find((a) => a.id === 'app-7b69njmx')!.history;
    expect(after.map((h) => [h.stage, h.at, h.by])).toEqual(before.map((h) => [h.stage, h.at, h.by]));
    expect(after.map((h) => h.reason)).toEqual(before.map((h) => (h.reason === null ? null : REDACTED_REASON)));
    expect(JSON.stringify(after)).not.toMatch(/payments interest/);
    expect(await r.redactStageReasons('cand-rx6tcaqj')).toBe(0);
    expect(await r.redactStageReasons('cand-nx59ftdv')).toBe(0); // no reasons written
    expect(await r.redactStageReasons('cand-nobody')).toBe(0);
    expect(interviewApplicationsFixture.rows().filter((a) => a.candidateId !== 'cand-rx6tcaqj')).toEqual(others);
  });
});

describe('as SQL', () => {
  it('names each id as its own parameter and counts the rows returned', async () => {
    const seen: [string, unknown][] = [];
    const r = new SqlRecordStatements(async (sql, params) => { seen.push([sql, params]); return [{ id: 'a' }, { id: 'b' }]; });
    expect(await r.eraseScorecards(['iv-1', 'iv-2'])).toBe(2);
    expect(await r.eraseConsents([])).toBe(0);
    expect(await r.redactCandidate('cand-1')).toBe(2);
    expect(seen[0]![0]).toBe('DELETE FROM interview_scorecards WHERE interview_id IN (:id0, :id1) RETURNING id');
    expect(seen[0]![1]).toEqual([{ name: 'id0', value: { stringValue: 'iv-1' } }, { name: 'id1', value: { stringValue: 'iv-2' } }]);
    expect(seen[1]![0]).toBe(REDACT_CANDIDATE_SQL);
    // The lower-cased address the applications hold for the one-per-opening rule goes with the address (hardening H5, finding 6).
    expect(REDACT_CANDIDATE_SQL).toMatch(/UPDATE interview_applications SET email_key = NULL WHERE candidate_id = :id/);
    expect(await r.redactStageReasons('cand-1')).toBe(2);
    expect(seen[2]![0]).toBe(REDACT_STAGE_REASONS_SQL);
    expect(seen[2]![1]).toEqual([{ name: 'id', value: { stringValue: 'cand-1' } }, { name: 'phrase', value: { stringValue: REDACTED_REASON } }]);
    // Only the candidate's applications, only an application that still holds a reason of its own; the stage, time and mover stay.
    expect(REDACT_STAGE_REASONS_SQL).toMatch(/WHERE a\.candidate_id = :id/);
    expect(REDACT_STAGE_REASONS_SQL).toMatch(/x\.e->>'reason' <> :phrase/);
    expect(REDACT_STAGE_REASONS_SQL).toMatch(/jsonb_set\(e, '\{reason\}'/);
    expect(seen).toHaveLength(3);
  });
});

describe('the scorecard text (C-33, CA-23)', () => {
  const who = { name: 'Ingrid Al Berg', email: 'ingrid.berg@example.com' };
  it('replaces the address, the full name and each name part of three letters or more as a whole word, case aside', () => {
    expect(redactCandidateText('INGRID AL BERG wrote to Ingrid.Berg@Example.com; ingrid did well, Al too, Bergman did not, nor Ingrids.', who))
      .toBe('[candidate] wrote to [candidate]; [candidate] did well, Al too, Bergman did not, nor Ingrids.');
    expect(redactCandidateText('Nothing to change.', who)).toBe('Nothing to change.');
  });
  it('in SQL reads the name and address, rewrites only the scorecards that name the candidate, and stops once redacted', async () => {
    const seen: [string, unknown][] = [];
    const r = new SqlRecordStatements(async (sql, params) => {
      seen.push([sql, params]);
      if (sql === CANDIDATE_CONTACT_SQL) return [who];
      if (sql === CANDIDATE_SCORECARDS_SQL) return [{ id: 'sc-1', summary: 'Ingrid was clear.', ratings: JSON.stringify([{ competencyId: 'c', rating: 3, note: 'Berg asked well.' }]) }, { id: 'sc-2', summary: 'Fine.', ratings: '[]' }];
      return [{ id: 'sc-1' }];
    });
    expect(await r.redactScorecardText('cand-1')).toBe(1);
    expect(seen.map((x) => x[0])).toEqual([CANDIDATE_CONTACT_SQL, CANDIDATE_SCORECARDS_SQL, REDACT_SCORECARD_TEXT_SQL]);
    expect(seen[2]![1]).toEqual([{ name: 'sid', value: { stringValue: 'sc-1' } }, { name: 'summary', value: { stringValue: '[candidate] was clear.' } }, { name: 'ratings', value: { stringValue: JSON.stringify([{ competencyId: 'c', rating: 3, note: '[candidate] asked well.' }]) } }]);
    const done = new SqlRecordStatements(async (sql) => (sql === CANDIDATE_CONTACT_SQL ? [{ name: 'Name removed', email: '' }] : []));
    expect(await done.redactScorecardText('cand-1')).toBe(0);
  });
});

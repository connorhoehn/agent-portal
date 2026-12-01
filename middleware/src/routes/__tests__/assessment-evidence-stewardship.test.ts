// AT-4 (audit AS-5, AS-25, AS-33, AS-35, AS-40): evidence and exceptions can
// be managed. Server refusals first, then the happy paths:
//   - a lead cannot approve a request they opened, nor one a run they started opened
//   - a note is recorded under the session's name, never a name in the body
//   - evidence is withdrawn with a reason (never without), stays in the record,
//     and only its author may correct its text, while the dimension is undecided
//   - "Request N/A" opens an exception under the session; a lead's decision can
//     be changed with a reason and both decisions stay in the history
//
// Same harness as assessment-exceptions.test.ts.

jest.mock('../../config.js', () => ({ config: { mock: { aurora: true }, auth: {} } }));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
    ] },
    { id: 'lead-assessor', tenant: 'assessment', label: 'Lead Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
      'ApproveException', 'PublishReport', 'ManageKnowledge', 'ViewObservability',
    ] },
  ],
}));

import express from 'express';
import request from '../../test-support/http.js';
import { assessmentRouter } from '../assessment.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Session } from '../../lib/session.js';
import * as M from '../../mock/assessment.js';
import * as provider from '../../providers/assessment.js';

const ASSESSOR = { role: 'assessor', sub: 'u-asha', name: 'Asha Nair' } as const;
const OTHER_ASSESSOR = { role: 'assessor', sub: 'u-omar', name: 'Omar Haddad' } as const;
const LEAD_A = { role: 'lead-assessor', sub: 'u-lead-a', name: 'Farah Osei' } as const;
const LEAD_B = { role: 'lead-assessor', sub: 'u-lead-b', name: 'Jonas Lindqvist' } as const;

function as(session: Partial<Session>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { tenant: 'assessment', grants: {}, iat: 0, ...session } as Session;
    next();
  });
  app.use('/api/assessment', assessmentRouter);
  app.use(errorHandler);
  return app;
}

/** An undecided dimension with no exception on it. */
function freeDimension(teamId: string): string {
  const team = M.findTeam(teamId)!;
  const used = new Set(team.exceptions.map((e) => e.dimension_id));
  const dims = M.scoresFor(teamId) ?? {};
  const dim = M.DIMENSION_IDS.find((d) => !used.has(d) && (dims[d]?.current_level ?? null) === null && !dims[d]?.is_na);
  if (!dim) throw new Error(`${teamId} has no undecided dimension without an exception`);
  return dim;
}

async function addNote(session: Partial<Session>, teamId: string, dim: string, text: string) {
  const res = await request(as(session)).post(`/api/assessment/teams/${teamId}/intake/text`)
    .send({ dimension_id: dim, text, source_type: 'touchpoint', title: '1:1 note' });
  expect(res.status).toBe(201);
  return res.body as M.EvidenceLogItem;
}

async function history(teamId: string, dim: string) {
  const res = await request(as(ASSESSOR)).get(`/api/assessment/teams/${teamId}`);
  return (res.body.dimensions as Array<{ id: string; history: M.DimensionHistoryEntry[] }>).find((d) => d.id === dim)!.history;
}

describe('AT-4 server refusals', () => {
  it('refuses a lead approving a request they opened themselves, in a plain sentence', async () => {
    const dim = freeDimension('TEAM-003');
    const opened = await request(as(LEAD_A)).post('/api/assessment/teams/TEAM-003/exceptions')
      .send({ dimension_id: dim, reason: 'No production service of our own' });
    expect(opened.status).toBe(201);
    const res = await request(as(LEAD_A)).patch(`/api/assessment/teams/TEAM-003/exceptions/${dim}`).send({ status: 'approved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/^You asked for this exception.*another lead/);
  });

  it('refuses a lead approving a request opened by a run they started', async () => {
    const dim = freeDimension('TEAM-004');
    const launched = await provider.launchRun('score-dimensions', {}, 'TEAM-004', LEAD_A.sub);
    expect(launched.ok).toBe(true);
    const runId = (launched as { run_id: string }).run_id;
    const done = await provider.completeRun(runId, {
      status: 'completed',
      scoring_log: [{
        dimension_id: dim, is_na: true, suggested_level: 1, confidence: 'low', rationale: 'claims N/A',
        evidence_excerpts: [], follow_up_questions: [], na_claimed: true, self_claimed_level: null,
        evidence_class: null, cap_applied: false,
      }],
    });
    expect(done.ok).toBe(true);
    const ex = M.findTeam('TEAM-004')!.exceptions.find((e) => e.dimension_id === dim && e.status === 'requested')!;
    expect(ex.requested_by).toBe(LEAD_A.sub);
    const res = await request(as(LEAD_A)).patch(`/api/assessment/teams/TEAM-004/exceptions/${dim}`).send({ status: 'approved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/another lead/);
  });

  it('records a note under the signed-in name, not the name in the body', async () => {
    const res = await request(as(ASSESSOR)).post('/api/assessment/teams/TEAM-003/intake/text')
      .send({ text: 'Weekly deploy cadence', source_type: 'touchpoint', captured_by: 'Asha Verma' });
    expect(res.status).toBe(201);
    expect(res.body.captured_by).toBe('Asha Nair');
    expect(res.body.captured_by_sub).toBe('u-asha');
  });

  it('refuses a withdrawal with no reason', async () => {
    const dim = freeDimension('TEAM-003');
    const note = await addNote(ASSESSOR, 'TEAM-003', dim, 'We deploy weekly');
    const res = await request(as(ASSESSOR)).post(`/api/assessment/teams/TEAM-003/evidence/${note.evidence_id}/withdraw`).send({ reason: '  ' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/reason/i);
  });

  it('refuses a correction by anyone but the author', async () => {
    const dim = freeDimension('TEAM-003');
    const note = await addNote(ASSESSOR, 'TEAM-003', dim, 'We deploy weekly');
    const res = await request(as(OTHER_ASSESSOR)).patch(`/api/assessment/teams/TEAM-003/evidence/${note.evidence_id}`)
      .send({ excerpt: 'We deploy daily' });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Only Asha Nair/);
  });

  it('refuses a withdrawal by an assessor who is neither the author nor a lead', async () => {
    const dim = freeDimension('TEAM-003');
    const note = await addNote(ASSESSOR, 'TEAM-003', dim, 'We deploy weekly');
    const res = await request(as(OTHER_ASSESSOR)).post(`/api/assessment/teams/TEAM-003/evidence/${note.evidence_id}/withdraw`)
      .send({ reason: 'Wrong team' });
    expect(res.status).toBe(403);
  });

  it('refuses a correction once the dimension is decided', async () => {
    const dims = M.scoresFor('TEAM-001')!;
    const decided = M.DIMENSION_IDS.find((d) => dims[d]?.current_level !== null && dims[d]?.current_level !== undefined)!;
    const note = await addNote(ASSESSOR, 'TEAM-001', decided, 'Pipeline runs on merge');
    const res = await request(as(ASSESSOR)).patch(`/api/assessment/teams/TEAM-001/evidence/${note.evidence_id}`)
      .send({ excerpt: 'Pipeline runs on every merge' });
    expect(res.status).toBe(409);
  });

  it('refuses changing a decision without a reason', async () => {
    const dim = freeDimension('TEAM-003');
    await request(as(ASSESSOR)).post('/api/assessment/teams/TEAM-003/exceptions').send({ dimension_id: dim, reason: 'No UI' });
    expect((await request(as(LEAD_B)).patch(`/api/assessment/teams/TEAM-003/exceptions/${dim}`).send({ status: 'approved' })).status).toBe(200);
    const res = await request(as(LEAD_B)).patch(`/api/assessment/teams/TEAM-003/exceptions/${dim}`).send({ status: 'denied' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/reason/i);
  });
});

describe('AT-4 evidence and exceptions, managed', () => {
  it('corrects, then withdraws, keeping the record and the history', async () => {
    const dim = freeDimension('TEAM-005');
    const note = await addNote(ASSESSOR, 'TEAM-005', dim, 'We deploy weekly');
    const fixed = await request(as(ASSESSOR)).patch(`/api/assessment/teams/TEAM-005/evidence/${note.evidence_id}`)
      .send({ excerpt: 'We deploy twice a week' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.excerpt).toBe('We deploy twice a week');
    expect(fixed.body.corrections).toEqual([expect.objectContaining({ previous_excerpt: 'We deploy weekly', corrected_by: 'Asha Nair' })]);

    const gone = await request(as(LEAD_B)).post(`/api/assessment/teams/TEAM-005/evidence/${note.evidence_id}/withdraw`)
      .send({ reason: 'Recorded against the wrong team' });
    expect(gone.status).toBe(200);
    expect(gone.body).toMatchObject({ withdrawn_by: 'Jonas Lindqvist', withdrawn_reason: 'Recorded against the wrong team' });

    const list = await request(as(ASSESSOR)).get('/api/assessment/teams/TEAM-005/evidence');
    expect(list.body.evidence.find((e: M.Evidence) => e.evidence_id === note.evidence_id)).toMatchObject({ withdrawn_reason: 'Recorded against the wrong team' });
    const h = await history('TEAM-005', dim);
    expect(h.map((e) => e.rationale)).toEqual(expect.arrayContaining([
      expect.stringMatching(/corrected.*We deploy weekly/i),
      expect.stringMatching(/withdrawn.*Recorded against the wrong team/i),
    ]));
    expect(h.at(-1)!.changed_by).toBe('Jonas Lindqvist');
  });

  it('withdrawn evidence stops counting toward the next scoring', async () => {
    const dim = freeDimension('TEAM-005');
    const note = await addNote(ASSESSOR, 'TEAM-005', dim, 'A unique sentence about canaries');
    await request(as(ASSESSOR)).post(`/api/assessment/teams/TEAM-005/evidence/${note.evidence_id}/withdraw`).send({ reason: 'Duplicate' });
    const log = provider.buildScoringLogForTeam(M.findTeam('TEAM-005')!, M.scoresFor('TEAM-005'), M.evidenceLogFor('TEAM-005'), [], 'run-x');
    expect(JSON.stringify(log)).not.toContain('A unique sentence about canaries');
  });

  it('requests N/A, a different lead approves, then changes it with a reason; both decisions stay in the history', async () => {
    const dim = freeDimension('TEAM-006');
    const asked = await request(as(ASSESSOR)).post('/api/assessment/teams/TEAM-006/exceptions')
      .send({ dimension_id: dim, reason: 'The team ships a library, not a service' });
    expect(asked.status).toBe(201);
    expect(asked.body).toMatchObject({ status: 'requested', requested_by: 'u-asha', requested_by_name: 'Asha Nair' });

    const again = await request(as(ASSESSOR)).post('/api/assessment/teams/TEAM-006/exceptions').send({ dimension_id: dim, reason: 'again' });
    expect(again.status).toBe(409);

    const ok = await request(as(LEAD_B)).patch(`/api/assessment/teams/TEAM-006/exceptions/${dim}`).send({ status: 'approved' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', approved_by_name: 'Jonas Lindqvist' });

    const changed = await request(as(LEAD_A)).patch(`/api/assessment/teams/TEAM-006/exceptions/${dim}`)
      .send({ status: 'denied', reason: 'They run a docs site in production' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ status: 'denied', decision_reason: 'They run a docs site in production' });
    expect(M.scoresFor('TEAM-006')![dim]!.is_na).toBe(false);

    const h = (await history('TEAM-006', dim)).map((e) => e.rationale);
    expect(h).toEqual(expect.arrayContaining([
      expect.stringMatching(/N\/A requested by Asha Nair.*library/),
      expect.stringMatching(/N\/A exception approved/),
      expect.stringMatching(/changed to denied.*docs site/i),
    ]));
  });
});

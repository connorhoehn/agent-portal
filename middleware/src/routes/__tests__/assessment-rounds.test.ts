// AT-2 (audit AS-2, AS-3): an assessment closes. Publishing stores the
// team's result with who and when, and is refused while the result is still
// moving; a lead's sign-off locks the round; the next round is a lead's
// explicit act with a reason, and the previous round stays readable.
//
// Same harness as assessment-team-lifecycle.test.ts.

jest.mock('../../config.js', () => ({ config: { mock: { aurora: true }, auth: {} } }));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
    ] },
    { id: 'lead-assessor', tenant: 'assessment', label: 'Lead Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
      'ApproveException', 'PublishReport', 'ManageTeamLifecycle', 'ManageKnowledge', 'ViewObservability',
    ] },
    { id: 'program-lead', tenant: 'assessment', label: 'Program Lead', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
      'ApproveException', 'PublishReport', 'ManageTeamLifecycle', 'ManageKnowledge', 'ViewObservability',
      'ManageAssessmentConfig', 'ManageUsers',
    ] },
  ],
}));

import express from 'express';
import request from '../../test-support/http.js';
import { assessmentRouter } from '../assessment.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Session } from '../../lib/session.js';
import * as M from '../../mock/assessment.js';
import { fixtureRegistry } from '../../mock/core/index.js';

const ASSESSOR: Partial<Session> = { role: 'assessor', sub: 'u-asha', name: 'Asha Nair' };
const LEAD: Partial<Session> = { role: 'lead-assessor', sub: 'u-jonas', name: 'Jonas Lindqvist' };
const PROGRAM_LEAD: Partial<Session> = { role: 'program-lead', sub: 'u-farah', name: 'Farah Osei' };

function buildApp(session: Partial<Session>) {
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

beforeEach(() => fixtureRegistry.resetAll());

const PUB = (team: string) => `/api/assessment/teams/${team}/publications`;

describe('publishing refuses a result that is still moving', () => {
  it('refuses while an N/A request is pending, naming it, and stores nothing', async () => {
    const res = await request(buildApp(LEAD)).post(PUB('TEAM-001')).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/N\/A request on dimension 7 .*waiting for a lead's decision/);
    expect(M.publications()).toHaveLength(0);
  });

  it('refuses while a run on the team is in flight, naming the command', async () => {
    const seed = M.runs()[0]!;
    M.runsFixture.rows().push({ ...seed, id: 'RUN-AT2', team_id: 'TEAM-002', status: 'running', command: 'score-dimensions' });
    const res = await request(buildApp(LEAD)).post(PUB('TEAM-002')).send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/run in flight \(score-dimensions\)/);
  });

  it('refuses an assessor (no PublishReport)', async () => {
    expect((await request(buildApp(ASSESSOR)).post(PUB('TEAM-002')).send({})).status).toBe(403);
  });
});

describe('a publication is stored with its snapshot and never changes', () => {
  it('stores who, when, the note and every dimension, lists it, and keeps it after scoring moves', async () => {
    const app = buildApp(LEAD);
    const res = await request(app).post(PUB('TEAM-002')).send({ note: 'Quarter close' });
    expect(res.status).toBe(201);
    const pub = res.body.publication;
    expect(pub).toMatchObject({ team_id: 'TEAM-002', round_number: 1, kind: 'report', published_by: 'u-jonas', published_by_name: 'Jonas Lindqvist', note: 'Quarter close' });
    expect(pub.dimensions).toHaveLength(M.DIMENSION_IDS.length);
    const before = pub.dimensions.find((d: { dimension_id: string }) => d.dimension_id === '1');

    const list = await request(app).get(PUB('TEAM-002'));
    expect(list.body.publications.map((p: { id: string }) => p.id)).toEqual([pub.id]);
    expect(list.body.round).toMatchObject({ number: 1, signed_off_at: null });

    // Scoring moves afterwards: the stored publication does not.
    M.scoresFor('TEAM-002')!['1']!.current_level = before.level === 4 ? 1 : 4;
    const again = await request(app).get(`${PUB('TEAM-002')}/${pub.id}`);
    expect(again.status).toBe(200);
    expect(again.body.dimensions.find((d: { dimension_id: string }) => d.dimension_id === '1')).toEqual(before);
  });

  it('lets an assessor read the history', async () => {
    await request(buildApp(LEAD)).post(PUB('TEAM-002')).send({});
    const res = await request(buildApp(ASSESSOR)).get(PUB('TEAM-002'));
    expect(res.status).toBe(200);
    expect(res.body.publications).toHaveLength(1);
  });
});

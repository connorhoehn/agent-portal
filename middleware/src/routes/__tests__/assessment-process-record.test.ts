// AT-6 (audit AS-7, AS-43): a submission is processed from its own page, and
// the run says what processing produced: levels set, claimed levels recorded,
// N/A requests opened. Same harness as assessment-stories.test.ts.

jest.mock('../../config.js', () => ({ config: { mock: { aurora: true }, auth: {} } }));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessment-reader', tenant: 'assessment', label: 'Reader', summary: '', capabilities: ['ViewAssessment'] },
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
import { getRun, processedSummary } from '../../providers/assessment.js';
import { fixtureRegistry } from '../../mock/core/index.js';

const ASSESSOR: Partial<Session> = { role: 'assessor', sub: 'u-asha', name: 'Asha Nair' };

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
const READER: Partial<Session> = { role: 'assessment-reader' as Session['role'], sub: 'u-rhea', name: 'Rhea Quinn' };

const TEAM = 'TEAM-005';
const envelope = () => M.submissionsFor(TEAM).find((e) => e.status === 'committed')!;
const process = (session: Partial<Session>) => request(buildApp(session)).post('/api/assessment/runs')
  .send({ command: 'process-self-assessment', team_id: TEAM, args: { submission: envelope().envelope_id } });

describe('AT-6 (AS-7): processing a submission from its page', () => {
  it('refuses a role that may not run the agent', async () => {
    expect((await process(READER)).status).toBe(403);
  });

  it('refuses processing on a signed-off round in the lock\'s sentence', async () => {
    const team = M.activeTeams().find((t) => t.id === TEAM)!;
    team.current_round = { number: 1, opened_at: team.created_at, opened_by: 'Farah Osei', reason: null, signed_off_at: '2026-12-01T10:00:00.000Z', signed_off_by: 'Jonas Lindqvist' };
    const res = await process(ASSESSOR);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/signed off by Jonas Lindqvist .* is locked/);
  });
});

describe('AT-6 (AS-43): the run says what processing produced', () => {
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }); });
  afterEach(() => { jest.useRealTimers(); });

  it('reports levels set, claimed levels recorded and N/A requests opened, not log entries', async () => {
    const res = await process(ASSESSOR);
    expect(res.status).toBe(202);
    await jest.advanceTimersByTimeAsync(9_000);
    const run = await getRun(res.body.run_id);
    expect(run?.status).toBe('completed');
    expect(run?.summary).toMatch(/^Notifications Service: read \d+ dimensions? from the submission; set (no levels|levels on \d+); recorded \d+ claimed levels?; opened \d+ N\/A requests? and \d+ follow-ups?\.$/);
    expect(run?.summary).not.toMatch(/^Scored/);
  });

  it('an N/A claim with no rating sets no level and says it opened a request', () => {
    const log = { envelope_id: 'sub-x', scores: [
      { dimension_id: '4', is_na: false, na_claimed: true, suggested_level: null, self_claimed_level: null, evidence_excerpts: ['We do not run a UI'], follow_up_questions: [] },
      { dimension_id: '5', is_na: false, na_claimed: false, suggested_level: null, self_claimed_level: null, evidence_excerpts: [], follow_up_questions: [] },
    ] } as unknown as Parameters<typeof processedSummary>[1];
    const applied = { applied: [
      { dimension_id: '4', current_level: null, cap_applied: false, na_claimed: true, na_requested: true },
      { dimension_id: '5', current_level: null, cap_applied: false },
    ], rejected: [] };
    expect(processedSummary('Checkout Experience', log, applied))
      .toBe('Checkout Experience: read 2 dimensions from the submission; set no levels; recorded 0 claimed levels; opened 1 N/A request and 0 follow-ups.');
  });
});

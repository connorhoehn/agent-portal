// AT-5 (audit AS-26, AS-36, AS-39): the bell carries assessment work; a stale
// scorecard save is refused by name; a target-level change asks first and is recorded.

jest.mock('../../config.js', () => ({ config: { mock: { aurora: true }, auth: {} } }));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
    ] },
    { id: 'program-lead', tenant: 'assessment', label: 'Program Lead', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'ApproveException', 'ManageAssessmentConfig', 'ManageTeamLifecycle',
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
import { setNotificationSink, type NotificationInputLike } from '../../lib/social-notify.js';

const ASHA = { role: 'assessor', sub: 'u-asha', name: 'Asha Nair' } as const;
const JONAS = { role: 'lead-assessor', sub: 'u-jonas', name: 'Jonas Lindqvist' } as const;
const FARAH = { role: 'program-lead', sub: 'u-farah', name: 'Farah Osei' } as const;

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


let bell: Array<{ userId: string; item: NotificationInputLike }> = [];
beforeEach(() => { bell = []; setNotificationSink({ notifyUser: async (userId, item) => { bell.push({ userId, item }); } }); });
afterEach(() => setNotificationSink(null));
const settle = () => new Promise((r) => setTimeout(r, 50));
const bellFor = (userId: string) => bell.filter((b) => b.userId === userId).map((b) => b.item.title);

function freeDimension(teamId: string): string {
  const team = M.findTeam(teamId)!;
  const used = new Set(team.exceptions.map((e) => e.dimension_id));
  const dims = M.scoresFor(teamId) ?? {};
  const dim = M.DIMENSION_IDS.find((d) => !used.has(d) && (dims[d]?.current_level ?? null) === null && !dims[d]?.is_na);
  if (!dim) throw new Error(`${teamId} has no undecided dimension without an exception`);
  return dim;
}

describe('AT-5 the bell', () => {
  it('an N/A request rings the leads who may decide it, not its requester; the decision rings the requester, not the decider', async () => {
    const dim = freeDimension('TEAM-003');
    const asked = await request(as(ASHA)).post('/api/assessment/teams/TEAM-003/exceptions').send({ dimension_id: dim, reason: 'No service of our own.' });
    expect(asked.status).toBe(201);
    await settle();
    expect(bellFor('u-jonas').some((t) => /^Asha Nair asked for N\/A on .* for /.test(t))).toBe(true);
    expect(bellFor('u-asha')).toEqual([]);
    bell = [];
    const decided = await request(as(JONAS)).patch(`/api/assessment/teams/TEAM-003/exceptions/${dim}`).send({ status: 'denied', reason: 'They run a service.' });
    expect(decided.status).toBe(200);
    await settle();
    expect(bellFor('u-asha').some((t) => /^Jonas Lindqvist denied N\/A on /.test(t))).toBe(true);
    expect(bellFor('u-jonas')).toEqual([]);
  });

  it('a finished run rings the person who launched it', async () => {
    const launched = await provider.launchRun('score-dimensions', {}, 'TEAM-005', ASHA.sub);
    const runId = (launched as { run_id: string }).run_id;
    await provider.completeRun(runId, { status: 'failed', error: 'agent reported failure' });
    await settle();
    expect(bellFor('u-asha').some((t) => /^Your score-dimensions run failed on /.test(t))).toBe(true);
  });
});

describe('AT-5 two people on one scorecard', () => {
  it('a save against a stale version is refused with the other person\'s name', async () => {
    const read = await request(as(ASHA)).get('/api/assessment/teams/TEAM-002');
    const version = read.body.team.updated_at as string;
    await new Promise((r) => setTimeout(r, 5));
    const first = await request(as(JONAS)).patch('/api/assessment/teams/TEAM-002').send({ assessment_lead: 'Deepa Natarajan', expected_updated_at: version });
    expect(first.status).toBe(200);
    const stale = await request(as(ASHA)).patch('/api/assessment/teams/TEAM-002').send({ assessment_lead: 'Asha Nair', expected_updated_at: version });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatch(/^Jonas Lindqvist changed this team after you opened it/);
    expect(stale.body.changed_by).toBe('Jonas Lindqvist');
    expect(M.findTeam('TEAM-002')!.assessment_lead).toBe('Deepa Natarajan');
  });
});

describe('AT-5 target level', () => {
  it('a change answers with the count of teams that re-grade, and once confirmed is in each such team\'s history', async () => {
    const from = M.configuration().target_level;
    const to = from === 4 ? 3 : 4;
    const ask = await request(as(FARAH)).put('/api/assessment/configuration').send({ target_level: to });
    expect(ask.status).toBe(409);
    expect(ask.body.teams_changing).toBeGreaterThan(0);
    expect(ask.body.error).toMatch(new RegExp(`from Level ${from} to Level ${to} changes the headline of ${ask.body.teams_changing} team`));
    expect(M.configuration().target_level).toBe(from);
    const ok = await request(as(FARAH)).put('/api/assessment/configuration').send({ target_level: to, confirm_target_change: true });
    expect(ok.status).toBe(200);
    expect(ok.body.updated_by_name).toBe('Farah Osei');
    const teamId = ask.body.teams[0].team_id as string;
    const detail = await request(as(ASHA)).get(`/api/assessment/teams/${teamId}`);
    const hist = (detail.body.dimensions as Array<{ id: string; history: M.DimensionHistoryEntry[] }>)[0]!.history;
    expect(hist.at(-1)!.rationale).toMatch(new RegExp(`^Target level changed from Level ${from} to Level ${to} by Farah Osei`));
  });
});

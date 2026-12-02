// AT-3 (audit AS-4, AS-27): archiving a team and resetting its assessment are
// lifecycle acts for the lead assessor and the program lead, not the assessor.
// Archive replaces the hard delete and is restorable; a reset keeps the change
// history and the evidence, writes "Reset by <who>, <when>", closes open
// questions with that reason, clears exceptions (saying how many) and keeps
// the previous result on the team.
//
// Same harness as assessment-exceptions.test.ts: the real router, provider and
// mock fixture; role-registry mocked to the assessment .cedar capability lists.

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
import { setNotificationSink } from '../../lib/social-notify.js';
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

describe('authority: archive and reset are for leads', () => {
  it('refuses an assessor both, and leaves the team untouched', async () => {
    const app = buildApp(ASSESSOR);
    expect((await request(app).delete('/api/assessment/teams/TEAM-006')).status).toBe(403);
    expect((await request(app).post('/api/assessment/teams/TEAM-001/reset-assessment')).status).toBe(403);
    expect((await request(app).get('/api/assessment/teams/archived')).status).toBe(403);
    expect(M.findTeam('TEAM-006')!.archived_at ?? null).toBeNull();
    expect(M.findTeam('TEAM-001')!.previous_result ?? null).toBeNull();
  });

  it('refuses an assessor a submissions clear that resets, but not a plain clear', async () => {
    const app = buildApp(ASSESSOR);
    const reset = await request(app).post('/api/assessment/submissions/clear').send({ targets: [], reset: true });
    expect(reset.status).toBe(403);
    const plain = await request(app).post('/api/assessment/submissions/clear').send({ targets: [] });
    expect(plain.status).toBe(200);
  });

  it('allows the lead assessor and the program lead', async () => {
    expect((await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/reset-assessment')).status).toBe(200);
    expect((await request(buildApp(PROGRAM_LEAD)).delete('/api/assessment/teams/TEAM-006')).status).toBe(200);
  });
});

describe('archive', () => {
  it('takes the team off the desk and the reads, keeps its data, and restores it whole', async () => {
    const app = buildApp(LEAD);
    const scoresBefore = JSON.stringify(M.scoresFor('TEAM-006'));

    expect((await request(app).delete('/api/assessment/teams/TEAM-006')).body).toEqual({ ok: true, archived: true });
    const desk = (await request(app).get('/api/assessment/teams')).body as Array<{ id: string }>;
    expect(desk.map((t) => t.id)).not.toContain('TEAM-006');
    expect((await request(app).get('/api/assessment/teams/TEAM-006')).status).toBe(404);

    const archived = (await request(app).get('/api/assessment/teams/archived')).body as Array<{ id: string; archived_by: string }>;
    expect(archived).toEqual([expect.objectContaining({ id: 'TEAM-006', archived_by: 'Jonas Lindqvist' })]);
    expect(JSON.stringify(M.scoresFor('TEAM-006'))).toBe(scoresBefore);

    expect((await request(app).post('/api/assessment/teams/TEAM-006/restore')).status).toBe(200);
    expect(((await request(app).get('/api/assessment/teams')).body as Array<{ id: string }>).map((t) => t.id)).toContain('TEAM-006');
    expect((await request(app).get('/api/assessment/teams/TEAM-006')).status).toBe(200);
    expect((await request(app).get('/api/assessment/teams/archived')).body).toEqual([]);
  });

  it('restore answers 404 for a team that is not archived', async () => {
    expect((await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-006/restore')).status).toBe(404);
  });
});

describe('reset', () => {
  it('keeps history and evidence, records who and when, closes questions with the reason, clears exceptions, keeps the previous result', async () => {
    const team = M.findTeam('TEAM-001')!;
    const dimsBefore = M.scoresFor('TEAM-001')!;
    const historyBefore = Object.values(dimsBefore).reduce((n, d) => n + d.history.length, 0);
    const evidenceBefore = Object.values(dimsBefore).reduce((n, d) => n + d.evidence.length, 0);
    const levelsBefore = Object.fromEntries(Object.values(dimsBefore).map((d) => [d.dimension_id, d.current_level]));
    const approvedBefore = team.exceptions.filter((e) => e.status === 'approved').length;
    const openQuestionsBefore = Object.values(dimsBefore)
      .reduce((n, d) => n + d.follow_up_questions.filter((q) => q.status === 'OPEN').length, 0);
    expect(historyBefore).toBeGreaterThan(0);
    expect(approvedBefore).toBeGreaterThan(0);

    const res = await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/reset-assessment').send({ reason: 'Re-assess after the re-org' });
    expect(res.status).toBe(200);
    // AT-2: a reset starts the next round; the history says so, with the reason.
    expect(res.body.note).toMatch(/^Round 2 started by Jonas Lindqvist, \d{1,2} \w{3} \d{4}: Re-assess after the re-org\./);
    expect(res.body.round).toMatchObject({ number: 2, reason: 'Re-assess after the re-org' });
    // The unsigned round 1 is kept as a publication, so re-assessing never loses it.
    expect(M.publications().filter((p) => p.team_id === 'TEAM-001').map((p) => [p.kind, p.round_number])).toEqual([['round_closed', 1]]);
    expect(res.body.note).toContain(`${approvedBefore} approved exception`);
    expect(res.body.approved_exceptions_cleared).toBe(approvedBefore);

    const dims = M.scoresFor('TEAM-001')!;
    const all = Object.values(dims);
    expect(all.every((d) => d.current_level === null && !d.is_na)).toBe(true);
    const history = all.flatMap((d) => d.history);
    expect(history.length).toBeGreaterThan(historyBefore);
    expect(history.filter((h) => h.rationale.startsWith('Round 2 started by Jonas Lindqvist'))).not.toHaveLength(0);
    expect(all.reduce((n, d) => n + d.evidence.length, 0)).toBe(evidenceBefore);
    expect(all.flatMap((d) => d.follow_up_questions).filter((q) => q.status === 'OPEN')).toHaveLength(0);
    if (openQuestionsBefore) expect(res.body.questions_closed).toBe(openQuestionsBefore);

    expect(M.feedback().filter((t) => t.team_id === 'TEAM-001' && t.status === 'OPEN')).toHaveLength(0);
    const closed = M.feedback().filter((t) => t.team_id === 'TEAM-001' && t.status === 'DISMISSED' && t.response?.startsWith('Closed by the reset'));
    expect(closed.length).toBeGreaterThan(0);

    expect(M.findTeam('TEAM-001')!.exceptions).toEqual([]);

    const detail = (await request(buildApp(ASSESSOR)).get('/api/assessment/teams/TEAM-001')).body;
    expect(detail.team.previous_result).toMatchObject({ reset_by: 'Jonas Lindqvist' });
    const prevLevels = Object.fromEntries(
      (detail.team.previous_result.dimensions as Array<{ dimension_id: string; level: number | null }>).map((d) => [d.dimension_id, d.level]));
    expect(prevLevels).toEqual(levelsBefore);
  });
});

describe('the lead is told', () => {
  afterEach(() => setNotificationSink(null));

  it('a bell item to the team lead when someone else resets or archives the team, none for their own act', async () => {
    const sent: Array<{ userId: string; title: string }> = [];
    setNotificationSink({ notifyUser: async (userId, input) => { sent.push({ userId, title: input.title }); } });
    // TEAM-001's roster: Jonas Lindqvist leads, Asha Nair contributes (AT-5: the team's assessors are told).
    await request(buildApp(PROGRAM_LEAD)).post('/api/assessment/teams/TEAM-001/reset-assessment');
    await new Promise((r) => setTimeout(r, 20));
    await request(buildApp(PROGRAM_LEAD)).delete('/api/assessment/teams/TEAM-001');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([
      { userId: 'u-jonas', title: 'Farah Osei reset the assessment of Northstar Payments' },
      { userId: 'u-asha', title: 'Farah Osei reset the assessment of Northstar Payments' },
      { userId: 'u-jonas', title: 'Farah Osei archived Northstar Payments' },
      { userId: 'u-asha', title: 'Farah Osei archived Northstar Payments' },
    ]);
    sent.length = 0;
    fixtureRegistry.resetAll();
    await request(buildApp(LEAD)).post('/api/assessment/teams/TEAM-001/reset-assessment');
    await new Promise((r) => setTimeout(r, 20));
    // Never the person who did it.
    expect(sent.map((x) => x.userId)).toEqual(['u-asha']);
  });
});

// AT-6 (audit AS-28, AS-29): a drafted story is usable in the page.
// Same harness as assessment-rounds.test.ts.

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
import { draftOfflineStory, reviseOffline } from '../../providers/assessment-stories.js';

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

const STORIES = (team: string) => `/api/assessment/teams/${team}/stories`;
const SEEDED = 'story-dim1-ci-evidence.md';
const signOff = async (team: string) =>
  request(buildApp(LEAD)).post(`/api/assessment/teams/${team}/publications`).send({ sign_off: true, note: 'Round closed' });

describe('AT-6: a story act is refused where it may not happen', () => {
  it('refuses accepting, revising and discarding a story on a signed-off round, in the lock\'s sentence', async () => {
    const story = await draftOfflineStory('TEAM-002', null);
    expect(story).not.toBeNull();
    expect((await signOff('TEAM-002')).status).toBe(201);
    const app = buildApp(LEAD);
    for (const [act, body] of [['accept', {}], ['discard', { reason: 'Not now' }], ['revise', { markdown: 'New text' }]] as const) {
      const res = await request(app).post(`${STORIES('TEAM-002')}/${story!.filename}/${act}`).send(body);
      expect([act, res.status]).toEqual([act, 409]);
      expect(res.body.error).toMatch(/is locked, so its scores, evidence and exceptions cannot change/);
    }
    expect(M.storiesFor('TEAM-002')[0]!.review_state).toBe('draft');
  });

  it('refuses an assessor accepting or discarding (no PublishReport)', async () => {
    const app = buildApp(ASSESSOR);
    expect((await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/accept`).send({})).status).toBe(403);
    expect((await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/discard`).send({ reason: 'x' })).status).toBe(403);
  });

  it('refuses launching a story draft on a signed-off round', async () => {
    await signOff('TEAM-002');
    const res = await request(buildApp(LEAD)).post('/api/assessment/runs')
      .send({ command: 'develop-jira-story', team_id: 'TEAM-002', args: { team: 'TEAM-002', dimension: '1' } });
    expect(res.status).toBe(409);
  });
});

describe('AT-6: the offline drafter writes a story from the team\'s own record', () => {
  it('drafts for the plan entry asked for, naming the team, its levels and its repositories', async () => {
    const plan = M.storiesFor('TEAM-001').length;
    const story = await draftOfflineStory('TEAM-001', '1');
    expect(story!.dimension_id).toBe('1');
    expect(story!.title).toMatch(/Northstar Payments/);
    expect(story!.markdown).toMatch(/## Acceptance criteria/);
    expect(story!.markdown).toMatch(/northstar-payments-api/);
    expect(story!.review_state).toBe('draft');
    expect(M.storiesFor('TEAM-001')).toHaveLength(plan + 1);
  });
});

describe('AT-6: accept, revise and discard', () => {
  it('a lead revises in place, then by instruction, and every earlier version is kept', async () => {
    const app = buildApp(LEAD);
    const edit = await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/revise`).send({ markdown: '## Close the claim\n\nAttach both pipelines.' });
    expect(edit.status).toBe(200);
    expect(edit.body.markdown).toMatch(/Attach both pipelines/);
    expect(edit.body.revisions).toHaveLength(1);
    expect(edit.body.revisions[0]).toMatchObject({ revised_by_name: 'Jonas Lindqvist', instruction: null });
    const asked = await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/revise`).send({ instruction: 'Add a rollout date' });
    expect(asked.status).toBe(200);
    expect(asked.body.revisions).toHaveLength(2);
    expect(asked.body.revisions[1].instruction).toBe('Add a rollout date');
  });

  it('accept records who and when, and a decided story can no longer be revised or discarded', async () => {
    const app = buildApp(LEAD);
    const res = await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/accept`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ review_state: 'accepted', decided_by: 'u-jonas', decided_by_name: 'Jonas Lindqvist' });
    expect(res.body.decided_at).toBeTruthy();
    expect((await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/revise`).send({ markdown: 'x' })).status).toBe(409);
    expect((await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/discard`).send({ reason: 'x' })).status).toBe(409);
  });

  it('discard needs a reason and keeps it', async () => {
    const app = buildApp(PROGRAM_LEAD);
    expect((await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/discard`).send({})).status).toBe(400);
    const res = await request(app).post(`${STORIES('TEAM-001')}/${SEEDED}/discard`).send({ reason: 'The team already attached the pipeline history.' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ review_state: 'discarded', discard_reason: 'The team already attached the pipeline history.' });
  });

  it('an assessor may revise', async () => {
    const res = await request(buildApp(ASSESSOR)).post(`${STORIES('TEAM-001')}/${SEEDED}/revise`).send({ markdown: 'Shorter.' });
    expect(res.status).toBe(200);
  });
});

describe('AT-6: the offline reviser', () => {
  it('shortens and names the repository when asked', () => {
    const md = ['## Summary', '', 'S.', '', '## What we have so far', '', '- a', '', '## Acceptance criteria', '', '- one.', '- two.', '- three.', '- four.', '', '## Definition of done', ''].join('\n');
    const out = reviseOffline({ title: 't', markdown: md }, 'Shorter, and name the repository', ['repo-a']);
    expect(out.markdown).not.toMatch(/What we have so far/);
    expect(out.markdown).not.toMatch(/four/);
    expect(out.markdown).toMatch(/- one \(in `repo-a`\)\./);
  });
});

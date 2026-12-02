// AT-5 (audit AS-38): every feedback task has an owner, a pending N/A request
// is a review task for the leads who may decide it, and "Waiting on you" is per person.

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
    // AT-10: the platform operator's role holds every permission in every tenant.
    { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] },
  ],
}));

import express from 'express';
import request from '../../test-support/http.js';
import { assessmentRouter } from '../assessment.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Session } from '../../lib/session.js';
import * as M from '../../mock/assessment.js';
import * as provider from '../../providers/assessment.js';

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


type Task = { task_id: string; kind: string; status: string; team_id: string | null; dimension_id: string | null; owner: string | null; owner_name: string | null; mine: boolean; virtual: boolean };
const tasksFor = async (who: Partial<Session>): Promise<Task[]> => (await request(as(who)).get('/api/assessment/feedback')).body.tasks as Task[];

describe('AT-5 task owners', () => {
  it('a stored task names its owner, and is the owner\'s own', async () => {
    const farah = await tasksFor(FARAH);
    const link = farah.find((t) => t.task_id === 'fb-link-eng-data')!;
    expect(link.owner).toBe('u-farah');
    expect(link.owner_name).toBe('Farah Osei');
    expect(link.mine).toBe(true);
    expect((await tasksFor(JONAS)).find((t) => t.task_id === 'fb-link-eng-data')!.mine).toBe(false);
  });

  it('a pending N/A request is a review task for the leads who may decide it, never its requester', async () => {
    const team = M.findTeam('TEAM-003')!;
    const used = new Set(team.exceptions.map((e) => e.dimension_id));
    const dims = M.scoresFor('TEAM-003') ?? {};
    const dim = M.DIMENSION_IDS.find((d) => !used.has(d) && (dims[d]?.current_level ?? null) === null && !dims[d]?.is_na)!;
    const asked = await request(as(ASHA)).post('/api/assessment/teams/TEAM-003/exceptions').send({ dimension_id: dim, reason: 'No service of our own.' });
    expect(asked.status).toBeLessThan(300);

    const id = `review-na-TEAM-003-${dim}`;
    const jonas = (await tasksFor(JONAS)).find((t) => t.task_id === id)!;
    expect(jonas).toMatchObject({ kind: 'exception_review', status: 'OPEN', team_id: 'TEAM-003', dimension_id: dim, virtual: true, mine: true });
    expect(jonas.owner_name).toContain('Jonas Lindqvist');
    expect(jonas.owner_name).not.toContain('Asha Nair');
    // AT-10: the owners are the tenant's leads, not the platform operator whose role holds every permission.
    expect(jonas.owner_name).not.toContain('Platform Operator');
    expect(jonas.owner_name?.startsWith('Platform')).toBe(false);
    expect((await tasksFor(FARAH)).find((t) => t.task_id === id)!.mine).toBe(true);
    expect((await tasksFor(ASHA)).find((t) => t.task_id === id)!.mine).toBe(false);

    await request(as(JONAS)).patch(`/api/assessment/teams/TEAM-003/exceptions/${dim}`).send({ status: 'approved', reason: 'Fine.' });
    expect((await tasksFor(JONAS)).some((t) => t.task_id === id)).toBe(false);
  });

  it('"Waiting on you" is not the same number for two people', async () => {
    const open = (ts: Task[]) => ts.filter((t) => t.status === 'OPEN' && t.mine).length;
    expect(open(await tasksFor(JONAS))).not.toBe(open(await tasksFor(FARAH)));
  });
});

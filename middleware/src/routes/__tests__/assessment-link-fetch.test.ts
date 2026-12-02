// AT-6 (audit AS-31): "Fetch links" collects something. The server fetches a
// linked page through the public-web guard and keeps a title, a short extract
// and the time; the mock serves canned pages for the seeded links.
// Same harness as assessment-rounds.test.ts.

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
const FETCH = () => `/api/assessment/submissions/${TEAM}/${envelope().envelope_id}/links/fetch`;

describe('AT-6 (AS-31): fetching a linked page', () => {
  it('collects a title, a short extract and the time for a seeded link, and marks it fetched', async () => {
    const link = envelope().links![0]!;
    const res = await request(buildApp(ASSESSOR)).post(FETCH()).send({ url: link.url });
    expect(res.status).toBe(200);
    expect(res.body.link).toMatchObject({ url: link.url, status: 'fetched', fetch_error: null });
    expect(res.body.link.fetched.title.length).toBeGreaterThan(5);
    expect(res.body.link.fetched.extract.length).toBeGreaterThan(80);
    expect(res.body.link.fetched.extract.length).toBeLessThanOrEqual(600);
    expect(res.body.link.fetched.extract).not.toMatch(/<[a-z]/i);
    expect(typeof res.body.link.fetched.fetched_at).toBe('string');
    expect(envelope().links![0]!.fetched?.title).toBe(res.body.link.fetched.title);
  });

  it.each([
    ['ftp://files.example.com/runbook.pdf'],
    ['http://127.0.0.1/admin'],
    ['http://169.254.169.254/latest/meta-data/'],
    ['http://localhost:8080/'],
    ['https://user:secret@wiki.example.com/'],
  ])('refuses %s with 400 and the reason, never 500, and keeps the failure on the link', async (url) => {
    envelope().links!.push({ url, label: 'Evidence', dimension_id: '1', status: 'pending' });
    const res = await request(buildApp(ASSESSOR)).post(FETCH()).send({ url });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/public|http|address/i);
    const kept = envelope().links!.find((l) => l.url === url)!;
    expect(kept.status).toBe('pending');
    expect(kept.fetch_error).toBe(res.body.error);
  });

  it('a reader may not fetch; an unknown link is 404', async () => {
    const link = envelope().links![0]!;
    expect((await request(buildApp(READER)).post(FETCH()).send({ url: link.url })).status).toBe(403);
    expect((await request(buildApp(ASSESSOR)).post(FETCH()).send({ url: 'https://nowhere.example.com/x' })).status).toBe(404);
  });

  it('refuses a fetch on a signed-off round in the lock\'s sentence', async () => {
    const team = M.activeTeams().find((t) => t.id === TEAM)!;
    team.current_round = { number: 1, opened_at: team.created_at, opened_by: 'Farah Osei', reason: null, signed_off_at: '2026-12-01T10:00:00.000Z', signed_off_by: 'Jonas Lindqvist' };
    const link = envelope().links![0]!;
    const res = await request(buildApp(ASSESSOR)).post(FETCH()).send({ url: link.url });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/signed off by Jonas Lindqvist .* is locked/);
    expect(envelope().links![0]!.status).toBe('pending');
  });
});

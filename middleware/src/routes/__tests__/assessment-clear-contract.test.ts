// AT-1 / AS-1: "Clear selected" on Submissions, the page's request and the
// route together. The page builds its body with clearSubmissionsBody
// (portal/src/pages/assessment/submissions/clearRequest.ts); this test loads
// that exact function and sends what it returns to the real route. The page
// once sent `{ items, reset_assessments }` while the route read `targets` and
// `reset`, so every Clear answered 400 "targets must be an array".

jest.mock('../../config.js', () => ({ config: { mock: { aurora: true }, auth: {} } }));

jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: [
      'ViewAssessment', 'ScoreAssessment', 'ManageSubmissions', 'RunAssessmentAgent', 'Search', 'LabelFeedback',
    ] },
  ],
}));

import { resolve } from 'node:path';
import express from 'express';
import request from '../../test-support/http.js';
import { assessmentRouter } from '../assessment.js';
import { errorHandler } from '../../lib/async-handler.js';
import { type Session } from '../../lib/session.js';
import { submissions, submissionsFixture } from '../../mock/assessment.js';

interface ClearRequestModule {
  CLEAR_SUBMISSIONS_PATH: string;
  clearSubmissionsBody: (targets: Array<{ team_id: string; envelope_id: string }>, reset?: boolean) => unknown;
}

// Loaded by a computed path so the middleware's own tsc program (rootDir src)
// does not pull a portal file in; ts-jest compiles it like any other source.
const PORTAL_MODULE = resolve(__dirname, '../../../../portal/src/pages/assessment/submissions/clearRequest.ts');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const portal = require(PORTAL_MODULE) as ClearRequestModule;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { sub: 'u-test', role: 'assessor', tenant: 'assessment', grants: {}, iat: 0 } as Session;
    next();
  });
  app.use('/api/assessment', assessmentRouter);
  app.use(errorHandler);
  return app;
}

afterEach(() => submissionsFixture.reset());

describe('Clear selected: the page request against the route', () => {
  it('the body the page sends clears the chosen submission', async () => {
    const env = submissions().find((e) => e.team_id === 'TEAM-002')!;
    const before = submissions().length;
    const res = await request(buildApp())
      .post(portal.CLEAR_SUBMISSIONS_PATH)
      .send(portal.clearSubmissionsBody([{ team_id: env.team_id, envelope_id: env.envelope_id }], false) as object);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ cleared: 1 });
    expect(submissions().length).toBe(before - 1);
    expect(submissions().some((e) => e.envelope_id === env.envelope_id)).toBe(false);
  });
});

// AT-9 (audit AS-33, AS-35, AS-40, the parts AT-4 left): a stopped run names
// who stopped it; a claim a lead denied is not asked again from the same
// submission (a new submission may ask); a note takes an attendees list.
//
// Same harness as assessment-evidence-stewardship.test.ts.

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

function freeDimension(teamId: string): string {
  const team = M.findTeam(teamId)!;
  const used = new Set(team.exceptions.map((e) => e.dimension_id));
  const dims = M.scoresFor(teamId) ?? {};
  const dim = M.DIMENSION_IDS.find((d) => !used.has(d) && (dims[d]?.current_level ?? null) === null && !dims[d]?.is_na);
  if (!dim) throw new Error(`${teamId} has no undecided dimension without an exception`);
  return dim;
}

/** A scoring run that claims N/A on `dim`, from `submission`. */
async function claimNa(teamId: string, dim: string, submission: string) {
  const launched = await provider.launchRun('score-dimensions', {}, teamId, ASSESSOR.sub);
  expect(launched.ok).toBe(true);
  const done = await provider.completeRun((launched as { run_id: string }).run_id, {
    status: 'completed',
    scoring_log: [{
      dimension_id: dim, is_na: true, suggested_level: null, confidence: 'low', rationale: 'Claims N/A.',
      evidence_excerpts: [], follow_up_questions: [], na_claimed: true, self_claimed_level: null,
      evidence_class: null, cap_applied: false, submission_id: submission,
    }],
  });
  expect(done.ok).toBe(true);
}

describe('AT-9', () => {
  it('a stopped run records who stopped it', async () => {
    const launched = await provider.launchRun('score-dimensions', {}, 'TEAM-005', LEAD_B.sub);
    expect(launched.ok).toBe(true);
    const runId = (launched as { run_id: string }).run_id;
    const res = await request(as(ASSESSOR)).post(`/api/assessment/runs/${runId}/stop`).send({});
    expect(res.status).toBe(200);
    expect(res.body.stopped_by).toBe(ASSESSOR.sub);
    expect(res.body.stopped_by_name).toBe('Asha Nair');
    expect(res.body.summary).toMatch(/^Stopped by Asha Nair before score-dimensions finished\.$/);
  });

  it('a claim denied once is not asked again from the same submission; a new submission may ask', async () => {
    const team = 'TEAM-003';
    const dim = freeDimension(team);
    await claimNa(team, dim, 'ENV-AT9-1');
    const denied = await request(as(LEAD_B)).patch(`/api/assessment/teams/${team}/exceptions/${dim}`).send({ status: 'denied', reason: 'They run a service.' });
    expect(denied.status).toBe(200);

    await claimNa(team, dim, 'ENV-AT9-1');
    const forDim = () => M.findTeam(team)!.exceptions.filter((e) => e.dimension_id === dim);
    expect(forDim().map((e) => e.status)).toEqual(['denied']);
    const res = await request(as(ASSESSOR)).get(`/api/assessment/teams/${team}`);
    const hist = (res.body.dimensions as Array<{ id: string; history: M.DimensionHistoryEntry[] }>).find((d) => d.id === dim)!.history;
    expect(hist.at(-1)!.rationale).toMatch(/A lead already denied N\/A for this dimension from this submission/);

    await claimNa(team, dim, 'ENV-AT9-1-r2');
    expect(forDim().map((e) => e.status)).toEqual(['requested']);
    expect(forDim()[0]!.submission_id).toBe('ENV-AT9-1-r2');
  });

  it('a note takes an attendees list and the ledger shows it', async () => {
    const dim = '1';
    const res = await request(as(ASSESSOR)).post('/api/assessment/teams/TEAM-002/intake/text')
      .send({ dimension_id: dim, text: 'Talked through the release train.', source_type: 'touchpoint', title: '1:1 note',
        attendees: 'Martina Kovacs, Deepa Natarajan, ' });
    expect(res.status).toBe(201);
    expect(res.body.attendees).toEqual(['Martina Kovacs', 'Deepa Natarajan']);
    expect(res.body.captured_by).toBe('Asha Nair');
    const ledger = await request(as(ASSESSOR)).get('/api/assessment/teams/TEAM-002/provenance');
    const row = (ledger.body.items as Array<{ name: string; attendees?: string[] }>).find((i) => i.name === '1:1 note');
    expect(row?.attendees).toEqual(['Martina Kovacs', 'Deepa Natarajan']);
  });
});

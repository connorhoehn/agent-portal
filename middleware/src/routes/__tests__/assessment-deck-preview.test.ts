// Assessment's team-page `/deck` previews first (ledger K-1, as CO-6 for the
// other tenants): a synchronous dry run draws the review deck and stores
// nothing, held for its requester; Save deck stores what was seen, once. And a
// review deck's author deletes it, with its revisions and pictures.

jest.mock('../../lib/live-principal.js', () => ({
  ...jest.requireActual('../../lib/live-principal.js'),
  currentLiveSession: async (session: unknown) => session,
}));
jest.mock('../../config.js', () => ({
  config: { auth: { policyStoreId: undefined, cognito: null }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '', capabilities: ['ViewAssessment', 'ScoreAssessment', 'RunAssessmentAgent'] },
    { id: 'lead-assessor', tenant: 'assessment', label: 'Lead', summary: '', capabilities: ['ViewAssessment', 'ScoreAssessment', 'RunAssessmentAgent'] },
    { id: 'assessment-reader', tenant: 'assessment', label: 'Reader', summary: '', capabilities: ['ViewAssessment'] },
  ],
}));
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));

import express from 'express';
import request from '../../test-support/http.js';
import { assessmentRouter } from '../assessment.js';
import { errorHandler } from '../../lib/async-handler.js';
import type { Session } from '../../lib/session.js';
import { assessmentDecksFixture, assessmentDeckRevisionsFixture } from '../../mock/assessment-decks.js';
import { flowRunsFixture } from '../../mock/flow-runs.js';
import { recentRuns } from '../agent-loop.js';
import { memoryDeckAssetStore, setDeckAssetStoreForTests } from '../../lib/deck-shared/assets.js';

beforeEach(() => {
  assessmentDecksFixture.reset(); assessmentDeckRevisionsFixture.reset(); flowRunsFixture.reset();
  assessmentDecksFixture.rows().splice(0); assessmentDeckRevisionsFixture.rows().splice(0);
});

function appAs(session: Partial<Session>) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use((req, _res, next) => { req.session = { sub: 'u-test', iat: 0, grants: {}, ...session } as Session; next(); });
  app.use('/api/assessment', assessmentRouter);
  app.use(errorHandler);
  return app;
}
const as = (role: string) => appAs({ role: role as Session['role'], tenant: 'assessment', sub: `u-${role}` });
const URL = '/api/assessment/teams/TEAM-002/decks';

describe('assessment review deck — a dry run before Save deck', () => {
  it('a dry run stores nothing; Save deck stores it once, for its requester only; a reader can do neither', async () => {
    const assessor = as('assessor');
    const dry = await request(assessor).post(URL).send({ dryRun: true, title: 'Quarter review' });
    expect(dry.status).toBe(200);
    expect(dry.body.previewId).toMatch(/^dpv-/);
    expect(dry.body.title).toBe('Quarter review');
    expect(dry.body.slides.length).toBeGreaterThan(0);
    expect(typeof dry.body.slides[0].svg).toBe('string');
    expect(assessmentDecksFixture.rows()).toEqual([]);
    expect(flowRunsFixture.rows().filter((r) => r.kind === 'draft-review-deck')).toEqual([]);
    const held = flowRunsFixture.rows().find((r) => r.id === dry.body.previewId)!;
    expect(held).toMatchObject({ kind: 'assessment.deck-preview', status: 'completed', scope: 'assessment:team:TEAM-002', requestedBy: 'u-assessor' });
    expect(recentRuns(flowRunsFixture.rows(), Date.parse(held.createdAt) + 1000)).toEqual([expect.objectContaining({ runId: dry.body.previewId, command: 'deck-preview' })]);

    const reread = await request(assessor).get(`${URL}/previews/${dry.body.previewId}`);
    expect(reread.status).toBe(200);
    expect(reread.body.slides.map((x: { id: string }) => x.id)).toEqual(dry.body.slides.map((x: { id: string }) => x.id));
    expect((await request(as('lead-assessor')).get(`${URL}/previews/${dry.body.previewId}`)).status).toBe(404);
    expect((await request(as('assessment-reader')).get(`${URL}/previews/${dry.body.previewId}`)).status).toBe(403);
    expect((await request(as('lead-assessor')).post(URL).send({ previewId: dry.body.previewId })).status).toBe(404);
    expect((await request(as('assessment-reader')).post(URL).send({ dryRun: true })).status).toBe(403);
    expect((await request(assessor).post(URL).send({ previewId: 'nope' })).status).toBe(400);
    expect((await request(assessor).post('/api/assessment/teams/TEAM-NOPE/decks').send({ dryRun: true })).status).toBe(404);

    const saved = await request(assessor).post(URL).send({ previewId: dry.body.previewId });
    expect(saved.status).toBe(201);
    const again = await request(assessor).post(URL).send({ previewId: dry.body.previewId });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ deckId: saved.body.deckId, created: false });
    expect(assessmentDecksFixture.rows()).toHaveLength(1);
    expect((await request(assessor).get(`${URL}/previews/${dry.body.previewId}`)).status).toBe(404);
    const detail = (await request(assessor).get(`/api/assessment/decks/${saved.body.deckId}`)).body;
    expect(detail).toMatchObject({ title: 'Quarter review', teamId: 'TEAM-002', activeRevisionId: saved.body.revisionId });
    const spec = (await request(assessor).get(`/api/assessment/decks/${saved.body.deckId}/revisions/${saved.body.revisionId}/spec`)).body;
    // The preview also draws the sources pages the renderer appends; the stored slides are the ones seen before them.
    expect(spec.slides.map((s: { id: string }) => s.id)).toEqual(dry.body.slides.map((x: { id: string }) => x.id).filter((id: string) => !/^sources(-\d+)?$/.test(id)));
  });
});

describe('assessment review deck — delete', () => {
  it('only the author deletes; the deck, its revisions and its pictures are gone after', async () => {
    const assessor = as('assessor');
    const dry = await request(assessor).post(URL).send({ dryRun: true });
    const deckId = (await request(assessor).post(URL).send({ previewId: dry.body.previewId })).body.deckId as string;
    const store = memoryDeckAssetStore();
    setDeckAssetStoreForTests(store);
    try {
      await store.put('assessment', deckId, 'img-' + 'c'.repeat(32), { bytes: Buffer.from('x'), contentType: 'image/png' });
      expect((await request(as('assessment-reader')).delete(`/api/assessment/decks/${deckId}`)).status).toBe(403);
      expect((await request(as('lead-assessor')).delete(`/api/assessment/decks/${deckId}`)).status).toBe(403);
      expect((await request(assessor).delete(`/api/assessment/decks/${deckId}`)).status).toBe(204);
      expect((await request(assessor).get(`/api/assessment/decks/${deckId}`)).status).toBe(404);
      expect(assessmentDeckRevisionsFixture.rows().filter((r) => r.deckId === deckId)).toEqual([]);
      expect(await store.count('assessment', deckId)).toBe(0);
      expect((await request(assessor).delete(`/api/assessment/decks/${deckId}`)).status).toBe(404);
    } finally { setDeckAssetStoreForTests(null); }
  });
});

// Pipeline run report decks: every
// number on a slide equals the run projection, the authz matrix over the
// pipelines roles and other tenants, CAS 409, download headers, narrative
// fallback, and mock reset.

// Sessions here are hand-built (no directory rows): the deck write rule's fresh
// directory re-read (live-principal.ts) is the identity, its Cedar decisions stay real.
jest.mock('../../lib/live-principal.js', () => ({
  ...jest.requireActual('../../lib/live-principal.js'),
  currentLiveSession: async (session: unknown) => session,
}));
jest.mock('../../config.js', () => ({
  config: { auth: { policyStoreId: undefined, cognito: null }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../lib/role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] },
    { id: 'author', tenant: 'pipelines', label: 'Author', summary: '', capabilities: ['ViewPipelines', 'AuthorDefinition', 'RunPipeline'] },
    { id: 'operator', tenant: 'pipelines', label: 'Operator', summary: '', capabilities: ['ViewPipelines', 'RunPipeline', 'ApproveStep', 'CancelRun'] },
    { id: 'pipeline-admin', tenant: 'pipelines', label: 'Pipeline Admin', summary: '', capabilities: ['ViewPipelines', 'RunPipeline', 'ApproveStep', 'CancelRun', 'ManagePipelineConfig', 'ManageUsers'] },
    { id: 'pipeline-reader', tenant: 'pipelines', label: 'Reader', summary: '', capabilities: ['ViewPipelines'] },
  ],
}));
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));

import express from 'express';
import JSZip from 'jszip';
import request from '../../test-support/http.js';
import { pipelinesRouter } from '../pipelines.js';
import { mockControlRouter } from '../mock-control.js';
import { requireTenant } from '../../lib/authz.js';
import { errorHandler } from '../../lib/async-handler.js';
import type { Session } from '../../lib/session.js';
import { loadProjection } from '../../providers/pipeline-runs.js';
import { pipelineDecksFixture, pipelineDeckRevisionsFixture } from '../../mock/pipeline-decks.js';
import { buildRunDeckFacts, formatDuration } from '../../lib/pipeline-deck/facts.js';
import { loadRunDeckSource } from '../../providers/pipeline-decks.js';
import type { DeckSpec } from '@connorhoehn/realtime-modules/deck';
import { config } from '../../config.js';
import { agentcore } from '../../providers/index.js';
import { flowRunsFixture } from '../../mock/flow-runs.js';
import { recentRuns } from '../agent-loop.js';
import { flowRunStore, pendingFlowRuns } from '../../lib/flow-runs/index.js';
import { hidePptxNodeDetection } from '../../test-support/pptxTestEnv.js';
import { expectDeckExports, sourcesPages } from '../../test-support/deck-exports.js';
import { spendEntries } from '../../mock/spend-ledger.js';
import { spendHolds } from '../../mock/spend-holds.js';
import { mockHolds } from '../../providers/spend-holds.js';
import { DECK_TEMPLATES, SLIDE_LAYOUTS } from '../../lib/deck-shared/index.js';
import { deckAssets, memoryDeckAssetStore, setDeckAssetStoreForTests } from '../../lib/deck-shared/assets.js';
import { png } from '../../test-support/deck-picture.js';

let restoreRelease: () => void;
// Every test here builds and renders at least one deck through the deck engine
// (fonts, layout, SVG and PowerPoint): measured 8 December, a median of about
// 0.9 s a test, and 5 to 12 s for the template tests (a template deck and then
// an edit, each rendered whole) alone and beside the walks. The waits are on the
// real promises (pendingFlowRuns, tracked when a run is kicked), not on time, so
// the limit is about rendering speed only: jest's 5 s default is below what the
// template tests take on a loaded machine (ledger CI-13).
jest.setTimeout(30_000);
beforeAll(() => { restoreRelease = hidePptxNodeDetection(); });
afterAll(() => restoreRelease());
beforeEach(() => { pipelineDecksFixture.reset(); pipelineDeckRevisionsFixture.reset(); flowRunsFixture.reset(); });

function appAs(session: Partial<Session>) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use((req, _res, next) => { req.session = { sub: 'u-test', iat: 0, grants: { orgiq: ['member'], assessment: ['assessor'] }, ...session } as Session; next(); });
  app.use('/api/pipelines', requireTenant('pipelines'), pipelinesRouter);
  app.use(mockControlRouter);
  app.use(errorHandler);
  return app;
}
const as = (role: string) => appAs({ role: role as Session['role'], tenant: 'pipelines', sub: `u-${role}` });

/** A run with steps and, preferably, a failure — chosen from the projection, not hard-coded. */
async function pickRun(): Promise<string> {
  const p = await loadProjection();
  const withSteps = p.runs.filter((r) => (p.steps.get(r.id) ?? []).length > 0);
  expect(withSteps.length).toBeGreaterThan(0);
  return (withSteps.find((r) => r.status === 'failed') ?? withSteps[0]!).id;
}

const slideText = (spec: DeckSpec, id: string): string => {
  const s = spec.slides.find((x) => x.id === id)!;
  return [...(s.bullets ?? []), ...(s.columns?.flat() ?? [])].join('\n');
};

describe('run report deck — facts equal the run projection', () => {
  it('summary and step slides state exactly the projection numbers', async () => {
    const runId = await pickRun();
    const p = await loadProjection();
    const run = p.runs.find((r) => r.id === runId)!;
    const steps = p.steps.get(runId)!;
    const app = as('operator');
    const created = await request(app).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({});
    expect(created.status).toBe(201);
    const spec: DeckSpec = (await request(app).get(`/api/pipelines/decks/${created.body.deckId}/revisions/${created.body.revisionId}/spec`)).body;

    const n = (status: string) => steps.filter((s) => s.status === status).length;
    const summary = slideText(spec, 'summary');
    expect(summary).toContain(`Status: ${run.status}`);
    expect(summary).toContain(`Steps: ${steps.length} total · ${n('completed')} completed · ${n('failed')} failed · ${n('skipped')} skipped`);
    expect(summary).toContain(`Cost: ${run.costUsd === null ? 'not recorded' : `$${run.costUsd.toFixed(4)}`}`);
    if (run.startedAt && run.finishedAt) {
      expect(summary).toContain(`Duration: ${formatDuration(Date.parse(run.finishedAt) - Date.parse(run.startedAt))}`);
    } else {
      expect(summary).toContain('Duration: not recorded');
    }
    const stepList = slideText(spec, 'steps');
    for (const s of steps.slice(0, 7)) expect(stepList).toContain(`${s.label} — ${s.status}`);
    // Every slide cites a source (the engine refuses one that does not).
    expect(spec.slides.every((s) => s.sources.length > 0)).toBe(true);
    if (n('failed')) expect(spec.slides.some((s) => s.id === 'failures')).toBe(true);
    // Chart values are the recorded durations in seconds.
    const chart = spec.slides.find((s) => s.id === 'timeline')?.chart;
    if (chart) {
      const timed = steps.filter((s) => s.startedAt && s.finishedAt).slice(0, 24);
      expect(chart.series[0]!.values).toEqual(timed.map((s) => Math.round((Date.parse(s.finishedAt!) - Date.parse(s.startedAt!)) / 100) / 10));
    }
  });

  it('names the run and what ran, never their raw ids, and the list carries the run by name (PL-3, PA-28)', async () => {
    const p = await loadProjection();
    const run = p.runs.find((r) => r.definitionId.startsWith('agent:') && (p.steps.get(r.id) ?? []).length > 0) ?? p.runs.find((r) => (p.steps.get(r.id) ?? []).length > 0)!;
    const app = as('operator');
    const created = await request(app).post(`/api/pipelines/runs/${encodeURIComponent(run.id)}/decks`).send({});
    expect(created.status).toBe(201);
    const spec: DeckSpec = (await request(app).get(`/api/pipelines/decks/${created.body.deckId}/revisions/${created.body.revisionId}/spec`)).body;
    const shown = [spec.title, spec.subtitle ?? '', ...spec.slides.flatMap((s) => [s.title ?? '', s.eyebrow ?? '', ...(s.bullets ?? []), ...(s.sources ?? []).map((x) => x.title)])].join('\n');
    expect(shown).not.toContain(run.id);
    expect(shown).not.toContain(run.definitionId);
    expect(shown).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
    const list = (await request(app).get(`/api/pipelines/decks?runId=${encodeURIComponent(run.id)}`)).body as Array<{ runTitle?: string }>;
    expect(list[0]?.runTitle).toBe(run.context.title || 'Untitled run');
  });

  it('is deterministic: the same projection yields the same deck', async () => {
    const source = (await loadRunDeckSource(await pickRun()))!;
    expect(buildRunDeckFacts(source).spec).toEqual(buildRunDeckFacts(source).spec);
  });

  it('an unknown run is 404', async () => {
    const res = await request(as('operator')).post('/api/pipelines/runs/job:nope/decks').send({});
    expect(res.status).toBe(404);
  });
});

describe('run report deck — narrative', () => {
  it('the offline drafter writes prose with verbatim spans; numbers stay the facts', async () => {
    const runId = await pickRun();
    const app = as('author');
    const plain = await request(app).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({});
    const withNarrative = await request(app).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({ narrative: true });
    expect(withNarrative.status).toBe(201);
    expect(withNarrative.body.narrative.requested).toBe(true);
    expect(['applied', 'partial', 'fallback']).toContain(withNarrative.body.narrative.status);
    const get = async (r: { body: { deckId: string; revisionId: string } }): Promise<DeckSpec> =>
      (await request(app).get(`/api/pipelines/decks/${r.body.deckId}/revisions/${r.body.revisionId}/spec`)).body;
    const a = await get(plain); const b = await get(withNarrative);
    // The fact bullets (everything the model may not touch) are identical.
    for (const id of ['summary', 'steps']) {
      const fa = a.slides.find((s) => s.id === id)!.bullets!; const fb = b.slides.find((s) => s.id === id)!.bullets!;
      expect(fb.slice(0, id === 'summary' ? 6 : fa.length)).toEqual(fa.slice(0, id === 'summary' ? 6 : fa.length));
    }
  });
});

describe('run report deck — authz', () => {
  it('pipelines roles with RunPipeline generate; a reader reads but cannot generate or edit', async () => {
    const runId = await pickRun();
    const url = `/api/pipelines/runs/${encodeURIComponent(runId)}/decks`;
    for (const role of ['author', 'operator', 'pipeline-admin']) {
      expect((await request(as(role)).post(url).send({})).status).toBe(201);
    }
    expect((await request(as('pipeline-reader')).post(url).send({})).status).toBe(403);
    const made = (await request(as('operator')).post(url).send({})).body;
    const reader = as('pipeline-reader');
    expect((await request(reader).get(`/api/pipelines/decks/${made.deckId}`)).status).toBe(200);
    expect((await request(reader).get('/api/pipelines/decks')).status).toBe(200);
    const spec = (await request(reader).get(`/api/pipelines/decks/${made.deckId}/revisions/${made.revisionId}/spec`)).body;
    expect((await request(reader).post(`/api/pipelines/decks/${made.deckId}/revisions`).send({ spec, baseRevisionId: made.revisionId })).status).toBe(403);
    expect((await request(reader).post(`/api/pipelines/decks/${made.deckId}/preview`).send({ spec })).status).toBe(200);
  });

  it('other tenants are refused before any handler', async () => {
    const orgiq = appAs({ role: 'member' as Session['role'], tenant: 'orgiq', sub: 'u-theo' });
    const assessment = appAs({ role: 'assessor' as Session['role'], tenant: 'assessment', sub: 'u-asha' });
    for (const app of [orgiq, assessment]) {
      expect((await request(app).get('/api/pipelines/decks')).status).toBe(403);
      expect((await request(app).post('/api/pipelines/runs/job:x/decks').send({})).status).toBe(403);
      expect((await request(app).get('/api/pipelines/decks/x/revisions/y/file?format=pdf')).status).toBe(403);
    }
  });
});

describe('run report deck — revisions, preview, download', () => {
  it('a saved revision keeps no control characters in its text (P-24, AU-30)', async () => {
    const runId = await pickRun();
    const app = as('operator');
    const made = (await request(app).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({})).body;
    const spec: DeckSpec = (await request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/${made.revisionId}/spec`)).body;
    const edited = { ...spec, title: 'Run\u0007 review', slides: spec.slides.map((s) => (s.id === 'summary' ? { ...s, title: 'Exec\u0001utive\tview' } : s)) };
    const saved = await request(app).post(`/api/pipelines/decks/${made.deckId}/revisions`).send({ spec: edited, baseRevisionId: made.revisionId, label: 'Re\u001btitled' });
    expect(saved.status).toBe(201);
    expect(saved.body.label).toBe('Retitled');
    const stored: DeckSpec = (await request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/${saved.body.id}/spec`)).body;
    expect(stored.title).toBe('Run review');
    expect(stored.slides.find((s) => s.id === 'summary')!.title).toBe('Executive view'); // the engine folds the tab in a title to a space
    await request(app).post('/api/__mock/reset');
  });

  it('saves a person edit; a stale base is 409; reset clears decks', async () => {
    const runId = await pickRun();
    const app = as('operator');
    const made = (await request(app).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({})).body;
    const spec: DeckSpec = (await request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/${made.revisionId}/spec`)).body;
    const edited = { ...spec, slides: spec.slides.map((s) => (s.id === 'summary' ? { ...s, title: 'Executive view' } : s)) };
    const saved = await request(app).post(`/api/pipelines/decks/${made.deckId}/revisions`).send({ spec: edited, baseRevisionId: made.revisionId, label: 'Retitled' });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ label: 'Retitled', producedBy: 'person:u-operator' });
    const stale = await request(app).post(`/api/pipelines/decks/${made.deckId}/revisions`).send({ spec: edited, baseRevisionId: made.revisionId });
    expect(stale.status).toBe(409);
    expect(stale.body.activeRevisionId).toBe(saved.body.id);
    const bad = await request(app).post(`/api/pipelines/decks/${made.deckId}/revisions`).send({ spec: { title: '', slides: [] }, baseRevisionId: saved.body.id });
    expect(bad.status).toBe(400);
    const detail = (await request(app).get(`/api/pipelines/decks/${made.deckId}`)).body;
    expect(detail.revisions.map((r: { id: string }) => r.id)).toEqual([saved.body.id, made.revisionId]);
    expect(detail.activeRevisionId).toBe(saved.body.id);
    expect((await request(app).post('/api/__mock/reset')).status).toBeLessThan(300);
    expect((await request(app).get('/api/pipelines/decks')).body).toEqual([]);
  });

  it('previews svg per slide and downloads a valid .pptx attachment', async () => {
    const runId = await pickRun();
    const app = as('operator');
    const made = (await request(app).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({})).body;
    const spec: DeckSpec = (await request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/${made.revisionId}/spec`)).body;
    const preview = await request(app).post(`/api/pipelines/decks/${made.deckId}/preview`).send({ spec });
    expect(preview.status).toBe(200);
    expect(preview.body.slides.length).toBe(spec.slides.length + sourcesPages(spec, 'pipelines')); // + the generated Sources pages
    const file = await request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/${made.revisionId}/file`)
      .buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.presentationml.presentation');
    expect(file.headers['content-disposition']).toMatch(/^attachment; filename="[a-z0-9-]+-v1\.pptx"$/);
    const zip = await JSZip.loadAsync(file.body as Buffer);
    expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('presentationml');
    expect((await request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/prev-00000000-0000-0000-0000-000000000000/file`)).status).toBe(404);
    expect(spec.theme).toEqual({ ref: 'pipelines' });
    await expectDeckExports((q) => request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/${made.revisionId}/file${q}`), spec.slides.length, sourcesPages(spec, 'pipelines'));
  });
});

// ─── Agent revise (follow-up) ────────

const settleRuns = async (): Promise<void> => { await Promise.all([...pendingFlowRuns]); };
const makeDeck = async (app: ReturnType<typeof as>): Promise<{ deckId: string; revisionId: string; spec: DeckSpec }> => {
  const made = (await request(app).post(`/api/pipelines/runs/${encodeURIComponent(await pickRun())}/decks`).send({})).body;
  const spec: DeckSpec = (await request(app).get(`/api/pipelines/decks/${made.deckId}/revisions/${made.revisionId}/spec`)).body;
  return { deckId: made.deckId, revisionId: made.revisionId, spec };
};
const reviseUrl = (deckId: string): string => `/api/pipelines/decks/${deckId}/revise`;
const runUrl = (deckId: string, runId: string): string => `/api/pipelines/decks/${deckId}/runs/${runId}`;

describe('run report deck — agent revise', () => {
  it('runs revise-pipeline-run-deck as a flow run and writes one revision produced by that run', async () => {
    const app = as('operator');
    const { deckId, revisionId, spec } = await makeDeck(app);
    const started = await request(app).post(`/api/pipelines/decks/${deckId}/revise`).send({ instruction: 'Tighten the bullets', baseRevisionId: revisionId });
    expect(started.status).toBe(202);
    expect(started.body.runId).toMatch(/^pdr-[0-9a-f-]{36}$/);
    await settleRuns();
    const run = (await request(app).get(`/api/pipelines/decks/${deckId}/runs/${started.body.runId}`)).body;
    expect(run).toMatchObject({ id: started.body.runId, status: 'completed', error: null, engine: 'offline' });
    expect(run.revisionId).toEqual(expect.any(String));
    const detail = (await request(app).get(`/api/pipelines/decks/${deckId}`)).body;
    expect(detail.activeRevisionId).toBe(run.revisionId);
    expect(detail.revisions).toHaveLength(2);
    expect(detail.revisions[0]).toMatchObject({ id: run.revisionId, producedBy: started.body.runId });
    // Facts re-applied: every slide keeps its id, order, and the fact bullets.
    const next: DeckSpec = (await request(app).get(`/api/pipelines/decks/${deckId}/revisions/${run.revisionId}/spec`)).body;
    expect(next.slides.map((s) => s.id)).toEqual(spec.slides.map((s) => s.id));
    expect(slideText(next, 'summary').split('\n').slice(0, 6)).toEqual(slideText(spec, 'summary').split('\n').slice(0, 6));
    // The stored input is private and gone once the run finished.
    expect((await flowRunStore.get(started.body.runId))!.input).toBeNull();
  });

  it('a stale base is 409 { error, activeRevisionId } and starts no run', async () => {
    const app = as('operator');
    const { deckId, revisionId, spec } = await makeDeck(app);
    const saved = (await request(app).post(`/api/pipelines/decks/${deckId}/revisions`).send({ spec, baseRevisionId: revisionId })).body;
    const stale = await request(app).post(reviseUrl(deckId)).send({ instruction: 'Tighten', baseRevisionId: revisionId });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: expect.any(String), activeRevisionId: saved.id });
    expect(flowRunsFixture.rows()).toHaveLength(0);
  });

  it('a head that moves while the run is in flight fails the run without writing', async () => {
    const app = as('operator');
    const { deckId, revisionId, spec } = await makeDeck(app);
    const started = await request(app).post(reviseUrl(deckId)).send({ instruction: 'Add speaker notes', baseRevisionId: revisionId });
    // A person saves before the executor (a microtask away) reads the deck.
    await request(app).post(`/api/pipelines/decks/${deckId}/revisions`).send({ spec, baseRevisionId: revisionId });
    await settleRuns();
    const run = (await request(app).get(runUrl(deckId, started.body.runId))).body;
    if (run.status === 'failed') expect(run.error).toMatch(/newer revision/);
    const detail = (await request(app).get(`/api/pipelines/decks/${deckId}`)).body;
    expect(detail.revisions.filter((r: { producedBy: string }) => r.producedBy === started.body.runId).length).toBe(run.status === 'completed' ? 1 : 0);
  });

  it('validates the body, the slide, and locked slides', async () => {
    const app = as('operator');
    const { deckId, revisionId, spec } = await makeDeck(app);
    const post = (body: Record<string, unknown>) => request(app).post(reviseUrl(deckId)).send(body);
    expect((await post({ baseRevisionId: revisionId })).status).toBe(400);
    expect((await post({ instruction: '   ', baseRevisionId: revisionId })).status).toBe(400);
    expect((await post({ instruction: 'x'.repeat(2001), baseRevisionId: revisionId })).status).toBe(400);
    expect((await post({ instruction: 'Tighten' })).status).toBe(400);
    expect((await post({ instruction: 'Tighten', baseRevisionId: revisionId, slideId: 'nope' })).status).toBe(400);
    expect((await request(app).post('/api/pipelines/decks/pdeck-00000000-0000-0000-0000-000000000000/revise')
      .send({ instruction: 'Tighten', baseRevisionId: revisionId })).status).toBe(404);
    const locked = (await request(app).post(`/api/pipelines/decks/${deckId}/revisions`)
      .send({ spec, baseRevisionId: revisionId, lockedSlideIds: ['summary'] })).body;
    const refused = await post({ instruction: 'Tighten', baseRevisionId: locked.id, slideId: 'summary' });
    expect(refused.status).toBe(409);
    expect(refused.body.activeRevisionId).toBeUndefined();
    expect(flowRunsFixture.rows()).toHaveLength(0);
  });

  it('is gated by RunPipeline; a reader and other tenants are refused before any run starts', async () => {
    const { deckId, revisionId } = await makeDeck(as('operator'));
    const body = { instruction: 'Tighten', baseRevisionId: revisionId };
    expect((await request(as('pipeline-reader')).post(reviseUrl(deckId)).send(body)).status).toBe(403);
    expect((await request(appAs({ role: 'member' as Session['role'], tenant: 'orgiq', sub: 'u-theo' })).post(reviseUrl(deckId)).send(body)).status).toBe(403);
    expect((await request(appAs({ role: 'assessor' as Session['role'], tenant: 'assessment', sub: 'u-asha' })).post(reviseUrl(deckId)).send(body)).status).toBe(403);
    expect(flowRunsFixture.rows()).toHaveLength(0);
    for (const role of ['author', 'operator', 'pipeline-admin']) {
      expect((await request(as(role)).post(reviseUrl(deckId)).send(body)).status).toBe(202);
      await settleRuns();
      flowRunsFixture.reset();
      const head = (await request(as(role)).get(`/api/pipelines/decks/${deckId}`)).body.activeRevisionId;
      body.baseRevisionId = head;
    }
  });

  it('a run is its requester\'s alone: another operator, a reader, another deck and another tenant read 404/403', async () => {
    const owner = as('operator');
    const { deckId, revisionId } = await makeDeck(owner);
    const other = await makeDeck(owner);
    const started = (await request(owner).post(reviseUrl(deckId)).send({ instruction: 'Tighten', baseRevisionId: revisionId })).body;
    await settleRuns();
    expect((await request(owner).get(runUrl(deckId, started.runId))).status).toBe(200);
    expect((await request(owner).get(runUrl(other.deckId, started.runId))).status).toBe(404);
    expect((await request(as('pipeline-admin')).get(runUrl(deckId, started.runId))).status).toBe(404);
    expect((await request(appAs({ role: 'operator' as Session['role'], tenant: 'pipelines', sub: 'u-other' })).get(runUrl(deckId, started.runId))).status).toBe(404);
    expect((await request(owner).get(runUrl(deckId, 'pdr-00000000-0000-0000-0000-000000000000'))).status).toBe(404);
    expect((await request(owner).get(runUrl(deckId, 'sum-00000000-0000-0000-0000-000000000000'))).status).toBe(404);
    expect((await request(appAs({ role: 'member' as Session['role'], tenant: 'orgiq', sub: 'u-operator' })).get(runUrl(deckId, started.runId))).status).toBe(403);
  });

  it('caps a person\'s concurrent revises', async () => {
    const app = as('operator');
    const { deckId, revisionId } = await makeDeck(app);
    for (let i = 0; i < 3; i++) {
      await flowRunStore.create({ tenant: 'pipelines', kind: 'pipelines.deck-revise', requestedBy: 'u-operator', scope: deckId, input: null, idPrefix: 'pdr' });
    }
    const res = await request(app).post(reviseUrl(deckId)).send({ instruction: 'Tighten', baseRevisionId: revisionId });
    expect(res.status).toBe(429);
  });

  describe('with a live agent', () => {
    const live = async <T,>(answer: () => Promise<{ text: string; raw?: unknown }>, fn: () => Promise<T>): Promise<T> => {
      (config.mock as { agentcore: boolean }).agentcore = false;
      const spy = jest.spyOn(agentcore, 'invokeAgent').mockImplementation(answer as never);
      try { return await fn(); } finally { spy.mockRestore(); (config.mock as { agentcore: boolean }).agentcore = true; }
    };

    it('the drafter\'s tenant guard refuses pipelines, so the deterministic reviser answers (engine fallback)', async () => {
      const app = as('operator');
      const { deckId, revisionId } = await makeDeck(app);
      const run = await live(async () => ({ text: '', raw: { error: 'This agent serves only the assessment tenant.' } }), async () => {
        const started = (await request(app).post(reviseUrl(deckId)).send({ instruction: 'Add speaker notes', baseRevisionId: revisionId })).body;
        await settleRuns();
        return (await request(app).get(runUrl(deckId, started.runId))).body;
      });
      expect(run).toMatchObject({ status: 'completed', engine: 'fallback' });
      expect(run.revisionId).toEqual(expect.any(String));
    });

    it('a refused spend answers with the deterministic reviser and the reason, and books nothing (ledger P-12)', async () => {
      const { deckId, revisionId } = await makeDeck(as('operator'));
      spendEntries.reset(); spendHolds.reset();
      process.env['SPEND_HOLDS_UNATTRIBUTED'] = 'refuse';
      try {
        const run = await live(async () => { throw new Error('the agent must not be called'); }, async () => {
          const started = await request(as('operator')).post(reviseUrl(deckId)).send({ instruction: 'Add speaker notes', baseRevisionId: revisionId });
          expect(started.status).toBe(202);
          await settleRuns();
          return (await request(as('operator')).get(runUrl(deckId, started.body.runId))).body;
        });
        // The fixture's run names no initiative, so the call is unattributed and `refuse` refuses it.
        const deckRunId = pipelineDecksFixture.rows().find((d) => d.id === deckId)!.runId;
        expect((await loadProjection()).runs.find((x) => x.id === deckRunId)!.context.projectId ?? null).toBeNull();
        expect(run).toMatchObject({ status: 'completed', engine: 'fallback', reason: expect.stringMatching(/^spend refused: /) });
        expect(run.revisionId).toEqual(expect.any(String));
        expect(spendEntries.rows().filter((x) => (x.trigger ?? '').startsWith('deck:'))).toHaveLength(0);
        expect(mockHolds().filter((h) => (h.sourceId ?? '').startsWith('deck-'))).toHaveLength(0);
      } finally { delete process.env['SPEND_HOLDS_UNATTRIBUTED']; }
    });

    it('asks for the pipelines-owned revise mode, with the tenant in auth', async () => {
      const app = as('operator');
      const { deckId, revisionId } = await makeDeck(app);
      const calls: Array<{ structuredInput: { mode: string; tenant: string; auth: { tenant: string } } }> = [];
      await live(async () => ({ text: '', raw: { error: 'no' } }), async () => {
        const spy = jest.spyOn(agentcore, 'invokeAgent').mockImplementation((async (_id: string, req: never) => { calls.push(req); return { text: '' }; }) as never);
        const started = (await request(app).post(reviseUrl(deckId)).send({ instruction: 'Tighten', baseRevisionId: revisionId })).body;
        await settleRuns();
        spy.mockRestore();
        return started;
      });
      expect(calls[0]?.structuredInput).toMatchObject({ mode: 'revise-pipeline-run-deck', tenant: 'pipelines', auth: { tenant: 'pipelines' } });
    });

    it('an agent answer is merged under the same rules: a changed slide list fails the run, no revision', async () => {
      const app = as('operator');
      const { deckId, revisionId, spec } = await makeDeck(app);
      const run = await live(async () => ({ text: JSON.stringify({ summary: 'ok', spec: { ...spec, slides: spec.slides.slice(1) }, changedSlideIds: [] }) }), async () => {
        const started = (await request(app).post(reviseUrl(deckId)).send({ instruction: 'Tighten', baseRevisionId: revisionId })).body;
        await settleRuns();
        return (await request(app).get(runUrl(deckId, started.runId))).body;
      });
      expect(run.status).toBe('failed');
      expect(run.error).toMatch(/slide list/);
      expect((await request(app).get(`/api/pipelines/decks/${deckId}`)).body.revisions).toHaveLength(1);
    });

    it('a number the agent invents is re-imposed away: facts survive the revision', async () => {
      const app = as('operator');
      const { deckId, revisionId, spec } = await makeDeck(app);
      const forged: DeckSpec = JSON.parse(JSON.stringify(spec));
      const summary = forged.slides.find((s) => s.id === 'summary')!;
      summary.bullets = summary.bullets!.map((b) => String(b).replace(/Steps: \d+/, 'Steps: 9999'));
      summary.notes = 'Reworded.';
      const run = await live(async () => ({ text: JSON.stringify({ summary: 'Reworded.', spec: forged, changedSlideIds: ['summary'] }) }), async () => {
        const started = (await request(app).post(reviseUrl(deckId)).send({ instruction: 'Reword the notes', baseRevisionId: revisionId, slideId: 'summary' })).body;
        await settleRuns();
        return (await request(app).get(runUrl(deckId, started.runId))).body;
      });
      if (run.revisionId) {
        const next: DeckSpec = (await request(app).get(`/api/pipelines/decks/${deckId}/revisions/${run.revisionId}/spec`)).body;
        expect(slideText(next, 'summary')).not.toContain('9999');
      }
      expect(run.engine).toBe('agent');
    });
  });
});

describe('run report deck — live drafter narrative', () => {
  type Call = { agentId: string; structuredInput: { tenant: string; mode: string; auth: { tenant: string }; slides: Array<{ slideId: string; evidence: Array<{ id: string; excerpt: string }> }> } };
  const narrativesFrom = (call: Call, bullet: string) => JSON.stringify({
    summary: 'Drafted.',
    narratives: call.structuredInput.slides.filter((s) => s.evidence[0]).map((s) => ({
      slideId: s.slideId, bullets: [bullet], source_spans: [{ evidenceId: s.evidence[0]!.id, text: s.evidence[0]!.excerpt.slice(0, 20) }],
    })),
  });
  async function withAgent(answer: (call: Call) => Promise<{ text: string; raw?: unknown }>): Promise<{ status: string; calls: Call[]; deck: { status: number; body: { narrative: { status: string; reason?: string } } } }> {
    const calls: Call[] = [];
    (config.mock as { agentcore: boolean }).agentcore = false;
    const spy = jest.spyOn(agentcore, 'invokeAgent').mockImplementation((async (agentId: string, opts: Call['structuredInput'] & { structuredInput: Call['structuredInput'] }) => {
      const call = { agentId, structuredInput: opts.structuredInput } as Call; calls.push(call); return answer(call);
    }) as never);
    try { const deck = await request(as('author')).post(`/api/pipelines/runs/${encodeURIComponent(await pickRun())}/decks`).send({ narrative: true }); return { status: 'ok', calls, deck }; }
    finally { spy.mockRestore(); (config.mock as { agentcore: boolean }).agentcore = true; }
  }

  it('sends its own tenant and mode, and merges a grounded narrative', async () => {
    const r = await withAgent(async (call) => ({ text: narrativesFrom(call, 'Plain delivery prose.') }));
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.structuredInput).toMatchObject({ tenant: 'pipelines', mode: 'pipeline-run-deck', auth: { tenant: 'pipelines' } });
    expect(r.deck.status).toBe(201);
    expect(['applied', 'partial']).toContain(r.deck.body.narrative.status);
  });

  it('a number the facts do not carry is refused: the template stays', async () => {
    const r = await withAgent(async (call) => ({ text: narrativesFrom(call, 'Invented figure 98765431 here.') }));
    expect(r.deck.status).toBe(201);
    expect(r.deck.body.narrative.status).toBe('fallback');
  });

  it('a refusal (403 envelope), a throw or an empty answer never fails the deck', async () => {
    for (const answer of [
      async () => ({ text: '', raw: { error: 'forbidden', detail: 'only serves another tenant' } }),
      async () => { throw new Error('runtime unreachable'); },
      async () => ({ text: ' ' }),
    ]) {
      const r = await withAgent(answer as never);
      expect(r.deck.status).toBe(201);
      expect(r.deck.body.narrative.status).toBe('unavailable');
    }
  });

  it('the drafter call is booked to the run\'s initiative when it has one, else unattributed (ledger P-12)', async () => {
    spendEntries.reset(); spendHolds.reset();
    const runId = await pickRun();
    const projectId = (await loadProjection()).runs.find((x) => x.id === runId)!.context.projectId ?? null;
    const r = await withAgent(async () => ({ text: '{}', raw: { usage: { inputTokens: 1_000, outputTokens: 100 } } }));
    expect(r.deck.status).toBe(201);
    expect(spendEntries.rows().filter((x) => (x.trigger ?? '').startsWith('deck:'))).toEqual([
      expect.objectContaining({ source: 'agent_invoke', trigger: 'deck:pipelines:draft', actorId: 'u-author', initiativeId: projectId, costBasis: 'estimated' }),
    ]);
  });
});

describe('run report deck — from a template and by edit operations', () => {
  it('a run operator creates a deck from a template; a reader cannot; operations apply under the same rule', async () => {
    const runId = await pickRun();
    const url = `/api/pipelines/runs/${encodeURIComponent(runId)}/decks`;
    expect((await request(as('pipeline-reader')).post(url).send({ templateId: 'run-report' })).status).toBe(403);
    const app = as('operator');
    expect((await request(app).get('/api/pipelines/deck-templates')).body.templates).toHaveLength(DECK_TEMPLATES.length);
    const made = await request(app).post(url).send({ templateId: 'run-report', title: 'Run review' });
    expect(made.status).toBe(201);
    expect(made.body.revision.producedBy).toBe('template:run-report');
    const ops = (who: express.Express) => request(who).post(`/api/pipelines/decks/${made.body.deckId}/operations`)
      .send({ baseRevisionId: made.body.revisionId, operations: [{ op: 'set_title', slideId: 'title', title: 'Nightly run' }] });
    expect((await ops(as('pipeline-reader'))).status).toBe(403);
    const done = await ops(app);
    expect(done.status).toBe(201);
    expect(done.body.touchedSlideIds).toEqual(['title']);
    expect((await request(app).get(`/api/pipelines/decks/${made.body.deckId}/chart-reports`)).body).toEqual({ reports: [] });
  });
});

// The gallery and the composer's proposal on the pipelines mount (ledger CI-9).
describe('run report deck — template reads, the layout gallery and a checked proposal', () => {
  it('any pipelines reader reads a template and the layouts; another tenant is refused', async () => {
    const reader = as('pipeline-reader');
    const one = await request(reader).get('/api/pipelines/deck-templates/run-report');
    expect(one.status).toBe(200);
    expect(one.body.spec.slides.length).toBeGreaterThan(0);
    expect((await request(reader).get('/api/pipelines/deck-templates/nope')).status).toBe(404);
    const layouts = await request(reader).get('/api/pipelines/deck-layouts');
    expect(layouts.status).toBe(200);
    expect(layouts.body.layouts).toHaveLength(SLIDE_LAYOUTS.length);
    const other = appAs({ role: 'member' as Session['role'], tenant: 'orgiq', sub: 'u-member' });
    expect((await request(other).get('/api/pipelines/deck-templates/run-report')).status).toBe(403);
    expect((await request(other).get('/api/pipelines/deck-layouts')).status).toBe(403);
  });

  it('a run operator gets a checked proposal that saves nothing; a reader may not propose', async () => {
    const runId = await pickRun();
    const app = as('operator');
    const made = await request(app).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({ templateId: 'run-report' });
    expect(made.status).toBe(201);
    const propose = (who: express.Express) => request(who).post(`/api/pipelines/decks/${made.body.deckId}/operations/proposal`)
      .send({ baseRevisionId: made.body.revisionId, instruction: 'remove slide 2' });
    expect((await propose(as('pipeline-reader'))).status).toBe(403);
    const res = await propose(app);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ baseRevisionId: made.body.revisionId, destructive: true, operations: [{ op: 'remove_slide' }] });
    expect((await request(app).get(`/api/pipelines/decks/${made.body.deckId}`)).body.activeRevisionId).toBe(made.body.revisionId);
  });
});

// CO-6: `/deck` previews first — a dry run draws the slides and stores nothing; Save deck stores what was seen.
describe('run report deck — a dry run before Save deck', () => {
  it('a dry run stores nothing; Save deck stores it once, for its requester only; a reader can do neither', async () => {
    const runId = await pickRun();
    const url = `/api/pipelines/runs/${encodeURIComponent(runId)}/decks`;
    const op = as('operator');
    const before = (await request(op).get('/api/pipelines/decks')).body.length;
    const dry = await request(op).post(url).send({ dryRun: true, title: 'Weekly run review' });
    expect(dry.status).toBe(200);
    expect(dry.body.previewId).toMatch(/^dpv-/);
    expect(dry.body.title).toBe('Weekly run review');
    expect(dry.body.slides.length).toBeGreaterThan(0);
    expect(typeof dry.body.slides[0].svg).toBe('string');
    expect((await request(op).get('/api/pipelines/decks')).body.length).toBe(before);
    // Held durably (a completed flow run in the thread's scope), so a reload brings the private card back.
    const held = flowRunsFixture.rows().find(r => r.id === dry.body.previewId)!;
    expect(held).toMatchObject({ kind: 'pipelines.deck-preview', status: 'completed', scope: `pipelines:run:${runId}`, requestedBy: 'u-operator' });
    expect(recentRuns(flowRunsFixture.rows(), Date.parse(held.createdAt) + 1000)).toEqual([expect.objectContaining({ runId: dry.body.previewId, command: 'deck-preview' })]);
    expect(recentRuns(flowRunsFixture.rows(), Date.parse(held.createdAt) + 31 * 60_000)).toEqual([]); // expired: no card
    const reread = await request(op).get(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks/previews/${dry.body.previewId}`);
    expect(reread.status).toBe(200);
    expect(reread.body).toMatchObject({ previewId: dry.body.previewId, title: 'Weekly run review' });
    expect(reread.body.slides.map((x: { id: string }) => x.id)).toEqual(dry.body.slides.map((x: { id: string }) => x.id));
    expect((await request(as('author')).get(`${url}/previews/${dry.body.previewId}`)).status).toBe(404);
    expect((await request(as('pipeline-reader')).get(`${url}/previews/${dry.body.previewId}`)).status).toBe(403);
    const orgiq = appAs({ role: 'member' as Session['role'], tenant: 'orgiq', sub: 'u-theo' });
    expect((await request(orgiq).get(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks/previews/${dry.body.previewId}`)).status).toBe(403);

    expect((await request(as('author')).post(url).send({ previewId: dry.body.previewId })).status).toBe(404); // another person's preview
    expect((await request(as('pipeline-reader')).post(url).send({ dryRun: true })).status).toBe(403);
    expect((await request(op).post(url).send({ previewId: 'nope' })).status).toBe(400);

    const saved = await request(op).post(url).send({ previewId: dry.body.previewId });
    expect(saved.status).toBe(201);
    const again = await request(op).post(url).send({ previewId: dry.body.previewId });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ deckId: saved.body.deckId, created: false });
    expect((await request(op).get(`${url}/previews/${dry.body.previewId}`)).status).toBe(404); // saved: the card shows the deck now
    expect(recentRuns(flowRunsFixture.rows(), Date.parse(held.createdAt) + 1000)).toEqual([]);
    expect((await request(op).get('/api/pipelines/decks')).body.length).toBe(before + 1);
    const detail = (await request(op).get(`/api/pipelines/decks/${saved.body.deckId}`)).body;
    expect(detail.title).toBe('Weekly run review');
  });
});

// K-1 pictures on a run report deck: uploaded by whoever may save it (RunPipeline), read by any pipelines reader,
// never by another tenant.
describe('run report deck — slide pictures', () => {
  beforeEach(() => setDeckAssetStoreForTests(memoryDeckAssetStore()));
  afterEach(() => setDeckAssetStoreForTests(null));

  it('an operator uploads and a reader reads the bytes; a reader and another tenant are refused and store nothing', async () => {
    const runId = await pickRun();
    const made = (await request(as('operator')).post(`/api/pipelines/runs/${encodeURIComponent(runId)}/decks`).send({})).body as { deckId: string };
    const images = `/api/pipelines/decks/${made.deckId}/images`;
    const stored = () => deckAssets().count('pipelines', made.deckId);
    const orgiq = appAs({ role: 'member' as Session['role'], tenant: 'orgiq', sub: 'u-theo' });

    expect((await request(as('pipeline-reader')).post(`/api/pipelines/decks/${made.deckId}/images`).set('Content-Type', 'image/png').send(png())).status).toBe(403);
    expect((await request(orgiq).post(`/api/pipelines/decks/${made.deckId}/images`).set('Content-Type', 'image/png').send(png())).status).toBe(403);
    expect(await stored()).toBe(0);

    const up = await request(as('operator')).post(images).set('Content-Type', 'image/png').send(png());
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ assetId: expect.stringMatching(/^img-/), contentType: 'image/png' });
    expect(await stored()).toBe(1);

    const read = await request(as('pipeline-reader')).get(`/api/pipelines/decks/${made.deckId}/images/${up.body.assetId}`).buffer(true);
    expect(read.status).toBe(200);
    expect(read.headers['content-type']).toBe('image/png');
    expect(read.headers['cache-control']).toBe('private, no-store');
    expect((await request(orgiq).get(`/api/pipelines/decks/${made.deckId}/images/${up.body.assetId}`)).status).toBe(403);
    expect((await request(as('pipeline-reader')).get(`/api/pipelines/decks/${made.deckId}/images/img-${'0'.repeat(32)}`)).status).toBe(404);
  });
});

// K-1: a deck's author deletes it, and its revisions and pictures go with it.
describe('run report deck — delete', () => {
  it('only the author deletes; the deck, its revisions and its pictures are gone after', async () => {
    const runId = await pickRun();
    const url = `/api/pipelines/runs/${encodeURIComponent(runId)}/decks`;
    const op = as('operator');
    const dry = await request(op).post(url).send({ dryRun: true, title: 'To delete' });
    const deckId = (await request(op).post(url).send({ previewId: dry.body.previewId })).body.deckId as string;
    const store = memoryDeckAssetStore();
    setDeckAssetStoreForTests(store);
    try {
      await store.put('pipelines', deckId, 'img-' + 'b'.repeat(32), { bytes: Buffer.from('x'), contentType: 'image/png' });
      expect((await request(as('pipeline-reader')).delete(`/api/pipelines/decks/${deckId}`)).status).toBe(403);
      expect((await request(as('author')).delete(`/api/pipelines/decks/${deckId}`)).status).toBe(403); // a writer, not the author
      expect((await request(op).delete(`/api/pipelines/decks/${deckId}`)).status).toBe(204);
      expect((await request(op).get(`/api/pipelines/decks/${deckId}`)).status).toBe(404);
      expect(pipelineDeckRevisionsFixture.rows().filter((r) => r.deckId === deckId)).toEqual([]);
      expect(await store.count('pipelines', deckId)).toBe(0);
      expect((await request(op).delete(`/api/pipelines/decks/${deckId}`)).status).toBe(404);
    } finally { setDeckAssetStoreForTests(null); }
  });
});

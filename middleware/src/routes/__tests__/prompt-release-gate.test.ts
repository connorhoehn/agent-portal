// Ledger AU-3: the release gate's passes, over HTTP against the offline
// stores. A model rate with every check met releases; in development a
// simulated rate releases and the version records it as released on a
// simulated eval; PUT /meta can write neither `model` nor a gated status; a
// version that was live before can always be gone back to; and the library
// page's checklist is the same decision the writes ask. The refusals are in
// prompt-release-refusals.test.ts.

jest.mock('../../lib/authz.js', () => ({
  requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../config.js', () => ({
  config: {
    mock: { aurora: true, agentcore: true, guardrails: true, cloudwatch: true }, region: 'us-east-1',
    auth: { policyStoreId: undefined, cognito: null }, cognito: { portalOrigin: '' },
  },
}));
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn(async () => []) }));

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import request from '../../test-support/http.js';
import { promptPointersRouter } from '../prompt-pointers.js';
import { promptHistoryRouter } from '../prompt-history.js';
import { libraryRouter } from '../library.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { mockPublishVersion } from '../../mock/canary-library.js';
import { libraryAssets } from '../../mock/prompt-library.js';
import { mockGetLifecycle, mockPatchLifecycle, mockReadPointers } from '../../mock/prompt-pointers.js';
import { recordModelEvalRun } from '../../providers/prompt-evals.js';

const PROMPT = 'mock-search-system-prompt';
const ASSET = 'orgiq-search-system-prompt';

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/iq/prompts', promptHistoryRouter);
  a.use('/api/iq/prompts', promptPointersRouter);
  a.use('/api/library', libraryRouter);
  a.use(errorHandler);
  return a;
}

function completeContract(): void {
  const row = libraryAssets.rows().find((a) => a.id === ASSET)!;
  row.contract = { ...row.contract, variables: [{ name: 'user_query', type: 'text', required: true, source: 'caller' }] };
}

const publish = (): string => mockPublishVersion(PROMPT)!.version.version;
const setDev = (on: boolean): void => { process.env['INSECURE_DEV_MODE'] = on ? 'true' : 'false'; };

const savedDev = process.env['INSECURE_DEV_MODE'];
beforeEach(() => { fixtureRegistry.resetAll(); completeContract(); setDev(false); });
afterAll(() => { process.env['INSECURE_DEV_MODE'] = savedDev; });

describe('a model rate with every check met releases, outside development', () => {
  it('candidate, then promote, record the release as on a model eval', async () => {
    const v = publish();
    await recordModelEvalRun(PROMPT, v, 0.92);
    const cand = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
    expect(cand.status).toBe(200);
    expect(cand.body.release).toEqual({ basis: 'model', rollback: false });
    const promoted = await request(app()).post('/api/iq/prompts/search/promote').send({});
    expect(promoted.status).toBe(200);
    expect(mockReadPointers('search').live).toEqual({ promptId: PROMPT, version: v });
    expect(mockGetLifecycle(PROMPT, v)).toMatchObject({ lifecycleStatus: 'promoted', evalSource: 'model', releaseBasis: 'model' });
  });

  it('a model rate under the bar still refuses', async () => {
    const v = publish();
    await recordModelEvalRun(PROMPT, v, 0.6);
    const res = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
    expect(res.status).toBe(409);
    expect(res.body.unmet.map((c: { id: string }) => c.id)).toEqual(['eval_bar']);
  });
});

describe('in development a simulated rate releases, labelled as such', () => {
  it('records "released on a simulated eval" on the version and in its history', async () => {
    setDev(true);
    const v = publish();
    mockPatchLifecycle(PROMPT, v, { evalPassRate: 0.9, evalSource: 'simulated' });
    const cand = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
    expect(cand.status).toBe(200);
    expect(cand.body.release).toEqual({ basis: 'simulated', rollback: false });
    expect(cand.body.plan.notes.join(' ')).toMatch(/released on a simulated eval/);
    expect(mockGetLifecycle(PROMPT, v)?.releaseBasis).toBe('simulated');
  });

  it('a missing rate still refuses there', async () => {
    setDev(true);
    const v = publish();
    const res = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
    expect(res.status).toBe(409);
    expect(res.body.unmet.map((c: { id: string }) => c.id)).toContain('eval_recorded');
  });

  it('a manual rate still refuses there', async () => {
    setDev(true);
    const v = publish();
    await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ evalPassRate: 1 });
    const res = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
    expect(res.status).toBe(409);
    expect(res.body.unmet.map((c: { id: string }) => c.id)).toContain('eval_source');
  });
});

describe('PUT /meta', () => {
  it('cannot write a model source', async () => {
    const v = publish();
    const res = await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ evalPassRate: 0.99, evalSource: 'model' });
    expect(res.status).toBe(400);
    expect(mockGetLifecycle(PROMPT, v)?.evalSource ?? null).toBeNull();
  });

  it('records a typed rate as manual', async () => {
    const v = publish();
    expect((await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ evalPassRate: 0.99 })).status).toBe(200);
    expect(mockGetLifecycle(PROMPT, v)).toMatchObject({ evalPassRate: 0.99, evalSource: 'manual' });
  });

  it.each(['promoted', 'deployed', 'superseded', 'rolled_back'])('cannot set the gated status %s', async (status) => {
    const v = publish();
    const res = await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ lifecycleStatus: status });
    expect(res.status).toBe(409);
    expect(mockGetLifecycle(PROMPT, v)?.lifecycleStatus ?? 'published').toBe('published');
  });

  it('does not move a released version back to published', async () => {
    const v = publish();
    mockPatchLifecycle(PROMPT, v, { lifecycleStatus: 'promoted' });
    await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ lifecycleStatus: 'published', description: 'notes' });
    expect(mockGetLifecycle(PROMPT, v)?.lifecycleStatus).toBe('promoted');
  });
});

describe('going back to a version that was live before is always allowed', () => {
  it('a superseded version with no counting rate goes back to live, and says it was a rollback', async () => {
    const v = publish();
    mockPatchLifecycle(PROMPT, v, { lifecycleStatus: 'superseded', evalPassRate: null, evalSource: null });
    const cand = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
    expect(cand.status).toBe(200);
    expect(cand.body.release).toEqual({ basis: null, rollback: true });
    expect(cand.body.plan.notes.join(' ')).toMatch(/was live before: a rollback/);
    expect((await request(app()).post('/api/iq/prompts/search/promote').send({})).status).toBe(200);
    expect(mockReadPointers('search').live?.version).toBe(v);
  });

  it('the pointer rollback needs no gate', async () => {
    const v = publish();
    await recordModelEvalRun(PROMPT, v, 0.95);
    await request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
    expect((await request(app()).post('/api/iq/prompts/search/rollback').send({})).status).toBe(200);
    expect(mockGetLifecycle(PROMPT, v)?.lifecycleStatus).toBe('rolled_back');
  });
});

describe('the library checklist is the decision the writes ask', () => {
  const STAKEHOLDER = 'lib-stakeholder-email'; // internal tier, owned, version 3, a seeded (simulated) 88%

  it.each([[false], [true]])('development %s: the page says ready exactly when the candidate write passes', async (dev) => {
    setDev(dev);
    const page = await request(app()).get(`/api/library/${STAKEHOLDER}`);
    expect(page.status).toBe(200);
    const write = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: '3', promptId: STAKEHOLDER });
    expect(page.body.readiness.ok).toBe(dev);
    expect(write.status).toBe(dev ? 200 : 409);
    expect(page.body.readiness.basis).toBe(dev ? 'simulated' : null);
    if (!dev) {
      const pageUnmet = page.body.readiness.gate.filter((c: { met: boolean }) => !c.met).map((c: { id: string }) => c.id);
      expect(write.body.unmet.map((c: { id: string }) => c.id)).toEqual(pageUnmet);
    } else {
      const after = await request(app()).get(`/api/library/${STAKEHOLDER}`);
      expect(after.body.readiness.releaseBasis).toBe('simulated');
    }
  });
});

describe('only the eval runner writes a model rate', () => {
  // A structural check over the source: the literal that sets eval_source to
  // 'model' appears in the runner's module and nowhere else that writes.
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return f === '__tests__' ? [] : files(p);
      return p.endsWith('.ts') ? [p] : [];
    });
  }
  it('no module but providers/prompt-evals.ts passes a model source to a writer', () => {
    const src = join(__dirname, '..', '..');
    const writers = files(src).filter((f) => {
      const text = readFileSync(f, 'utf8');
      return /writeEvalRate\([^)]*'model'/.test(text) || /evalSource:\s*'model'/.test(text) || /eval_source\s*=\s*'model'/.test(text);
    }).map((f) => f.slice(src.length + 1));
    expect(writers).toEqual(['providers/prompt-evals.ts']);
  });
});

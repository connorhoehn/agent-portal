// Ledger AU-3, the release gate's edges, over HTTP against the offline stores:
// going back to a version that was live; two people releasing at once; a rate
// recorded or replaced after the candidate was set; a sign-off withdrawn
// between the page load and the click; the page's checklist and the write's
// refusal agreeing in every state; and what a person is told for each reason.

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

import express from 'express';
import request from '../../test-support/http.js';
import { promptPointersRouter } from '../prompt-pointers.js';
import { promptHistoryRouter } from '../prompt-history.js';
import { libraryRouter } from '../library.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { mockPublishVersion } from '../../mock/canary-library.js';
import { libraryAssets } from '../../mock/prompt-library.js';
import { mockGetLifecycle, mockPatchLifecycle, mockReadPointers, mockWritePointers } from '../../mock/prompt-pointers.js';
import { recordModelEvalRun } from '../../providers/prompt-evals.js';

const PROMPT = 'mock-search-system-prompt';
const ASSET = 'orgiq-search-system-prompt';
const VARS = [{ name: 'user_query', type: 'text' as const, required: true, source: 'caller' as const }];

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/iq/prompts', promptHistoryRouter);
  a.use('/api/iq/prompts', promptPointersRouter);
  a.use('/api/library', libraryRouter);
  a.use(errorHandler);
  return a;
}
const asset = () => libraryAssets.rows().find((a) => a.id === ASSET)!;
const publish = (): string => mockPublishVersion(PROMPT)!.version.version;
const ids = (body: { unmet?: Array<{ id: string }> }): string[] => (body.unmet ?? []).map((c) => c.id);
const candidate = (v: string) => request(app()).post('/api/iq/prompts/search/candidate').send({ version: v });
const promote = () => request(app()).post('/api/iq/prompts/search/promote').send({});

const savedDev = process.env['INSECURE_DEV_MODE'];
beforeEach(() => {
  fixtureRegistry.resetAll();
  asset().contract = { ...asset().contract, variables: VARS };
  process.env['INSECURE_DEV_MODE'] = 'false';
});
afterAll(() => { process.env['INSECURE_DEV_MODE'] = savedDev; });

describe('going back to a version that was live', () => {
  it('v1 live, v2 released over it, v1 rolled back to although its rate no longer counts', async () => {
    const v1 = publish();
    await recordModelEvalRun(PROMPT, v1, 0.9);
    expect((await candidate(v1)).status).toBe(200);
    expect((await promote()).status).toBe(200);
    const v2 = publish();
    await recordModelEvalRun(PROMPT, v2, 0.95);
    expect((await candidate(v2)).status).toBe(200);
    expect((await promote()).status).toBe(200);
    expect(mockGetLifecycle(PROMPT, v1)?.lifecycleStatus).toBe('superseded');

    // v1's rate is typed over since (manual): as a new release it would be refused …
    await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v1}`).send({ evalPassRate: 1 });
    const back = await candidate(v1);
    // … but it was live before, so going back is allowed and said to be a rollback.
    expect(back.status).toBe(200);
    expect(back.body.release).toEqual({ basis: null, rollback: true });
    const live = await promote();
    expect(live.status).toBe(200);
    expect(live.body.release).toEqual({ basis: null, rollback: true });
    expect(mockReadPointers('search').live?.version).toBe(v1);
    expect(mockGetLifecycle(PROMPT, v1)?.lifecycleStatus).toBe('promoted');
    expect(mockGetLifecycle(PROMPT, v2)?.lifecycleStatus).toBe('superseded');
  });

  it('a version that was only ever a candidate is not "live before": rolling it back does not exempt it later', async () => {
    const v = publish();
    await recordModelEvalRun(PROMPT, v, 0.9);
    await candidate(v);
    await request(app()).post('/api/iq/prompts/search/rollback').send({});
    await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ evalPassRate: 1 });
    const again = await candidate(v);
    expect(again.status).toBe(409);
    expect(ids(again.body)).toEqual(['eval_source']);
  });
});

describe('two people releasing at once', () => {
  it('both ask for a candidate together: one is written, the other is told one is already in flight', async () => {
    const a = publish();
    const b = publish();
    await recordModelEvalRun(PROMPT, a, 0.9);
    await recordModelEvalRun(PROMPT, b, 0.9);
    const [ra, rb] = await Promise.all([candidate(a), candidate(b)]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    const loser = ra.status === 409 ? ra : rb;
    expect(loser.body.error).toMatch(/already the candidate/);
    const winner = ra.status === 200 ? a : b;
    expect(mockReadPointers('search').candidate?.version).toBe(winner);
  });

  it('two promotes of one candidate: the second finds nothing to promote', async () => {
    const v = publish();
    await recordModelEvalRun(PROMPT, v, 0.9);
    await candidate(v);
    const [p1, p2] = await Promise.all([promote(), promote()]);
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
    expect(mockReadPointers('search').live?.version).toBe(v);
  });
});

describe('the rate when the candidate was set is not the rate that promotes', () => {
  it('a model rate replaced by a typed one after the candidate was set: promote refuses', async () => {
    const v = publish();
    await recordModelEvalRun(PROMPT, v, 0.9);
    expect((await candidate(v)).status).toBe(200);
    await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ evalPassRate: 1 });
    const res = await promote();
    expect(res.status).toBe(409);
    expect(ids(res.body)).toEqual(['eval_source']);
    expect(mockReadPointers('search').live).toBeNull();
    expect(mockReadPointers('search').candidate?.version).toBe(v); // still the candidate; roll it back or re-run its eval
  });

  it('a model re-run under the bar after the candidate was set: promote refuses', async () => {
    const v = publish();
    await recordModelEvalRun(PROMPT, v, 0.9);
    await candidate(v);
    await recordModelEvalRun(PROMPT, v, 0.7);
    const res = await promote();
    expect(res.status).toBe(409);
    expect(ids(res.body)).toEqual(['eval_bar']);
  });

  it('refused for want of a rate, then a model run is recorded: the same request now passes', async () => {
    const v = publish();
    expect(ids((await candidate(v)).body)).toEqual(['eval_recorded']);
    await recordModelEvalRun(PROMPT, v, 0.85);
    expect((await candidate(v)).status).toBe(200);
  });
});

describe('a sign-off withdrawn between the page load and the click', () => {
  it('the page said ready; the click is judged on the facts at the click', async () => {
    mockPatchLifecycle(ASSET, '4', { lifecycleStatus: 'published' }); // a new release, not a way back
    Object.assign(asset(), { tier: 'endpoint', signoffs: 2, contract: { kind: 'system', tier: 'endpoint', guardrailId: 'gr-search', variables: VARS } });
    mockPatchLifecycle(ASSET, '4', { evalPassRate: 0.93, evalSource: 'model' });
    const page = await request(app()).get(`/api/library/${ASSET}`);
    expect(page.body.readiness.ok).toBe(true);

    asset().signoffs = 1; // withdrawn
    const click = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: '4', promptId: ASSET });
    expect(click.status).toBe(409);
    expect(ids(click.body)).toEqual(['signoffs']);
    expect(click.body.error).toMatch(/endpoint tier needs 2 sign-offs, has 1/);
    // A reload shows the same thing the click was told.
    const reload = await request(app()).get(`/api/library/${ASSET}`);
    expect(reload.body.readiness.ok).toBe(false);
    expect(reload.body.readiness.reason).toBe(click.body.unmet[0].detail);
  });
});

describe('the page and the write agree in every state', () => {
  const STATES: Array<[string, () => void]> = [
    ['no rate', () => mockPatchLifecycle(ASSET, '4', { evalPassRate: null, evalSource: null })],
    ['simulated rate', () => mockPatchLifecycle(ASSET, '4', { evalPassRate: 0.95, evalSource: 'simulated' })],
    ['manual 100%', () => mockPatchLifecycle(ASSET, '4', { evalPassRate: 1, evalSource: 'manual' })],
    ['model under the bar', () => mockPatchLifecycle(ASSET, '4', { evalPassRate: 0.5, evalSource: 'model' })],
    ['model over the bar', () => mockPatchLifecycle(ASSET, '4', { evalPassRate: 0.9, evalSource: 'model' })],
    ['no owner', () => { asset().ownerName = null; mockPatchLifecycle(ASSET, '4', { evalPassRate: 0.9, evalSource: 'model' }); }],
    ['undeclared variable', () => { asset().contract = { ...asset().contract, variables: [] }; mockPatchLifecycle(ASSET, '4', { evalPassRate: 0.9, evalSource: 'model' }); }],
    ['endpoint, no guardrail, one sign-off', () => {
      Object.assign(asset(), { tier: 'endpoint', signoffs: 1, contract: { kind: 'system', tier: 'endpoint', guardrailId: null, variables: VARS } });
      mockPatchLifecycle(ASSET, '4', { evalPassRate: 0.9, evalSource: 'model' });
    }],
  ];
  const cases = STATES.flatMap(([name, set]) => [[name, set, false], [name, set, true]] as Array<[string, () => void, boolean]>);

  it('a version that was live before: the page says not releasable as new but a way back, and the write allows it', async () => {
    mockPatchLifecycle(ASSET, '4', { lifecycleStatus: 'superseded', evalPassRate: null, evalSource: null });
    const page = await request(app()).get(`/api/library/${ASSET}`);
    expect(page.body.readiness).toMatchObject({ ok: false, rollbackAllowed: true });
    const write = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: '4', promptId: ASSET });
    expect(write.status).toBe(200);
    expect(write.body.release).toEqual({ basis: null, rollback: true });
  });

  it.each(cases)('%s (development: %p)', async (_name, set, dev) => {
    process.env['INSECURE_DEV_MODE'] = dev ? 'true' : 'false';
    mockPatchLifecycle(ASSET, '4', { lifecycleStatus: 'published' }); // a new release, not a way back
    set();
    const page = await request(app()).get(`/api/library/${ASSET}`);
    const pageUnmet = (page.body.readiness.gate as Array<{ id: string; met: boolean }>).filter((c) => !c.met).map((c) => c.id);
    const write = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: '4', promptId: ASSET });
    expect(page.body.readiness.ok).toBe(write.status === 200);
    if (write.status === 409) expect(ids(write.body)).toEqual(pageUnmet);
    else expect(pageUnmet).toEqual([]);
  });
});

describe('what a person is told', () => {
  it('each refusal names every unmet check in a sentence they can act on', async () => {
    // Everything wrong at once: no owner, an undeclared variable, a typed rate under the bar.
    Object.assign(asset(), { ownerName: null, contract: { ...asset().contract, variables: [] } });
    mockPatchLifecycle(ASSET, '4', { lifecycleStatus: 'published', evalPassRate: 0.5, evalSource: 'manual' });
    const res = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: '4', promptId: ASSET });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('release_refused');
    expect(ids(res.body)).toEqual(['contract_complete', 'owner', 'eval_source', 'eval_bar']);
    expect(res.body.error).toBe(
      'candidate: version 4 cannot be released: undeclared variables would render as untrusted: user_query; '
      + 'no owner: an internal or endpoint asset needs someone accountable; '
      + 'the rate was typed in, not produced by an eval run, so it cannot release this version; '
      + 'eval pass rate 50% is below the 80% bar. Nothing was written.',
    );
    for (const c of res.body.unmet as Array<{ label: string; detail?: string }>) {
      expect(c.label.length).toBeGreaterThan(0);
      expect(c.detail).toBeTruthy();
    }
  });

  it('the draft and a version that does not exist say to publish first', async () => {
    const missing = await request(app()).post('/api/iq/prompts/search/candidate').send({ version: '99' });
    expect(missing.body.error).toMatch(/version 99 does not exist; publish it first/);
  });

  it('a simulated rate outside development says it is not from the model', async () => {
    const v = publish();
    mockPatchLifecycle(PROMPT, v, { evalPassRate: 0.95, evalSource: 'simulated' });
    expect((await candidate(v)).body.error).toMatch(/comes from simulated outputs, not the model/);
  });
});

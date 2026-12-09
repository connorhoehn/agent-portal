// Ledger AU-3: the release gate refuses, over HTTP, on every write that moves
// a prompt version toward traffic — the candidate pointer, the live pointer
// (promote) and a canary experiment's PROMOTE outcome — against the real
// offline stores (the Prompt Studio, library and lifecycle fixtures), not the
// pure function and not a mock of the gate.
//
// Each case here passed (200, the version released) before the gate was wired
// into the writes; this file deliberately uses only APIs that existed then, so
// it can be run against the old code to show that.

jest.mock('../../lib/authz.js', () => ({
  requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('../../config.js', () => ({
  config: { mock: { aurora: true, agentcore: true, guardrails: true, cloudwatch: true }, region: 'us-east-1' },
}));
// canary_experiments has no offline twin; the experiment row itself is not under test.
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn(async () => []) }));

import express from 'express';
import request from '../../test-support/http.js';
import { promptPointersRouter } from '../prompt-pointers.js';
import { promptHistoryRouter } from '../prompt-history.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { mockPublishVersion } from '../../mock/canary-library.js';
import { libraryAssets } from '../../mock/prompt-library.js';
import { promptLifecycle, mockReadPointers, mockWritePointers } from '../../mock/prompt-pointers.js';

const PROMPT = 'mock-search-system-prompt';
const ASSET = 'orgiq-search-system-prompt'; // the governed library row that describes PROMPT

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/iq/prompts', promptHistoryRouter);
  a.use('/api/iq/prompts', promptPointersRouter);
  a.use(errorHandler);
  return a;
}

/** The meta row's columns, written straight into the offline store. */
function setMeta(version: string, fields: Record<string, unknown>): void {
  const rows = promptLifecycle.rows() as unknown as Array<Record<string, unknown>>;
  let row = rows.find((r) => r['promptId'] === PROMPT && r['version'] === version);
  if (!row) {
    row = { promptId: PROMPT, version, lifecycleStatus: 'published', evalPassRate: null, evalSource: null, releaseBasis: null, updatedAt: '2026-12-08T00:00:00.000Z' };
    rows.push(row);
  }
  Object.assign(row, fields);
}

/** Make the search system prompt pass every non-eval check: its contract declares the template's variable. */
function completeContract(extra: Record<string, unknown> = {}): void {
  const row = libraryAssets.rows().find((a) => a.id === ASSET)!;
  Object.assign(row, {
    contract: { ...row.contract, variables: [{ name: 'user_query', type: 'text', required: true, source: 'caller' }] },
    ...extra,
  });
}

const publish = (): string => mockPublishVersion(PROMPT)!.version.version;

// The three gated writes, each given a published version with its facts set up.
type Write = (v: string) => Promise<{ status: number; body: Record<string, unknown> }>;
const WRITES: Array<[string, Write]> = [
  ['candidate', (v) => request(app()).post('/api/iq/prompts/search/candidate').send({ version: v })],
  ['promote', async (v) => {
    // A candidate already standing (set by older code, or the operator CLI): promote is its own gate.
    mockWritePointers('search', { candidate: { promptId: PROMPT, version: v, weight: 10 } });
    return request(app()).post('/api/iq/prompts/search/promote').send({});
  }],
  ['experiment PROMOTE', (v) => request(app()).post('/api/iq/prompts/experiments/exp-au3/complete').send({
    promptId: PROMPT, versionA: 'DRAFT', versionB: v, finalAction: 'PROMOTE',
  })],
];

const savedDev = process.env['INSECURE_DEV_MODE'];
beforeEach(() => { fixtureRegistry.resetAll(); completeContract(); process.env['INSECURE_DEV_MODE'] = 'false'; });
afterAll(() => { process.env['INSECURE_DEV_MODE'] = savedDev; });

function expectRefused(res: { status: number; body: Record<string, unknown> }, check: string): void {
  expect(res.status).toBe(409);
  const unmet = (res.body['unmet'] as Array<{ id: string }> | undefined) ?? [];
  expect(unmet.map((c) => c.id)).toContain(check);
  // Nothing moved: no live pointer, and the version was not marked promoted.
  expect(mockReadPointers('search').live).toBeNull();
}

describe.each(WRITES)('%s is refused', (_name, write) => {
  it('with no eval rate recorded', async () => {
    const v = publish();
    expectRefused(await write(v), 'eval_recorded');
  });

  it('with a simulated rate, outside development', async () => {
    const v = publish();
    setMeta(v, { evalPassRate: 0.97, evalSource: 'simulated' });
    expectRefused(await write(v), 'eval_source');
  });

  it('with a manual rate of 100% typed through /meta', async () => {
    const v = publish();
    const typed = await request(app()).put(`/api/iq/prompts/meta/${PROMPT}/${v}`).send({ evalPassRate: 1 });
    expect(typed.status).toBe(200);
    expectRefused(await write(v), 'eval_source');
  });

  it('at endpoint tier with one sign-off, even on a model rate', async () => {
    completeContract({ tier: 'endpoint', signoffs: 1, contract: {
      kind: 'system', tier: 'endpoint', guardrailId: 'gr-search',
      variables: [{ name: 'user_query', type: 'text', required: true, source: 'caller' }],
    } });
    const v = publish();
    setMeta(v, { evalPassRate: 0.95, evalSource: 'model' });
    expectRefused(await write(v), 'signoffs');
  });
});

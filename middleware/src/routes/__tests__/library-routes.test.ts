// The asset library — /api/library (routes/library.ts).
//
// The provider is mocked; `lib/prompt-contract.js` is NOT, because the whole
// point of the detail route is that readiness is COMPUTED from the asset's
// current state rather than stored. Mocking the decision would leave nothing
// under test.
//
// What is pinned:
//   * the list envelope (`assets` / `facets` / `total`) and that facets
//     describe the whole catalog so a filter can be widened again,
//   * the detail envelope (`asset` / `readiness` / `related`) and every key
//     of the readiness CHECKLIST the drawer renders — "not shippable" alone
//     is not actionable, so each check has to survive,
//   * the route's central correctness claim: the ASSET's kind/tier override
//     the contract's own copy. A drifted contract tier must not let a
//     sandbox-labelled contract wave an endpoint asset through,
//   * the 404 branch.

jest.mock('../../providers/prompt-library.js', () => ({
  listAssets: jest.fn(),
  getAsset: jest.fn(),
  relatedAssets: jest.fn(),
  renameAsset: jest.fn(),
  setAssetRetired: jest.fn(),
  AssetNotFound: class AssetNotFound extends Error {},
}));
// The gate is Cedar's (ManageCanary); here it lets every request through, so what is pinned is the route's own checks.
// The real gates (for /actions below) read config; a mock config keeps the store off.
jest.mock('../../config.js', () => ({ config: { auth: { policyStoreId: undefined, cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } } }));
jest.mock('../../lib/authz.js', () => ({ requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

import express from 'express';
import { fixtureRegistry } from '../../mock/core/index.js';
import { mockPatchLifecycle } from '../../mock/prompt-pointers.js';
import request from '../../test-support/http.js';
import { libraryRouter } from '../library.js';
import { errorHandler } from '../../lib/async-handler.js';
import { listAssets, getAsset, relatedAssets, renameAsset, setAssetRetired } from '../../providers/prompt-library.js';

const listMock = listAssets as unknown as jest.Mock;
const getMock = getAsset as unknown as jest.Mock;
const relatedMock = relatedAssets as unknown as jest.Mock;
const renameMock = renameAsset as unknown as jest.Mock;
const retireMock = setAssetRetired as unknown as jest.Mock;

function asset(over: Record<string, unknown> = {}) {
  return {
    id: 'asset-1', name: 'Supervisor system prompt', description: 'routes a question',
    kind: 'agent', tier: 'endpoint', roles: ['sme'], tags: ['supervisor'],
    ownerName: 'Nora Vance', version: '3', lifecycleStatus: 'live',
    template: 'Answer {{question}} for {{role}}.',
    contract: {
      // Deliberately drifted: the contract claims sandbox, the asset says
      // endpoint. The route must judge at the ASSET's tier.
      tier: 'sandbox', kind: 'prompt', guardrailId: 'gr-1',
      variables: [{ name: 'question' }, { name: 'role' }],
    },
    evalPassRate: 0.95, usedBy: ['orgiq-supervisor'], signoffs: 2,
    updatedAt: '2026-08-20T09:00:00Z',
    ...over,
  };
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/library', libraryRouter);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  listMock.mockReset(); getMock.mockReset(); relatedMock.mockReset(); renameMock.mockReset(); retireMock.mockReset();
  relatedMock.mockResolvedValue([]);
});

describe('GET /api/library', () => {
  it('returns assets beside whole-catalog facets and a filtered total', async () => {
    listMock.mockResolvedValue({
      assets: [asset()],
      facets: { kind: { agent: 1, skill: 4 }, tier: { endpoint: 2 }, role: { sme: 3 } },
      total: 1,
    });
    const res = await request(buildApp()).get('/api/library?kind=agent');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['assets', 'facets', 'total']);
    expect(Object.keys(res.body.facets).sort()).toEqual(['kind', 'role', 'tier']);
    // The facet count exceeds the filtered result on purpose — a facet that
    // collapsed to the current filter could never widen the search again.
    expect(res.body.facets.kind.skill).toBe(4);
  });

  it('defaults every facet to "all" and the limit to 100', async () => {
    listMock.mockResolvedValue({ assets: [], facets: { kind: {}, tier: {}, role: {} }, total: 0 });
    await request(buildApp()).get('/api/library');
    expect(listMock).toHaveBeenCalledWith({ q: '', kind: 'all', tier: 'all', role: 'all', status: 'all', limit: 100 });
  });

  it('falls back to 100 on a non-numeric limit and forwards the query text', async () => {
    listMock.mockResolvedValue({ assets: [], facets: { kind: {}, tier: {}, role: {} }, total: 0 });
    await request(buildApp()).get('/api/library?limit=abc&q=guardrail&tier=internal');
    expect(listMock).toHaveBeenCalledWith({
      q: 'guardrail', kind: 'all', tier: 'internal', role: 'all', status: 'all', limit: 100,
    });
  });

  it('serves an empty catalog with empty facets rather than a 404', async () => {
    listMock.mockResolvedValue({ assets: [], facets: { kind: {}, tier: {}, role: {} }, total: 0 });
    const res = await request(buildApp()).get('/api/library');
    expect(res.status).toBe(200);
    expect(res.body.assets).toEqual([]);
    expect(res.body.total).toBe(0);
  });
});

describe('GET /api/library/:id', () => {
  // The rate and its source are read from the version's own meta row (the
  // offline `prompt-lifecycle` store), as every release write reads it (AU-3).
  const savedDev = process.env['INSECURE_DEV_MODE'];
  beforeEach(() => { fixtureRegistry.resetAll(); process.env['INSECURE_DEV_MODE'] = 'false'; });
  afterAll(() => { process.env['INSECURE_DEV_MODE'] = savedDev; });

  it('ships the asset, a computed readiness checklist, and its neighbours', async () => {
    getMock.mockResolvedValue(asset());
    mockPatchLifecycle('asset-1', '3', { evalPassRate: 0.95, evalSource: 'simulated' });
    relatedMock.mockResolvedValue([{ asset: asset({ id: 'asset-2' }), score: 0.4, reason: 'shared tag: supervisor' }]);

    const res = await request(buildApp()).get('/api/library/asset-1');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['asset', 'readiness', 'related']);
    expect(Object.keys(res.body.readiness.checks).sort()).toEqual([
      'contractComplete', 'evalPassRate', 'evalRateSource', 'evalSource', 'evaluated', 'guardrailBound', 'hasOwner', 'signoffs', 'undeclared',
    ]);
    // Every other check is met, but the 95% came from simulated outputs, so outside development it releases nothing (AU-3).
    expect(res.body.readiness.gate.filter((c: { met: boolean }) => !c.met).map((c: { id: string }) => c.id)).toEqual(['eval_source']);
    expect(res.body.readiness.checks.evalRateSource).toBe('simulated');
    expect(res.body.readiness.ok).toBe(false);
    expect(res.body.readiness.reason).toMatch(/simulated/);
    expect(res.body.readiness.checks.evalSource).toBe('simulated');
    expect(res.body.readiness.tier).toBe('endpoint');
    expect(res.body.readiness.checks).toMatchObject({
      contractComplete: true, undeclared: [], hasOwner: true,
      evaluated: true, evalPassRate: 0.95, guardrailBound: true, signoffs: 2,
    });
    // Every neighbour carries the reason it is one.
    expect(res.body.related[0].reason).toBe('shared tag: supervisor');
  });

  it('judges at the ASSET\'s tier, not the contract\'s stale copy of it', async () => {
    // An endpoint asset with no owner is NOT shippable. If the contract's
    // `tier: 'sandbox'` were honoured, the release gate would wave it through —
    // the one failure a release gate must never have.
    getMock.mockResolvedValue(asset({ ownerName: null }));
    const res = await request(buildApp()).get('/api/library/asset-1');
    expect(res.body.readiness.ok).toBe(false);
    expect(res.body.readiness.reason).toMatch(/no owner/);
    expect(res.body.readiness.tier).toBe('endpoint');
  });

  it('names an undeclared template variable rather than just failing', async () => {
    getMock.mockResolvedValue(asset({
      template: 'Answer {{question}} as {{persona}}.',
      contract: { tier: 'sandbox', kind: 'prompt', guardrailId: 'gr-1', variables: [{ name: 'question' }] },
    }));
    const res = await request(buildApp()).get('/api/library/asset-1');
    expect(res.body.readiness.ok).toBe(false);
    expect(res.body.readiness.checks.contractComplete).toBe(false);
    expect(res.body.readiness.checks.undeclared).toEqual(['persona']);
    expect(res.body.readiness.reason).toMatch(/persona/);
  });

  it('reports a missing eval baseline as unevaluated, not as a pass rate of 0', async () => {
    getMock.mockResolvedValue(asset({ evalPassRate: null }));
    const res = await request(buildApp()).get('/api/library/asset-1');
    expect(res.body.readiness.reason).toMatch(/no eval rate is recorded/);
    expect(res.body.readiness.checks.evaluated).toBe(false);
    expect(res.body.readiness.checks.evalPassRate).toBeNull();
  });

  it('404s an unknown asset without asking for neighbours', async () => {
    getMock.mockResolvedValue(null);
    const res = await request(buildApp()).get('/api/library/asset-x');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/asset not found/);
    expect(relatedMock).not.toHaveBeenCalled();
  });
});

// W-7: the write path, and the registry section the composer speaks.
describe('rename, retire and restore', () => {
  it('renames with a trimmed one-line name and answers the asset as it now stands', async () => {
    renameMock.mockResolvedValue(asset({ name: 'Router prompt' }));
    const res = await request(buildApp()).patch('/api/library/asset-1').send({ name: '  Router   prompt ' });
    expect(res.status).toBe(200);
    expect(renameMock).toHaveBeenCalledWith('asset-1', 'Router prompt');
    expect(res.body.asset.name).toBe('Router prompt');
  });

  it('refuses an empty name', async () => {
    const res = await request(buildApp()).patch('/api/library/asset-1').send({ name: ' ' });
    expect(res.status).toBe(400);
    expect(renameMock).not.toHaveBeenCalled();
  });

  it('retires and restores', async () => {
    retireMock.mockResolvedValue(asset({ lifecycleStatus: 'retired' }));
    expect((await request(buildApp()).post('/api/library/asset-1/retire')).body.asset.lifecycleStatus).toBe('retired');
    expect(retireMock).toHaveBeenLastCalledWith('asset-1', true);
    await request(buildApp()).post('/api/library/asset-1/restore');
    expect(retireMock).toHaveBeenLastCalledWith('asset-1', false);
  });
});

describe('the composer: proposal, then apply', () => {
  it('maps a short instruction to one action said in a plain line, changing nothing', async () => {
    getMock.mockResolvedValue(asset());
    const res = await request(buildApp()).post('/api/library/asset-1/actions/proposal').send({ instruction: 'rename to "Router prompt"' });
    expect(res.body.operations).toEqual([{ action: 'asset.rename', args: { name: 'Router prompt' }, line: 'Rename “Supervisor system prompt” to “Router prompt”' }]);
    expect(renameMock).not.toHaveBeenCalled();
  });

  it('says what an asset takes when the instruction is not one of them', async () => {
    getMock.mockResolvedValue(asset());
    const res = await request(buildApp()).post('/api/library/asset-1/actions/proposal').send({ instruction: 'make it better' });
    expect(res.body.operations).toEqual([]);
    expect(res.body.note).toMatch(/rename it to a new name, retire it, or restore it/);
  });

  it('will not propose retiring what is already retired', async () => {
    getMock.mockResolvedValue(asset({ lifecycleStatus: 'retired' }));
    const res = await request(buildApp()).post('/api/library/asset-1/actions/proposal').send({ instruction: 'retire' });
    expect(res.body.operations).toEqual([]);
    expect(res.body.note).toMatch(/already retired/);
  });

  it('applies through the route itself, as the person', async () => {
    getMock.mockResolvedValue(asset());
    retireMock.mockResolvedValue(asset({ lifecycleStatus: 'retired' }));
    const res = await request(buildApp()).post('/api/library/asset-1/actions/apply').send({ operations: [{ action: 'asset.retire', args: {} }] });
    expect(res.status).toBe(200);
    expect(retireMock).toHaveBeenCalledWith('asset-1', true);
    expect(res.body.applied).toMatch(/^Retire “Supervisor system prompt”/);
    expect(res.body.asset.lifecycleStatus).toBe('retired');
  });

  it('refuses an action outside the section', async () => {
    getMock.mockResolvedValue(asset());
    const res = await request(buildApp()).post('/api/library/asset-1/actions/apply').send({ operations: [{ action: 'work_item.set_status', args: {} }] });
    expect(res.status).toBe(400);
  });
});

// GET /api/library/actions (ledger CI-9): the composer's registry section, behind the mount's
// own gates as index.ts mounts them (an orgiq session; another tenant and no session are refused).
describe('GET /api/library/actions', () => {
  const { requireTenant, requireSession } = jest.requireActual('../../lib/authz.js') as typeof import('../../lib/authz.js');
  const mounted = (session: Record<string, unknown> | null) => {
    const app = express();
    app.use((req, _res, next) => {
      if (session) (req as unknown as { session: unknown }).session = { iat: 0, grants: {}, ...session };
      else (req as unknown as { sessionInvalid: boolean }).sessionInvalid = true; // a rejected credential (no demo fallback)
      next();
    });
    app.use('/api/library', requireTenant('orgiq'), requireSession('ViewLibrary'), libraryRouter);
    app.use(errorHandler);
    return app;
  };

  it('an orgiq session reads the action catalogue; another tenant and a rejected credential are refused', async () => {
    const res = await request(mounted({ sub: 'u-member', role: 'member', tenant: 'orgiq' })).get('/api/library/actions');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.actions)).toBe(true);
    expect(res.body.actions.length).toBeGreaterThan(0);
    expect((await request(mounted({ sub: 'u-asha', role: 'assessor', tenant: 'assessment' })).get('/api/library/actions')).status).toBe(403);
    expect((await request(mounted(null)).get('/api/library/actions')).status).toBe(401);
  });
});

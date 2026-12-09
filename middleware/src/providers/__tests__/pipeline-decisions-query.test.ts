// PL-2 (audit D-4 / B-6): the Decided list filters run, tenant and scope in SQL
// before the limit, so a run's page is not cut by other runs' newer decisions.
// No database runs here: these hold the statement and its parameters, and the
// live path's use of them, against a mocked Data API.

const mockFlag = { aurora: false };
jest.mock('../../config.js', () => ({
  config: { get mock() { return { aurora: mockFlag.aurora }; }, region: 'us-east-1' },
}));
jest.mock('../aurora.js', () => ({ exec: jest.fn() }));

import { exec } from '../aurora.js';
import { decisionsQuery, listDecisions, promoteRunbook, PROMOTION_STORE_UNAVAILABLE } from '../pipeline-definitions.js';
import { ALL_PIPELINES_SCOPE, NO_PIPELINES_SCOPE, type PipelinesScope } from '../../lib/pipelines-scope.js';

const auroraExec = exec as unknown as jest.Mock;
const orgiqOnly: PipelinesScope = { all: false, tenants: ['orgiq'] };

beforeEach(() => { auroraExec.mockReset(); auroraExec.mockResolvedValue([]); mockFlag.aurora = false; });

const boundNames = (sql: string) => new Set([...sql.matchAll(/(?<!:):([a-z_0-9]+)/g)].map((m) => m[1]));

describe('decisionsQuery', () => {
  it('filters run and tenant in the WHERE, before the ORDER BY and LIMIT', () => {
    const q = decisionsQuery({ scope: { all: false, tenants: ['orgiq', 'assessment'] }, runId: 'run-7', limit: 50 })!;
    expect(q.sql).toMatch(/WHERE context_tenant IN \(:t0, :t1\) AND run_id = :run_id\s+ORDER BY decided_at DESC, id DESC LIMIT 50$/);
    expect(q.parameters).toEqual([
      { name: 't0', value: { stringValue: 'orgiq' } },
      { name: 't1', value: { stringValue: 'assessment' } },
      { name: 'run_id', value: { stringValue: 'run-7' } },
    ]);
    expect(boundNames(q.sql)).toEqual(new Set(q.parameters.map((p) => p.name)));
  });

  it('the cross-tenant admin reads every tenant; with no run it reads every run', () => {
    const q = decisionsQuery({ scope: ALL_PIPELINES_SCOPE, limit: 200 })!;
    expect(q.sql).not.toMatch(/WHERE/);
    expect(q.sql).toMatch(/LIMIT 200$/);
    expect(q.parameters).toEqual([]);
  });

  it('a scope with no tenant asks nothing', () => {
    expect(decisionsQuery({ scope: NO_PIPELINES_SCOPE, runId: 'r', limit: 5 })).toBeNull();
  });

  it('the inlined limit is always a clamped integer', () => {
    expect(decisionsQuery({ scope: orgiqOnly, limit: 10_000 })!.sql).toMatch(/LIMIT 200$/);
    expect(decisionsQuery({ scope: orgiqOnly, limit: 0 })!.sql).toMatch(/LIMIT 1$/);
    expect(decisionsQuery({ scope: orgiqOnly, limit: 7.9 })!.sql).toMatch(/LIMIT 7$/);
  });
});

describe('listDecisions off the mock', () => {
  it('sends the scoped statement and maps its rows', async () => {
    auroraExec.mockResolvedValueOnce([{
      id: 'd1', approval_id: 'job:1', run_id: 'run-7', step_id: 's1', title: 'Ship', context_tenant: 'orgiq',
      decision: 'approve', note: null, decided_through: 'job', outcome: 'approved', decided_by: 'u-1', decided_at: '2026-12-08T10:00:00.000Z',
    }]);
    const out = await listDecisions({ scope: orgiqOnly, runId: 'run-7', limit: 20 });
    expect(auroraExec).toHaveBeenCalledTimes(1);
    const [sql, params] = auroraExec.mock.calls[0]!;
    expect(sql).toBe(decisionsQuery({ scope: orgiqOnly, runId: 'run-7', limit: 20 })!.sql);
    expect(params).toEqual([{ name: 't0', value: { stringValue: 'orgiq' } }, { name: 'run_id', value: { stringValue: 'run-7' } }]);
    expect(out.decisions.map((d) => d.id)).toEqual(['d1']);
    expect(out.unavailable).toEqual([]);
  });

  it('a reader with no Pipelines tenant gets nothing without a query', async () => {
    const out = await listDecisions({ scope: NO_PIPELINES_SCOPE });
    expect(auroraExec).not.toHaveBeenCalled();
    expect(out).toEqual({ decisions: [], unavailable: [] });
  });

  it('a failed read is reported as unavailable, not as an empty list', async () => {
    auroraExec.mockRejectedValueOnce(new Error('down'));
    const out = await listDecisions({ scope: orgiqOnly });
    expect(out.unavailable).toEqual([{ source: 'pipeline_decisions', error: 'down' }]);
  });
});

describe('promote off the mock (audit B-5)', () => {
  it('says plainly that promotion is not stored, instead of writing an in-process fixture', async () => {
    const out = await promoteRunbook('runbook:promo-aurora-cold-start', { sub: 'u-kofi', scope: ALL_PIPELINES_SCOPE });
    expect(out).toEqual({ ok: false, status: 503, error: PROMOTION_STORE_UNAVAILABLE });
  });
});

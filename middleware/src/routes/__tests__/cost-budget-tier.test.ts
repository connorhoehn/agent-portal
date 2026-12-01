// P-15 (AU-10): the Cost page's dollar figures follow the budget read tier, the rule the spend report
// uses to withhold dollars from members and SMEs. Below the tier the answers keep their counts and
// tokens, lose every dollar field and say why.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true }, auth: {} },
}));
// The tier rule itself is lib/budget-read-tier.ts's; here, by role.
jest.mock('../../lib/budget-read-tier.js', () => {
  const actual = jest.requireActual('../../lib/budget-read-tier.js');
  return { ...actual, canReadBudgets: jest.fn(async (s: { role: string } | null) => s != null && actual.BUDGET_READ_ROLES.includes(s.role)) };
});

import express from 'express';
import request from '../../test-support/http.js';
import { costRouter, withoutDollars } from '../cost.js';
import { errorHandler } from '../../lib/async-handler.js';
import { freezeClock, unfreezeClock } from '../../mock/core/index.js';

function app(role: string) {
  const a = express();
  a.use((req, _res, next) => { (req as unknown as { session: unknown }).session = { sub: `u-${role}`, role, tenant: 'orgiq', grants: {}, iat: 0 }; next(); });
  a.use('/api/observability/cost', costRouter);
  a.use(errorHandler);
  return a;
}

const dollarKeys = (body: unknown): string[] => {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (/Usd$|^costPerGood$/.test(k)) out.push(k); walk(x); }
  };
  walk(body);
  return out;
};

let restore: () => void;
beforeAll(() => { restore = freezeClock('2026-09-08T15:20:00.000Z'); });
afterAll(() => { restore(); unfreezeClock(); });

it('a member reads the Cost summary without any dollar figure, and is told why', async () => {
  const res = await request(app('member')).get('/api/observability/cost/summary');
  expect(res.status).toBe(200);
  expect(dollarKeys(res.body)).toEqual([]);
  expect(res.body.sections.total.invocations).toEqual(expect.any(Number));
  expect(res.body.budgetAccess).toMatchObject({ visible: false });
});

it('an sme reading one section gets it without dollars too', async () => {
  const res = await request(app('sme')).get('/api/observability/cost/total');
  expect(res.body.totalCostUsd).toBeUndefined();
  expect(res.body.budgetAccess).toMatchObject({ visible: false });
});

it('the org leader reads the dollars', async () => {
  const res = await request(app('org-leader')).get('/api/observability/cost/summary');
  expect(res.body.sections.total.totalCostUsd).toEqual(expect.any(Number));
  expect(res.body.budgetAccess).toBeUndefined();
});

it('withoutDollars drops dollar keys at any depth and keeps the rest', () => {
  expect(withoutDollars({ a: 1, totalCostUsd: 2, rows: [{ costPerGood: 1, n: 3, estCostUsd: 1 }] })).toEqual({ a: 1, rows: [{ n: 3 }] });
});

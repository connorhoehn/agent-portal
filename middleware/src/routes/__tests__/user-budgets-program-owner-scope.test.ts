// Ledger P-14 (audit AU-8): a program owner writes a personal budget only for a
// person on an initiative they own, and never for someone holding a higher role
// (org-leader, hr-admin, admin). Org-wide roles keep their reach. Through the
// real mock providers: u-mia (p-030) owns p-mobile-redesign, where u-ben
// contributes; u-theo is on none of hers; u-vera is an org leader.

jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } },
}));
jest.mock('../../lib/authz.js', () => ({
  readForRolesElseAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAction: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveSession: (req: { session?: unknown }) => req.session ?? null,
}));

import express from 'express';
import request from '../../test-support/http.js';
import { userBudgetsRouter } from '../user-budgets.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { userBudgets } from '../../mock/user-budgets.js';
import { addContribution } from '../../providers/projects.js';

function app(sub: string, role: string) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as unknown as { session: unknown }).session = { sub, role, tenant: 'orgiq' }; next(); });
  a.use('/api/user-budgets', userBudgetsRouter);
  a.use(errorHandler);
  return a;
}
const mia = () => app('u-mia', 'program-owner');
const rowFor = (userId: string) => userBudgets.rows().find((r) => r.userId === userId);

beforeEach(() => fixtureRegistry.resetAll('default'));
afterAll(() => fixtureRegistry.resetAll('default'));

describe('a program owner and personal budgets', () => {
  it('sets, replaces and removes the budget of a person on an initiative they own', async () => {
    expect((await request(mia()).put('/api/user-budgets/u-ben').send({ allocatedUsd: 12 })).status).toBe(200);
    expect((await request(mia()).put('/api/user-budgets/u-ben').send({ allocatedUsd: 15 })).status).toBe(200);
    expect(rowFor('u-ben')?.allocatedUsd).toBe(15);
    const read = await request(mia()).get('/api/user-budgets/u-ben');
    expect(read.status).toBe(200);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.body.budget).toMatchObject({ userId: 'u-ben', allocatedUsd: 15 });
    expect((await request(mia()).delete('/api/user-budgets/u-ben')).status).toBe(200);
    expect(rowFor('u-ben')).toBeUndefined();
  });

  it('is refused for a person on none of their initiatives, and nothing is written or removed', async () => {
    const put = await request(mia()).put('/api/user-budgets/u-theo').send({ allocatedUsd: 1, hardCapUsd: 1 });
    expect(put.status).toBe(403);
    expect(put.body).toMatchObject({ code: 'NOT_ON_OWNED_INITIATIVE', error: expect.stringMatching(/initiative they own/) });
    expect(rowFor('u-theo')).toBeUndefined();

    expect((await request(app('u-release', 'org-leader')).put('/api/user-budgets/u-theo').send({ allocatedUsd: 7 })).status).toBe(200);
    expect((await request(mia()).delete('/api/user-budgets/u-theo')).status).toBe(403);
    expect(rowFor('u-theo')?.allocatedUsd).toBe(7);
  });

  it('is refused for an org leader, even one on an initiative they own', async () => {
    await addContribution('p-mobile-redesign', 'p-002', 'sme');
    const put = await request(mia()).put('/api/user-budgets/u-vera').send({ allocatedUsd: 1, hardCapUsd: 1 });
    expect(put.status).toBe(403);
    expect(put.body).toMatchObject({ code: 'HIGHER_ROLE', error: expect.stringMatching(/org leader/) });
    expect(rowFor('u-vera')).toBeUndefined();

    expect((await request(app('u-release', 'org-leader')).put('/api/user-budgets/u-vera').send({ allocatedUsd: 9 })).status).toBe(200);
    expect((await request(mia()).delete('/api/user-budgets/u-vera')).body.code).toBe('HIGHER_ROLE');
    expect(rowFor('u-vera')?.allocatedUsd).toBe(9);
  });

  it('is refused for an hr-admin and an admin', async () => {
    for (const userId of ['u-rachel', 'u-operator']) {
      const res = await request(mia()).put(`/api/user-budgets/${userId}`).send({ allocatedUsd: 1 });
      expect([userId, res.status, res.body.code]).toEqual([userId, 403, 'HIGHER_ROLE']);
    }
  });
});

describe('org-wide roles keep their reach', () => {
  it.each([['u-release', 'org-leader'], ['u-rachel', 'hr-admin'], ['u-operator', 'admin']])('%s (%s) sets and removes anyone else\'s budget', async (sub, role) => {
    for (const target of ['u-theo', 'u-ben', sub === 'u-release' ? 'u-vera' : 'u-release']) {
      expect([target, (await request(app(sub, role)).put(`/api/user-budgets/${target}`).send({ allocatedUsd: 3 })).status]).toEqual([target, 200]);
      expect([target, (await request(app(sub, role)).delete(`/api/user-budgets/${target}`)).status]).toEqual([target, 200]);
    }
  });
});

// Ledger W-4 (audit WP-8, WP-13): raising a decision in the page, with its
// context, options, decider and the work item it holds up, and reopening a
// decided one with a reason.
//
// The REAL authz stack runs (the seed Cedar matrix), so RaiseDecision and
// DecideDecision are the actual role matrix; identity and the initiatives are
// mocked so each persona's relation to them is explicit. LLM Platform is owned
// by Nina (p-047) with Katya (p-042) and Caleb (p-013) contributing; Auth
// Migration is owned by Vera (p-002) with Nora (p-004) contributing.

jest.mock('../../lib/role-registry.js', () => ({ roleRegistry: () => jest.requireActual('../../test-support/seed-roles').seedRoleRegistry() }));
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn(), withTransaction: jest.fn(), fetchAvatarsById: jest.fn(async () => new Map()) }));
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '', policyStoreId: undefined, cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } },
}));
// sub -> [person, display name]
const PEOPLE: Record<string, [string | null, string]> = {
  'u-nina': ['p-047', 'Nina Rivera'],   // owns LLM Platform
  'u-katya': ['p-042', 'Katya Petrov'], // contributes to LLM Platform
  'u-caleb': ['p-013', 'Caleb Turner'], // contributes to LLM Platform
  'u-nora': ['p-004', 'Nora DaSilva'],  // contributes to Auth Migration only
  'u-guest': [null, 'Guest Reviewer'],  // an account with no person
};
jest.mock('../../providers/identity.js', () => ({
  getUser: jest.fn(async (sub: string) => {
    const hit = PEOPLE[sub];
    return hit ? { id: sub, personId: hit[0], displayName: hit[1] } : null;
  }),
}));
jest.mock('../../providers/projects.js', () => ({
  ...jest.requireActual('../../providers/projects.js'),
  getProject: jest.fn(async (id: string) => ({
    'p-llm-platform': { id, ownerId: 'p-047', ownerName: 'Nina Rivera', contributors: [{ personId: 'p-042' }, { personId: 'p-013' }] },
    'p-auth-migration': { id, ownerId: 'p-002', ownerName: 'Vera Green', contributors: [{ personId: 'p-004' }] },
  } as Record<string, unknown>)[id] ?? null),
}));


import express from 'express';
import request from '../../test-support/http.js';
import { decisionsRouter } from '../decisions.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { decisionRows, decisionEventRows } from '../../mock/decisions.js';

function appAs(sub: string, role = 'member') {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { sub, role, tenant: 'orgiq', grants: { orgiq: [role] }, iat: 0 };
    next();
  });
  app.use('/api/graph/decisions', decisionsRouter);
  app.use(errorHandler);
  return app;
}

const raise = (extra: Record<string, unknown> = {}) => ({
  initiativeId: 'p-llm-platform', statement: 'Which judge model scores the canary', state: 'waiting', source: 'manual',
  context: 'The rubric is ready; the judge is not chosen.', options: ['Keep the current judge', 'Switch to the larger judge'],
  deciderId: 'p-013', ...extra,
});

afterEach(() => { fixtureRegistry.resetAll('default'); });

describe('raising a decision in the page', () => {
  it('keeps the context, the options and the chosen decider, linked to the work item it holds up', async () => {
    const res = await request(appAs('u-katya', 'sme')).post('/api/graph/decisions').send(raise({ workItemId: 'wi-llm-e1-s2' }));
    expect(res.status).toBe(201);
    const row = decisionRows.rows().find((d) => d.id === res.body.id)!;
    expect(row).toMatchObject({ summary: 'The rubric is ready; the judge is not chosen.', workItemId: 'wi-llm-e1-s2', status: 'open' });
    expect(row.options!.map((o) => o.label)).toEqual(['Keep the current judge', 'Switch to the larger judge']);
    expect(res.body.participants.find((p: { role: string }) => p.role === 'decider').personId).toBe('p-013');
  });

  it('refuses a decider who is not on the initiative, a work item on another initiative, and one option', async () => {
    expect((await request(appAs('u-katya', 'sme')).post('/api/graph/decisions').send(raise({ deciderId: 'p-004' }))).status).toBe(400);
    expect((await request(appAs('u-katya', 'sme')).post('/api/graph/decisions').send(raise({ workItemId: 'wi-auth-ghost' }))).status).toBe(400);
    expect((await request(appAs('u-katya', 'sme')).post('/api/graph/decisions').send(raise({ options: ['Only one'] }))).status).toBe(400);
  });
});

describe('POST /api/graph/decisions/:id/reopen', () => {
  async function decided(): Promise<string> {
    const res = await request(appAs('u-nina', 'sme')).post('/api/graph/decisions')
      .send({ initiativeId: 'p-llm-platform', statement: 'Ship the canary on Fridays', state: 'resolved', source: 'manual' });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  it('the initiative\'s owner reopens a decided decision with a reason; it waits again and the history says why', async () => {
    const id = await decided();
    const res = await request(appAs('u-nina', 'sme')).post(`/api/graph/decisions/${id}/reopen`).send({ reason: 'Fridays clash with the freeze' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('open');
    const row = decisionRows.rows().find((d) => d.id === id)!;
    expect(row).toMatchObject({ status: 'open', resolution: null, decidedAt: null });
    const e = decisionEventRows.rows().filter((r) => r.decisionId === id).pop()!;
    expect(e).toMatchObject({ kind: 'reopened', rationale: 'Fridays clash with the freeze', actorName: 'Nina Rivera' });
    expect(res.body.history.some((h: { kind: string }) => h.kind === 'reopened')).toBe(true);
  });

  it('needs a reason, refuses someone who is neither its decider nor a lead, and refuses one still waiting', async () => {
    const id = await decided();
    expect((await request(appAs('u-nina', 'sme')).post(`/api/graph/decisions/${id}/reopen`).send({})).status).toBe(400);
    const notLead = await request(appAs('u-katya', 'sme')).post(`/api/graph/decisions/${id}/reopen`).send({ reason: 'x' });
    expect(notLead.status).toBe(403);
    expect(notLead.body.code).toBe('NOT_DECIDER');
    await request(appAs('u-nina', 'sme')).post(`/api/graph/decisions/${id}/reopen`).send({ reason: 'once' });
    expect((await request(appAs('u-nina', 'sme')).post(`/api/graph/decisions/${id}/reopen`).send({ reason: 'twice' })).status).toBe(409);
  });
});

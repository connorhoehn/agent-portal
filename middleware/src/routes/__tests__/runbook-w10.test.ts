// Ledger W-10 (audit WB-37): lint before filing, correct a filed proposal, withdraw and retire with a reason.
jest.mock('../../lib/role-registry.js', () => ({ roleRegistry: () => jest.requireActual('../../test-support/seed-roles').seedRoleRegistry() }));
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '', policyStoreId: undefined, cognito: null }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } },
}));
jest.mock('../../providers/identity.js', () => {
  const users = () => {
    const { USERS } = jest.requireActual('./runbook-world');
    return (Object.values(USERS) as Array<{ sub: string; role: string; tenant: string; personId: string }>)
      .map((u) => ({ id: u.sub, personId: u.personId, grants: { [u.tenant]: [u.role] } }));
  };
  return {
    getUser: jest.fn(async (sub: string) => users().find((u) => u.id === sub) ?? null),
    listUsers: jest.fn(async () => users()),
  };
});
jest.mock('../../providers/projects.js', () => ({
  getProject: jest.fn(async (id: string) => jest.requireActual('./runbook-world').PROJECTS[id] ?? null),
}));
jest.mock('../../providers/work-items.js', () => ({ getWorkItem: jest.fn(async () => null) }));
jest.mock('../../lib/social-notify.js', () => ({
  notify: jest.fn(async (ids: string[]) => ids),
  userForPerson: jest.fn(async (personId: string) => {
    const { USERS } = jest.requireActual('./runbook-world');
    return (Object.values(USERS) as Array<{ sub: string; personId: string }>).find((u) => u.personId === personId)?.sub ?? null;
  }),
}));

import express from 'express';
import request from '../../test-support/http.js';
import { captureRawBody } from '../../lib/service-auth.js';
import { createRunbooksRouter } from '../runbooks.js';
import { errorHandler } from '../../lib/async-handler.js';
import type { RunbookStore } from '../../lib/runbooks/index.js';
import { renderRunbook } from '../../lib/runbooks/index.js';
import { flakyRerunDiff } from '../../lib/runbooks/__tests__/fixtures/good.js';
import { NEW_MD, USERS, seededStore, type TestUser } from './runbook-world.js';

let store: RunbookStore;

function appAs(user: TestUser) {
  const app = express();
  app.use(express.json({ verify: captureRawBody }));
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { sub: user.sub, role: user.role, tenant: user.tenant, grants: { [user.tenant]: [user.role] }, iat: 0 };
    next();
  });
  app.use('/api/runbooks', createRunbooksRouter({ store: () => store }));
  app.use(errorHandler);
  return app;
}

beforeEach(() => { store = seededStore(); });

// A draft with no Verify entry and no Roll back: the two errors the audit's proposal was filed with.
const BROKEN_MD = renderRunbook({ ...flakyRerunDiff, title: 'Rerun a flaky test against its own diff', verify: [], rollback: [] });
const fileNew = (user: TestUser, markdown: string) =>
  request(appAs(user)).post('/api/runbooks/proposals').send({ kind: 'new', markdown, rationale: 'Nobody has written it down.' });

describe('lint before filing (W-10, WB-37)', () => {
  it('checks a draft without filing it and names the errors in plain words', async () => {
    const before = (await store.listProposals({ limit: 200 })).items.length;
    const res = await request(appAs(USERS.proposer!)).post('/api/runbooks/proposals/check').send({ kind: 'new', markdown: BROKEN_MD, rationale: 'x' });
    expect(res.status).toBe(200);
    const rules = (res.body.lint as Array<{ rule: string; severity: string; message: string }>).filter((f) => f.severity === 'error').map((f) => f.rule);
    expect(rules).toEqual(expect.arrayContaining(['R-verify']));
    expect(res.body.ok).toBe(false);
    expect((await store.listProposals({ limit: 200 })).items.length).toBe(before);
    const clean = await request(appAs(USERS.proposer!)).post('/api/runbooks/proposals/check').send({ kind: 'new', markdown: NEW_MD, rationale: 'x' });
    expect(clean.status).toBe(200);
    expect(clean.body.ok).toBe(true);
  });

  it('a person without the suggest action cannot check', async () => {
    const res = await request(appAs(USERS.assessor!)).post('/api/runbooks/proposals/check').send({ kind: 'new', markdown: NEW_MD, rationale: 'x' });
    expect(res.status).toBeGreaterThanOrEqual(401);
  });
});

describe('correcting a filed proposal (W-10, WB-37)', () => {
  it('its author replaces the text; the lint is run again and the correction is recorded with who and when', async () => {
    const filed = await fileNew(USERS.proposer!, BROKEN_MD);
    expect(filed.status).toBe(201);
    const id = filed.body.proposal.id as string;
    expect((filed.body.proposal.lint as Array<{ severity: string }>).some((f) => f.severity === 'error')).toBe(true);
    const seen = await request(appAs(USERS.proposer!)).get(`/api/runbooks/proposals/${id}`);
    expect(seen.body).toEqual(expect.objectContaining({ can_withdraw: true, can_correct: true }));
    expect((await request(appAs(USERS.leader!)).get(`/api/runbooks/proposals/${id}`)).body).toEqual(expect.objectContaining({ can_withdraw: false, can_correct: false }));
    const res = await request(appAs(USERS.proposer!)).put(`/api/runbooks/proposals/${id}`).send({ markdown: NEW_MD, rationale: 'Fixed the verify and roll back.' });
    expect(res.status).toBe(200);
    expect((res.body.proposal.lint as Array<{ severity: string }>).filter((f) => f.severity === 'error')).toEqual([]);
    expect(res.body.proposal.corrected).toEqual(expect.objectContaining({ by: expect.any(String), at: expect.any(String) }));
    const stored = await store.getProposal(id);
    expect(stored?.rationale).toBe('Fixed the verify and roll back.');
    expect(stored?.corrected?.by).toBeTruthy();
  });

  it('someone else cannot correct it, and a closed proposal cannot be corrected', async () => {
    const id = (await fileNew(USERS.proposer!, BROKEN_MD)).body.proposal.id as string;
    expect((await request(appAs(USERS.leader!)).put(`/api/runbooks/proposals/${id}`).send({ markdown: NEW_MD })).status).toBe(403);
    await request(appAs(USERS.proposer!)).post(`/api/runbooks/proposals/${id}/withdraw`).send({ note: 'Wrong runbook.' });
    expect((await request(appAs(USERS.proposer!)).put(`/api/runbooks/proposals/${id}`).send({ markdown: NEW_MD })).status).toBe(409);
  });
});

describe('withdrawing with a reason (W-10, WB-37)', () => {
  it('needs a reason, and records it with who and when', async () => {
    const id = (await fileNew(USERS.proposer!, NEW_MD)).body.proposal.id as string;
    expect((await request(appAs(USERS.proposer!)).post(`/api/runbooks/proposals/${id}/withdraw`).send({})).status).toBe(400);
    const res = await request(appAs(USERS.proposer!)).post(`/api/runbooks/proposals/${id}/withdraw`).send({ note: 'A colleague already wrote this one.' });
    expect(res.status).toBe(200);
    expect(res.body.proposal).toEqual(expect.objectContaining({ status: 'withdrawn', note: 'A colleague already wrote this one.', decided_by: expect.any(String), decided_at: expect.any(String) }));
  });
});

describe('retiring (W-10, WB-37)', () => {
  it('records who, when and why; a retired runbook is no longer given to runs', async () => {
    const res = await request(appAs(USERS.leader!)).post('/api/runbooks/rb-flaky-test-rerun-diff/retire').send({ reason: 'Superseded by the CI rerun button.' });
    expect(res.status).toBe(200);
    expect(res.body.runbook.retired).toEqual(expect.objectContaining({ reason: 'Superseded by the CI rerun button.', by: expect.any(String), at: expect.any(String) }));
    const { selectRunbooks } = await import('../../lib/runbooks/select.js');
    const rb = await store.getRunbook('rb-flaky-test-rerun-diff');
    const v = await store.getVersion('rb-flaky-test-rerun-diff', 1);
    const sel = selectRunbooks({ id: 'w-1', title: 'flaky test rerun diff', description: '', labels: [], repo: null, initiative_id: null, pinned_runbook_ids: [] } as never, [{ runbook: rb!, version: v!, health: { status: 'healthy' } } as never]);
    expect(sel.excluded).toEqual([expect.objectContaining({ runbook_id: 'rb-flaky-test-rerun-diff', reason: 'status' })]);
  });
});

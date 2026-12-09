// Ledger CO-2 (audit AG-1, AG-3): the initiative's typed record actions,
// proposed and then applied through the existing routes as the person.
//
// The REAL authz stack and the real work-item, decision and initiative routes
// run over the in-memory mock; identity is mocked so each persona's person is
// explicit. Auth Migration is owned by Vera (p-002, org-leader) with Nora
// (p-004) contributing; Theo (p-090) is a member on no initiative.

jest.mock('../../lib/role-registry.js', () => ({ roleRegistry: () => jest.requireActual('../../test-support/seed-roles').seedRoleRegistry() }));
jest.mock('../../providers/aurora.js', () => ({ exec: jest.fn(), withTransaction: jest.fn(), fetchAvatarsById: jest.fn(async () => new Map()) }));
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '', policyStoreId: undefined, cognito: null }, cognito: { portalOrigin: '' }, agentcore: { memoryId: '' }, mock: { aurora: true, agentcore: true } },
}));
const PEOPLE: Record<string, [string | null, string]> = {
  'u-vera': ['p-002', 'Vera Green'],
  'u-nora': ['p-004', 'Nora DaSilva'],
  'u-theo': ['p-090', 'Theo Chang'],
};
jest.mock('../../providers/identity.js', () => ({
  ...jest.requireActual('../../providers/identity.js'),
  getUser: jest.fn(async (sub: string) => {
    const hit = PEOPLE[sub];
    return hit ? { id: sub, personId: hit[0], displayName: hit[1] } : null;
  }),
}));

import express from 'express';
import request from '../../test-support/http.js';
import { recordActionsRouter } from '../record-actions.js';
import { errorHandler } from '../../lib/async-handler.js';
import { fixtureRegistry } from '../../mock/core/index.js';
import { decisionRows, decisionEventRows } from '../../mock/decisions.js';
import { getWorkItem, listWorkItemComments } from '../../providers/work-items.js';
import { actionCatalogue, RECORD_ACTIONS } from '../../lib/record-actions/registry.js';
import { looksLikeInstruction, mapRequest } from '../../lib/record-actions/mapper.js';

const INIT = 'p-auth-migration';
const BUG = 'wi-auth-e2-b3'; // "Logout leaves the legacy shim cookie alive": open, medium, assigned to Vera
const MOVE = 'Move the logout cookie bug to in progress and raise its priority to high';

function appAs(sub: string, role: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { session: unknown }).session = { sub, name: PEOPLE[sub]?.[1], role, tenant: 'orgiq', grants: { orgiq: [role] }, iat: 0 };
    next();
  });
  app.use('/api/graph/projects', recordActionsRouter);
  app.use(errorHandler);
  return app;
}
const vera = () => appAs('u-vera', 'org-leader');
const theo = () => appAs('u-theo', 'member');
const nora = () => appAs('u-nora', 'member'); // an assignee without the dispatch grant
const propose = (app: express.Express, instruction: string) => request(app).post(`/api/graph/projects/${INIT}/actions/proposal`).send({ instruction });
const apply = (app: express.Express, operations: unknown[]) => request(app).post(`/api/graph/projects/${INIT}/actions/apply`).send({ operations });

afterEach(() => { fixtureRegistry.resetAll('default'); });

describe('the registry', () => {
  it('names, for every action, its record, its schema, the check it reuses and the route it applies through', () => {
    expect(RECORD_ACTIONS.map((a) => a.name)).toEqual([
      'work_item.set_status', 'work_item.set_priority', 'work_item.set_title', 'work_item.set_description', 'work_item.set_labels',
      'work_item.set_assignee', 'work_item.create_story', 'work_item.create_epic', 'work_item.add_note', 'work_item.link_decision',
      'sprint.create', 'decision.raise', 'decision.decide', 'decision.reopen',
      'initiative.rename', 'initiative.close', 'initiative.reopen', 'initiative.set_owner',
    ]);
    for (const a of RECORD_ACTIONS) {
      expect(a.authority).toMatch(/\(lib\/[a-z-]+\.ts\)/);
      expect(a.route).toMatch(/^(PATCH|POST|PUT) \/api\/(graph|sprints)\b/);
    }
    expect(actionCatalogue('decision').map((a) => a.label)).toEqual(['Raise a decision', 'Decide a decision', 'Reopen a decision']);
  });

  it('W-4 (WP-21): a cancel carries its reason, and is refused without one', () => {
    const setStatus = RECORD_ACTIONS.find((a) => a.name === 'work_item.set_status')!;
    const bare = setStatus.parse({ workItemId: 'wi-1', status: 'cancelled' });
    expect(bare.ok).toBe(false);
    expect(bare.ok ? '' : bare.error).toMatch(/reason/i);
    const blank = setStatus.parse({ workItemId: 'wi-1', status: 'cancelled', cancelReason: '  ' });
    expect(blank.ok).toBe(false);
    const stray = setStatus.parse({ workItemId: 'wi-1', status: 'in_progress', cancelReason: 'why' });
    expect(stray.ok).toBe(false);
    const good = setStatus.parse({ workItemId: 'wi-1', status: 'cancelled', cancelReason: 'Opened by mistake' });
    expect(good.ok).toBe(true);
    if (!good.ok) return;
    expect(setStatus.call(good.value, 'p-1').body).toEqual({ status: 'cancelled', cancelReason: 'Opened by mistake' });
    expect(setStatus.line(good.value, {})).toMatch(/Opened by mistake/);
    expect(setStatus.schema['cancelReason']).toBeTruthy();
    // Other moves are unchanged.
    const move = setStatus.parse({ workItemId: 'wi-1', status: 'in_progress' });
    expect(move.ok && setStatus.call(move.value, 'p-1').body).toEqual({ status: 'in_progress' });
  });
});

describe('whether this person can change anything here (the composer\'s placeholder)', () => {
  it('says yes to the initiative\'s people and its owner, and no to a member on no initiative', async () => {
    const read = (app: express.Express) => request(app).get(`/api/graph/projects/${INIT}/actions`);
    expect((await read(vera())).body).toMatchObject({ canChange: true });
    expect((await read(nora())).body).toMatchObject({ canChange: true });
    const theoRead = (await read(theo())).body;
    expect(theoRead.canChange).toBe(false);
    expect(theoRead.actions.length).toBeGreaterThan(0);
  });
});

describe('the mock mapper', () => {
  it('tells an instruction from a question', () => {
    expect(looksLikeInstruction(MOVE)).toBe(true);
    expect(looksLikeInstruction('Raise a decision on the cache TTL')).toBe(true);
    expect(looksLikeInstruction('Can you rename the initiative to Auth Cutover?')).toBe(true);
    expect(looksLikeInstruction('Who knows auth best?')).toBe(false);
    expect(looksLikeInstruction('What should the team do next on this initiative?')).toBe(false);
  });
  it('maps a move and a priority raise onto the one item both clauses name', () => {
    const out = mapRequest(MOVE, { initiative: { id: INIT, name: 'Auth Migration' }, items: [
      { id: BUG, title: 'Logout leaves the legacy shim cookie alive', type: 'bug', priority: 'medium' },
      { id: 'wi-auth-e1-s3', title: 'Session cookie hardening: max-age, rotation on switch', type: 'story', priority: 'high' },
    ] });
    expect(out.operations).toEqual([
      { action: 'work_item.set_status', args: { workItemId: BUG, status: 'in_progress' } },
      { action: 'work_item.set_priority', args: { workItemId: BUG, priority: 'high' } },
    ]);
  });
});

describe('propose, then apply', () => {
  it('answers a question as a question and an unmappable instruction as advise-only, writing nothing', async () => {
    expect((await propose(vera(), 'Who knows auth best?')).body).toEqual({ kind: 'question' });
    const advise = await propose(vera(), 'Make the team happier');
    expect(advise.body.kind).toBe('advise');
    expect(advise.body.note).toMatch(/^I can't do that from here/);
  });

  it('proposes the org leader\'s change as a card and changes nothing until Apply', async () => {
    const res = await propose(vera(), MOVE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'proposal', engine: 'offline', chargeRunId: null, dropped: [] });
    expect(res.body.operations.map((o: { line: string; refusal?: string }) => [o.line, o.refusal])).toEqual([
      ['Move to In progress on bug "Logout leaves the legacy shim cookie alive"', undefined],
      ['Set priority to high on bug "Logout leaves the legacy shim cookie alive"', undefined],
    ]);
    expect(await getWorkItem(BUG)).toMatchObject({ status: 'open', priority: 'medium' });

    const applied = await apply(vera(), res.body.operations.map((o: { action: string; args: unknown }) => ({ action: o.action, args: o.args })));
    expect(applied.status).toBe(200);
    expect(applied.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
    expect(await getWorkItem(BUG)).toMatchObject({ status: 'in_progress', priority: 'high' });
    const history = (await listWorkItemComments(BUG)).comments.map((c) => c.body);
    expect(history).toContain('Vera Green moved it to In progress and set its priority to high through the agent');
  });

  it('shows a member the refusals in plain words, and Apply anyway changes nothing', async () => {
    const res = await propose(theo(), MOVE);
    expect(res.body.kind).toBe('proposal');
    for (const op of res.body.operations) expect(op.refusal).toMatch(/^Only this item's assignee, or one of its initiative's people who can dispatch work, can change it\./);
    const applied = await apply(theo(), res.body.operations.map((o: { action: string; args: unknown }) => ({ action: o.action, args: o.args })));
    expect(applied.body.results.map((r: { ok: boolean }) => r.ok)).toEqual([false, false]);
    expect(await getWorkItem(BUG)).toMatchObject({ status: 'open', priority: 'medium' });
  });

  it('raises a decision with two options, and its history says it came through the agent', async () => {
    const res = await propose(vera(), 'Raise a decision on the cache TTL with options 5 minutes or 1 hour');
    expect(res.body.operations[0]).toMatchObject({ action: 'decision.raise', line: 'Raise a decision "the cache TTL" with options "5 minutes" and "1 hour"' });
    const applied = await apply(vera(), [{ action: 'decision.raise', args: res.body.operations[0].args }]);
    expect(applied.body.results[0]).toMatchObject({ ok: true });
    const id = applied.body.results[0].recordId as string;
    expect(decisionRows.rows().find((d) => d.id === id)).toBeTruthy();
    const events = decisionEventRows.rows().filter((e) => e.decisionId === id);
    expect(JSON.stringify(events)).toMatch(/Vera Green \(through the agent\)/);
  });
});

describe('the initiative and a decision through the same registry', () => {
  it('renames the initiative for its owner, and refuses a member in plain words', async () => {
    const res = await propose(vera(), 'Rename the initiative to Auth Cutover');
    expect(res.body.operations[0]).toMatchObject({ action: 'initiative.rename', line: 'Rename the initiative "Auth Migration" to "Auth Cutover"' });
    const applied = await apply(vera(), [{ action: 'initiative.rename', args: { name: 'Auth Cutover' } }]);
    expect(applied.body.results[0]).toMatchObject({ ok: true });
    const { getProject } = await import('../../providers/projects.js');
    expect((await getProject(INIT))?.name).toBe('Auth Cutover');
    const refused = await propose(theo(), 'Rename the initiative to Something Else');
    expect(refused.body.operations[0].refusal).toBe('Only the initiative\'s people who can dispatch work can rename it.');
  });

  it('decides a raised decision with one of its options for its owner', async () => {
    const raised = await apply(vera(), [{ action: 'decision.raise', args: { statement: 'Cache TTL', options: ['5 minutes', '1 hour'] } }]);
    const id = raised.body.results[0].recordId as string;
    const option = decisionRows.rows().find((d) => d.id === id)!.options![1]!;
    const decided = await apply(vera(), [{ action: 'decision.decide', args: { decisionId: id, outcome: 'resolved', optionId: option.id } }]);
    expect(decided.body.results[0]).toMatchObject({ ok: true, line: 'Decide "Cache TTL": "1 hour"' });
    expect(decisionRows.rows().find((d) => d.id === id)!.status).toBe('resolved');
  });
});

describe('what the model invents is dropped or refused, never applied', () => {
  it('drops an unknown action, bad arguments and another initiative\'s record; refuses a field the person may not edit', async () => {
    const before = await getWorkItem('wi-auth-e1-s3');
    const applied = await apply(nora(), [
      { action: 'work_item.delete', args: { workItemId: BUG } },                               // not in the registry
      { action: 'work_item.set_status', args: { workItemId: BUG, status: 'shipped' } },         // bad argument
      { action: 'work_item.set_status', args: { workItemId: BUG, status: 'done', storyPoints: 1 } }, // a field the action does not take
      { action: 'work_item.set_status', args: { workItemId: 'wi-llm-e1-s2', status: 'done' } },  // another initiative's item
      { action: 'initiative.rename', args: { name: 'Elsewhere' }, initiativeId: 'p-llm-platform' }, // stays on this initiative
      { action: 'work_item.set_assignee', args: { workItemId: 'wi-auth-e1-s3', assigneeId: 'p-002' } }, // Nora's own item, not her field
    ]);
    expect(applied.status).toBe(200);
    expect(applied.body.dropped.map((d: { n: number; reason: string }) => [d.n, d.reason])).toEqual([
      [1, 'not something the agent can do here'],
      [2, 'status must be one of open, in_progress, in_review, done, cancelled'],
      [3, 'unknown field: storyPoints'],
      [4, 'that work item is not on this initiative (it was removed, or moved to another initiative)'],
    ]);
    const results = applied.body.results as Array<{ n: number; ok: boolean; said: string }>;
    expect(results.find((r) => r.n === 6)).toMatchObject({ ok: false, said: expect.stringMatching(/^As this item's assignee you can change its status/) });
    // Nora is not one of those who may rename the initiative either: the route refused it.
    expect(results.find((r) => r.n === 5)?.ok).toBe(false);
    expect(await getWorkItem('wi-auth-e1-s3')).toEqual(before);
    expect(await getWorkItem(BUG)).toMatchObject({ status: 'open' });
  });
});

describe('a cancel, a close and a decision reopen can be asked (CO-2 slice 2)', () => {
  const RUNBOOK = 'wi-auth-e2-s2'; // "Tenant-by-tenant cutover runbook with rollback": open
  it('the registry names every operation whose route needs a reason', () => {
    const needs = actionCatalogue().filter((a) => a.needsReason).map((a) => [a.name, a.needsReason!.field]);
    expect(needs).toEqual([['work_item.set_status', 'cancelReason'], ['decision.reopen', 'reason'], ['initiative.close', 'reason']]);
    // Every schema field that is a required "why" is one of them.
    for (const a of actionCatalogue()) {
      for (const [field, words] of Object.entries(a.schema)) {
        if (/\bwhy\b/i.test(words) && !/^optional/i.test(words) && !/without an option/.test(words)) expect(a.needsReason?.field).toBe(field);
      }
    }
  });
  it('the mapper takes the reason from the request', () => {
    const records = { initiative: { id: INIT, name: 'Auth Migration' }, items: [{ id: RUNBOOK, title: 'Tenant-by-tenant cutover runbook with rollback', type: 'story' }] };
    expect(looksLikeInstruction('Cancel the cutover runbook story, it duplicates the SSO one')).toBe(true);
    expect(mapRequest('Cancel the cutover runbook story, it duplicates the SSO one', records).operations).toEqual([
      { action: 'work_item.set_status', args: { workItemId: RUNBOOK, status: 'cancelled', cancelReason: 'it duplicates the SSO one' } },
    ]);
    expect(mapRequest('Move the cutover runbook to cancelled because the SSO epic covers it', records).operations).toEqual([
      { action: 'work_item.set_status', args: { workItemId: RUNBOOK, status: 'cancelled', cancelReason: 'the SSO epic covers it' } },
    ]);
    expect(mapRequest('Cancel the cutover runbook story', records).operations).toEqual([
      { action: 'work_item.set_status', args: { workItemId: RUNBOOK, status: 'cancelled' } },
    ]);
    expect(mapRequest('Close the initiative', records).operations).toEqual([{ action: 'initiative.close', args: {} }]);
  });
  it('the mapper reopens a decision by its topic, with or without the reason', () => {
    const records = { initiative: { id: INIT, name: 'Auth Migration' }, items: [], decisions: [{ id: 'd-ttl', topic: 'Session lifetime' }, { id: 'd-auth', topic: 'Sunset legacy auth service' }] };
    expect(looksLikeInstruction('Reopen the session lifetime decision because security wants 4 hours')).toBe(true);
    expect(mapRequest('Reopen the session lifetime decision because security wants 4 hours', records).operations).toEqual([
      { action: 'decision.reopen', args: { decisionId: 'd-ttl', reason: 'security wants 4 hours' } },
    ]);
    expect(mapRequest('Reopen the decision on the legacy auth service', records).operations).toEqual([
      { action: 'decision.reopen', args: { decisionId: 'd-auth' } },
    ]);
    expect(mapRequest('Reopen the initiative', records).operations).toEqual([{ action: 'initiative.reopen', args: {} }]);
  });
  it('a cancel with a reason is proposed and applies', async () => {
    const res = await propose(vera(), 'Cancel the cutover runbook story, it duplicates the SSO one');
    expect(res.body.kind).toBe('proposal');
    expect(res.body.operations[0]).toMatchObject({ line: 'Cancel story "Tenant-by-tenant cutover runbook with rollback": it duplicates the SSO one' });
    expect(res.body.operations[0].needsReason).toBeUndefined();
    const applied = await apply(vera(), res.body.operations.map((o: { action: string; args: unknown }) => ({ action: o.action, args: o.args })));
    expect(applied.body.results[0].ok).toBe(true);
    expect(await getWorkItem(RUNBOOK)).toMatchObject({ status: 'cancelled' });
  });
  it('a cancel without a reason asks for it on that operation, and is not applied until it has one', async () => {
    const res = await propose(vera(), 'Cancel the cutover runbook story');
    expect(res.body.kind).toBe('proposal');
    expect(res.body.dropped).toEqual([]);
    expect(res.body.operations[0]).toMatchObject({ line: 'Cancel story "Tenant-by-tenant cutover runbook with rollback"', needsReason: { field: 'cancelReason' } });
    const bare = await apply(vera(), [{ action: 'work_item.set_status', args: { workItemId: RUNBOOK, status: 'cancelled' } }]);
    expect(bare.body.results[0]).toMatchObject({ ok: false, said: expect.stringMatching(/^Say why/) });
    expect(await getWorkItem(RUNBOOK)).toMatchObject({ status: 'open' });
    const filled = await apply(vera(), [{ action: 'work_item.set_status', args: { workItemId: RUNBOOK, status: 'cancelled', cancelReason: 'Opened twice' } }]);
    expect(filled.body.results[0].ok).toBe(true);
  });
  it('closing the initiative without a reason asks for it too', async () => {
    const res = await propose(vera(), 'Close the initiative');
    expect(res.body.kind).toBe('proposal');
    expect(res.body.operations[0]).toMatchObject({ action: 'initiative.close', needsReason: { field: 'reason' } });
  });
});

describe('a proposal survives a reload (CO-2 slice 2)', () => {
  const SID = 'sess-co2-reload';
  const list = (app: express.Express, sid = SID) => request(app).get(`/api/graph/projects/${INIT}/actions/proposals?sessionId=${sid}`);
  const proposeIn = (app: express.Express, instruction: string, sid = SID) =>
    request(app).post(`/api/graph/projects/${INIT}/actions/proposal`).send({ instruction, sessionId: sid, contextLabel: 'Auth Migration' });
  const applyIt = (app: express.Express, body: Record<string, unknown>) => request(app).post(`/api/graph/projects/${INIT}/actions/apply`).send(body);
  const opsOf = (b: { operations: Array<{ action: string; args: unknown }> }) => b.operations.map((o) => ({ action: o.action, args: o.args }));

  it('a pending proposal comes back pending with its operations, for the asker only, and is not a chat message', async () => {
    const res = await proposeIn(vera(), MOVE);
    expect(res.body).toMatchObject({ kind: 'proposal', sessionId: SID, proposalId: expect.any(String) });
    const back = await list(vera());
    expect(back.status).toBe(200);
    expect(back.body.proposals).toEqual([expect.objectContaining({
      proposalId: res.body.proposalId, state: 'pending', question: MOVE, contextLabel: 'Auth Migration',
      proposal: expect.objectContaining({ kind: 'proposal', operations: expect.arrayContaining([expect.objectContaining({ action: 'work_item.set_status' })]) }),
    })]);
    expect((await list(theo())).body.proposals).toEqual([]);
    const { listEvents } = await import('../../providers/memory.js');
    expect(await listEvents(SID, 'orgiq_u-vera')).toEqual([]);
    const { listSessions } = await import('../../providers/memory.js');
    expect((await listSessions('orgiq_u-vera', { subject: `initiative:${INIT}` })).map((s) => s.sessionId)).toContain(SID);
  });

  it('an applied proposal comes back as a record of what was applied, by whom and when, and cannot be applied twice', async () => {
    const res = await proposeIn(vera(), MOVE);
    const applied = await applyIt(vera(), { operations: opsOf(res.body), proposalId: res.body.proposalId, sessionId: SID });
    expect(applied.status).toBe(200);
    const [back] = (await list(vera())).body.proposals;
    expect(back).toMatchObject({ state: 'applied', by: 'Vera Green', at: expect.any(String) });
    expect(back.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
    const again = await applyIt(vera(), { operations: opsOf(res.body), proposalId: res.body.proposalId, sessionId: SID });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already applied/);
    // Someone else cannot apply (or even find) the asker's proposal.
    expect((await applyIt(theo(), { operations: opsOf(res.body), proposalId: res.body.proposalId, sessionId: SID })).status).toBe(404);
  });

  it('a discarded proposal comes back discarded and cannot then be applied', async () => {
    const res = await proposeIn(vera(), MOVE);
    const discarded = await request(vera()).post(`/api/graph/projects/${INIT}/actions/proposals/${res.body.proposalId}/discard`).send({ sessionId: SID });
    expect(discarded.status).toBe(200);
    expect((await list(vera())).body.proposals[0]).toMatchObject({ state: 'discarded', by: 'Vera Green' });
    expect((await applyIt(vera(), { operations: opsOf(res.body), proposalId: res.body.proposalId, sessionId: SID })).status).toBe(409);
    expect(await getWorkItem(BUG)).toMatchObject({ status: 'open' });
  });
});

// CO-2 (audit AG-8): the voice proposes typed operations it already holds, through the same proposal route,
// and the card is the voice's own confirmation; nothing is written until it applies them.
describe('a typed proposal (the voice)', () => {
  const typed = (app: express.Express, operations: unknown) => request(app).post(`/api/graph/projects/${INIT}/actions/proposal`).send({ operations });
  it('checks the operations, says each one\'s line and refusal, and writes nothing', async () => {
    const res = await typed(vera(), [{ action: 'work_item.set_status', args: { workItemId: BUG, status: 'in_review' } }]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: 'proposal', engine: 'typed', chargeRunId: null, dropped: [] });
    expect(res.body.operations[0]).toMatchObject({ line: 'Move to In review on bug "Logout leaves the legacy shim cookie alive"' });
    expect(res.body.operations[0].refusal).toBeUndefined();
    expect(await getWorkItem(BUG)).toMatchObject({ status: 'open' });
    const member = await typed(theo(), [{ action: 'work_item.set_status', args: { workItemId: BUG, status: 'in_review' } }]);
    expect(member.body.operations[0].refusal).toMatch(/^Only this item's assignee/);
  });
  it('asks for the reason a cancel needs, and drops what the registry does not know', async () => {
    const res = await typed(vera(), [
      { action: 'work_item.set_status', args: { workItemId: BUG, status: 'cancelled' } },
      { action: 'work_item.delete', args: { workItemId: BUG } },
    ]);
    expect(res.body.operations).toHaveLength(1);
    expect(res.body.operations[0]).toMatchObject({ needsReason: { field: 'cancelReason' } });
    expect(res.body.dropped).toEqual([expect.objectContaining({ action: 'work_item.delete' })]);
  });
  it('refuses a body with both an instruction and operations, or neither', async () => {
    expect((await request(vera()).post(`/api/graph/projects/${INIT}/actions/proposal`).send({ instruction: 'x', operations: [] })).status).toBe(400);
    expect((await typed(vera(), [])).status).toBe(400);
  });
});

// Ledger W-16: everything a Work form made can be asked for in a short instruction, proposed as a card and
// applied through the form's own route as the person.
describe('W-16: creating by instruction', () => {
  const RECORDS = {
    initiative: { id: INIT, name: 'Auth Migration' }, today: '2026-12-07',
    items: [
      { id: 'wi-auth-e1', title: 'Cognito consolidation', type: 'epic' },
      { id: 'wi-auth-e2', title: 'Legacy SSO decommission', type: 'epic' },
      { id: BUG, title: 'Logout leaves the legacy shim cookie alive', type: 'bug' },
    ],
    decisions: [{ id: 'd-cognito-cutover', topic: 'Cutover order for legacy SSO tenants' }],
    people: [{ personId: 'p-002', name: 'Vera Green' }, { personId: 'p-004', name: 'Nora DaSilva' }],
  };
  const map = (t: string) => { expect(looksLikeInstruction(t)).toBe(true); return mapRequest(t, RECORDS).operations; };

  it('the mock maps each create\'s phrasings, the looser ones included', () => {
    expect(map('Start a sprint called Cutover wave 1 from 2026-12-07 to 2026-12-18, goal move the first three tenants'))
      .toEqual([{ action: 'sprint.create', args: { name: 'Cutover wave 1', startsOn: '2026-12-07', endsOn: '2026-12-18', goal: 'move the first three tenants' } }]);
    expect(map('kick off a new sprint Hardening for three weeks')).toEqual([{ action: 'sprint.create', args: { name: 'Hardening', startsOn: '2026-12-07', endsOn: '2026-12-27' } }]);
    expect(map('new sprint: Wave 2')).toEqual([{ action: 'sprint.create', args: { name: 'Wave 2', startsOn: '2026-12-07', endsOn: '2026-12-20' } }]);
    expect(map('Add an epic called Session hardening')).toEqual([{ action: 'work_item.create_epic', args: { title: 'Session hardening' } }]);
    expect(map('create epic: Audit logging')).toEqual([{ action: 'work_item.create_epic', args: { title: 'Audit logging' } }]);
    expect(map('Add a story to the Cognito epic for Rotate the JWKS cache')).toEqual([{ action: 'work_item.create_story', args: { epicId: 'wi-auth-e1', title: 'Rotate the JWKS cache' } }]);
    expect(map('add a story called Remember me under the legacy SSO epic')).toEqual([{ action: 'work_item.create_story', args: { epicId: 'wi-auth-e2', title: 'Remember me' } }]);
    expect(map('add a story Login audit trail')).toEqual([{ action: 'work_item.create_story', args: { title: 'Login audit trail' } }]);
    expect(map('Note on the brief of the logout cookie bug: repro needs a warm session')).toEqual([{ action: 'work_item.add_note', args: { workItemId: BUG, text: 'repro needs a warm session' } }]);
    expect(map('add a note to the shim cookie bug, saying check the edge cache too')).toEqual([{ action: 'work_item.add_note', args: { workItemId: BUG, text: 'check the edge cache too' } }]);
    expect(map('Link the cutover order decision to the logout cookie bug')).toEqual([{ action: 'work_item.link_decision', args: { workItemId: BUG, decisionId: 'd-cognito-cutover' } }]);
    expect(map('add the tenant cutover decision as context on the shim cookie bug')).toEqual([{ action: 'work_item.link_decision', args: { workItemId: BUG, decisionId: 'd-cognito-cutover' } }]);
    expect(map('Make Nora the lead')).toEqual([{ action: 'initiative.set_owner', args: { ownerId: 'p-004' } }]);
    expect(map('change the lead to Vera Green')).toEqual([{ action: 'initiative.set_owner', args: { ownerId: 'p-002' } }]);
    expect(map('hand the initiative over to Nora')).toEqual([{ action: 'initiative.set_owner', args: { ownerId: 'p-004' } }]);
    expect(map('We need to decide on the session lifetime')).toEqual([{ action: 'decision.raise', args: { statement: 'the session lifetime', options: [] } }]);
    expect(map('ask for a decision about the shim, with options delete or keep')).toEqual([{ action: 'decision.raise', args: { statement: 'the shim', options: ['delete', 'keep'] } }]);
    // What it cannot place proposes nothing rather than guessing.
    expect(map('Make Zed the lead')).toEqual([]);
    expect(map('Add a story to the payments epic for Something')).toEqual([]);
  });

  it('proposes each create as a card line, naming no record yet, and changes nothing', async () => {
    const before = (await import('../../providers/work-items.js')).getProjectWorkItems;
    const count = (await before(INIT)).length;
    const res = await propose(vera(), 'Add an epic called Session hardening');
    expect(res.body).toMatchObject({ kind: 'proposal', operations: [{ action: 'work_item.create_epic', line: 'Add epic "Session hardening"', record: { type: 'work_item', id: null, title: 'Session hardening' } }] });
    expect(res.body.operations[0].refusal).toBeUndefined();
    const lead = await propose(vera(), 'Make Nora the lead');
    expect(lead.body.operations[0]).toMatchObject({ action: 'initiative.set_owner', line: 'Make Nora DaSilva the lead of "Auth Migration"' });
    const link = await propose(vera(), 'Link the cutover order decision to the logout cookie bug');
    expect(link.body.operations[0].line).toBe('Add the decision "Cutover order for legacy SSO tenants" as context on bug "Logout leaves the legacy shim cookie alive"');
    expect((await before(INIT)).length).toBe(count);
  });

  it('refuses a member on no initiative in plain words, and Apply through the route changes nothing', async () => {
    const res = await propose(theo(), 'Add an epic called Not mine');
    expect(res.body.operations[0].refusal).toMatch(/\S/);
    const sprint = await apply(theo(), [{ action: 'sprint.create', args: { name: 'Not mine', startsOn: '2026-12-07', endsOn: '2026-12-18' } }]);
    expect(sprint.body.results[0].ok).toBe(false);
    const lead = await apply(theo(), [{ action: 'initiative.set_owner', args: { ownerId: 'p-004' } }]);
    expect(lead.body.results[0].ok).toBe(false);
    const { getProject } = await import('../../providers/projects.js');
    expect((await getProject(INIT))?.ownerId).toBe('p-002');
  });

  it('drops a lead who is not one of the initiative\'s people and a decision from another initiative', async () => {
    const res = await apply(vera(), [
      { action: 'initiative.set_owner', args: { ownerId: 'p-090' } },
      { action: 'work_item.link_decision', args: { workItemId: BUG, decisionId: 'd-nova' } },
    ]);
    expect(res.body.results).toEqual([]);
    expect(res.body.dropped.map((d: { reason: string }) => d.reason)).toEqual([
      'the person named is not one of this initiative\'s people', 'that decision is not on this initiative',
    ]);
  });

  it('applies each create through its own route as the person, and the new record is there', async () => {
    const { getProjectWorkItems } = await import('../../providers/work-items.js') as unknown as {
      getProjectWorkItems: (id: string) => Promise<Array<{ id: string; title: string; type: string; parentId: string | null }>>;
    };
    const applied = await apply(vera(), [
      { action: 'work_item.create_epic', args: { title: 'Session hardening' } },
      { action: 'work_item.create_story', args: { title: 'Login audit trail' } },
      { action: 'work_item.create_story', args: { epicId: 'wi-auth-e1', title: 'Rotate the JWKS cache' } },
      { action: 'work_item.add_note', args: { workItemId: BUG, text: 'repro needs a warm session' } },
      { action: 'work_item.link_decision', args: { workItemId: BUG, decisionId: 'd-legacy-auth' } },
      { action: 'sprint.create', args: { name: 'Cutover wave 1', startsOn: '2026-12-07', endsOn: '2026-12-18', goal: 'first three tenants' } },
      { action: 'initiative.set_owner', args: { ownerId: 'p-004' } },
    ]);
    expect(applied.body.results.map((r: { ok: boolean; said: string }) => r.said)).toEqual(Array(7).fill('Done.'));
    const [epic, story, under, , , sprint] = applied.body.results as Array<{ recordId: string }>;
    const items = await getProjectWorkItems(INIT);
    expect(items.find((i) => i.id === epic!.recordId)).toMatchObject({ type: 'epic', title: 'Session hardening', parentId: null });
    expect(items.find((i) => i.id === story!.recordId)).toMatchObject({ type: 'story', title: 'Login audit trail', parentId: null });
    expect(items.find((i) => i.id === under!.recordId)).toMatchObject({ type: 'story', parentId: 'wi-auth-e1' });
    expect(JSON.stringify(await listWorkItemComments(BUG))).toMatch(/repro needs a warm session/);
    expect(sprint!.recordId).toMatch(/\S/);
    const { getSprint } = await import('../../providers/sprints.js');
    expect(await getSprint(sprint!.recordId)).toMatchObject({ name: 'Cutover wave 1' });
    const { getProject } = await import('../../providers/projects.js');
    expect((await getProject(INIT))?.ownerId).toBe('p-004');
    expect(decisionRows.rows().find((d) => d.id === 'd-legacy-auth')!.workItemId).toBe(BUG);
  });
});

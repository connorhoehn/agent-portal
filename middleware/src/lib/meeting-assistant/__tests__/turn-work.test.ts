// Work on the turn contract (docs/milo-rebuild/REBUILD-PLAN.md phase 2 tests): the default policy's members and the shared Act's
// catalogue path, driven by a scripted Decide model (no network).
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
const grants: Record<string, Record<string, string[]>> = { ana: { orgiq: ['member'] }, bo: { orgiq: ['viewer'] }, gus: { social: ['member'] } };
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async (id: string) => (grants[id] ? { grants: grants[id] } : null)) }));
jest.mock('../../social-notify.js', () => ({ notify: jest.fn(async () => []) }));
import { decide, type DecideDeps } from '../turn/decide.js';
import { act, _resetActed, type ActDeps } from '../turn/act.js';
import type { TextToolReply, TextToolRequest } from '../../voice/openai-text.js';
import { DEFAULT_POLICY, policyForLobby, turnPolicyOf, type PolicyCall } from '../policy.js';
import { registerSocialMiloPolicy, SOCIAL_MILO_POLICY, SOCIAL_TURN_INSTRUCTIONS, unregisterSocialMiloPolicy } from '../../social/milo-policy.js';
import { catalogueTools, NOT_PERMITTED_PUBLIC, WORK_TURN_POLICY } from '../work-turn.js';
import type { TurnPolicy, TurnSentence } from '../turn/types.js';

const CALL: PolicyCall = { tenant: 'orgiq', callId: 'c1', lobby: 'orgiq:initiative:p-auth' };
let n = 0;
const said = (who: string, text: string, via: TurnSentence['via'] = 'name'): TurnSentence => ({ id: `w${++n}`, who, text, atMs: n * 1000, via });
const reply = (r: Partial<TextToolReply>): TextToolReply => ({ call: null, text: '', usage: { input: 1, output: 1 }, ms: 5, ...r });
function model(answer: (req: TextToolRequest) => Partial<TextToolReply>): DecideDeps & { requests: TextToolRequest[] } {
  const requests: TextToolRequest[] = [];
  return { requests, meter: () => {}, modelReads: async () => () => true, request: async (req) => { requests.push(req); return reply(answer(req)); } };
}
const pick = (name: string, args: object = {}) => () => ({ call: { name, arguments: JSON.stringify(args) } });

async function turn(p: TurnPolicy, s: TurnSentence, m: ReturnType<typeof model>, deps: ActDeps, call: PolicyCall = CALL) {
  const decision = await decide({ call, policy: p, sentence: s, recent: [], lastAction: null }, m);
  return { decision, done: await act({ call, policy: p, sentence: s, decision }, deps) };
}

beforeEach(() => { _resetActed(); });

describe("Work's turn contract", () => {
  it("a person's role is their grant in the call's tenant; a guest from another tenant has none", async () => {
    await expect(WORK_TURN_POLICY.roleOf(CALL, 'ana')).resolves.toBe('member');
    await expect(WORK_TURN_POLICY.roleOf(CALL, 'gus')).resolves.toBeNull();
  });

  it('the tools are the tenant catalogue as catalogue tools, writes marked, nothing a meeting never offers', () => {
    const tools = catalogueTools('orgiq', ['member']);
    expect(tools.every((t) => t.kind === 'catalogue')).toBe(true);
    expect(tools.find((t) => t.name === 'search')?.writes).toBe(false);
    expect(tools.find((t) => t.name === 'create')?.writes).toBe(true);
    expect(tools.map((t) => t.name)).not.toEqual(expect.arrayContaining(['open']));
  });

  it('answers freely, keeps a follow-up window, and refuses with the neutral line', () => {
    expect(WORK_TURN_POLICY.answersFreely(CALL, 'member')).toBe(true);
    expect(WORK_TURN_POLICY.followUpMs).toBeGreaterThan(0);
    expect(WORK_TURN_POLICY.cannotHelp(CALL, 'member')).toBe(NOT_PERMITTED_PUBLIC);
    expect(WORK_TURN_POLICY.instructions(CALL, 'member').length).toBeLessThanOrEqual(600);
  });
});

describe('the shared Act on a catalogue tool', () => {
  it('a member asks for a work-item search: that catalogue tool runs as that person, and the line names the results', async () => {
    const runCatalogue = jest.fn(async (..._a: unknown[]) => ({ line: 'Two work items match: Login timeout and Token refresh.' }));
    const m = model(pick('search', { query: 'login', type: 'work-item' }));
    const { done } = await turn(WORK_TURN_POLICY, said('ana', 'Milo, find the work items about login'), m, { runCatalogue });
    expect(runCatalogue).toHaveBeenCalledWith(CALL, 'ana', 'search', { query: 'login', type: 'work-item' }, false);
    expect(done).toMatchObject({ tool: 'search', line: 'Two work items match: Login timeout and Token refresh.', logged: false });
  });

  it('a write is handed over as a write and says nothing until its card is confirmed', async () => {
    const runCatalogue = jest.fn(async (..._a: unknown[]) => ({ line: null }));
    const m = model(pick('create', { kind: 'work-item', title: 'Fix the login timeout' }));
    const { done } = await turn(WORK_TURN_POLICY, said('ana', 'Milo, create a work item to fix the login timeout'), m, { runCatalogue });
    expect(runCatalogue.mock.calls[0]![4]).toBe(true);
    expect(done).toMatchObject({ tool: 'create', line: null });
    expect(done.action).toMatchObject({ tool: 'create', askedBy: 'ana' });
  });

  it('a tool the tenant does not give is never run: the neutral refusal', async () => {
    const runCatalogue = jest.fn(async (..._a: unknown[]) => ({ line: 'done' }));
    const m = model(pick('decide', {}));
    const social = { ...CALL, tenant: 'social', lobby: 'social:room:r1' };
    const { done } = await turn(WORK_TURN_POLICY, said('gus', 'Milo, record that we decided to ship'), m, { runCatalogue }, social);
    expect(runCatalogue).not.toHaveBeenCalled();
    expect(done).toMatchObject({ tool: 'cannot_help', line: NOT_PERMITTED_PUBLIC });
  });

  it('two colleagues talking: stay_silent, nothing run, no line', async () => {
    const runCatalogue = jest.fn(async (..._a: unknown[]) => ({ line: 'x' }));
    const m = model(pick('stay_silent'));
    const { done } = await turn(WORK_TURN_POLICY, said('ana', 'I think Milo got that wrong last week, Bo', 'name'), m, { runCatalogue });
    expect(runCatalogue).not.toHaveBeenCalled();
    expect(done).toMatchObject({ tool: 'stay_silent', line: null });
  });

  it('with no catalogue runner the tool is skipped, never said as done', async () => {
    const m = model(pick('search', { query: 'login' }));
    const { done } = await turn(WORK_TURN_POLICY, said('ana', 'Milo, search for login'), m, {});
    expect(done).toMatchObject({ tool: null, line: null, skipped: 'catalogue' });
  });
});

describe('Social on the turn contract (its own registration)', () => {
  const ROOM: PolicyCall = { tenant: 'social', callId: 'c2', lobby: 'social:room:friday' };
  afterEach(() => unregisterSocialMiloPolicy());

  it('registered for channels, direct messages and rooms; Work calls keep the default', () => {
    registerSocialMiloPolicy();
    for (const lobby of ['social:ch:general', 'social:dm:a:b', 'social:room:friday']) expect(policyForLobby(lobby).id).toBe('social');
    expect(policyForLobby('orgiq:initiative:p-auth')).toBe(DEFAULT_POLICY);
    expect(turnPolicyOf(SOCIAL_MILO_POLICY)).not.toBeNull();
    expect(turnPolicyOf(DEFAULT_POLICY)).not.toBeNull();
  });

  it("the tools are Social's catalogue: a decision cannot be recorded from a room", async () => {
    const social = turnPolicyOf(SOCIAL_MILO_POLICY)!;
    const tools = (await social.toolsFor(ROOM, { userId: 'gus', role: 'member' })).map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['search', 'message']));
    expect(tools).not.toContain('decide');
    const runCatalogue = jest.fn(async (..._a: unknown[]) => ({ line: 'done' }));
    const m = model(pick('decide', {}));
    const { done } = await turn(social, said('gus', 'Milo, record that we decided to move the party'), m, { runCatalogue }, ROOM);
    expect(m.requests[0]!.instructions).toContain(SOCIAL_TURN_INSTRUCTIONS);
    expect(runCatalogue).not.toHaveBeenCalled();
    expect(done).toMatchObject({ tool: 'cannot_help', line: NOT_PERMITTED_PUBLIC });
  });

  it('a member asks to find a conversation: the Social search runs as them', async () => {
    const social = turnPolicyOf(SOCIAL_MILO_POLICY)!;
    const runCatalogue = jest.fn(async (..._a: unknown[]) => ({ line: 'The design channel talked about launch day this morning.' }));
    const m = model(pick('search', { query: 'launch day' }));
    const { done } = await turn(social, said('gus', 'Milo, where did people talk about launch day?'), m, { runCatalogue }, ROOM);
    expect(runCatalogue).toHaveBeenCalledWith(ROOM, 'gus', 'search', { query: 'launch day' }, false);
    expect(done).toMatchObject({ tool: 'search', line: 'The design channel talked about launch day this morning.' });
  });
});

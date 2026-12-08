// Milo's server tools are a registry (server-tools.ts): a family nobody else knows registers one tool in a few lines, and the
// orchestrator runs it through the scripted session with no change to the orchestrator and nothing of the interviews tenant.
// This is the test to copy when adding a family (docs/interviews-tenant-plan.md, "Adding a Milo tool").
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: {}, cognito: {}, mock: { aurora: true }, meetingAssistant: { enabled: true, transcriptRetentionDays: 30 } } }));
jest.mock('../../../providers/identity.js', () => ({ getUser: jest.fn(async () => null) }));
jest.mock('../../social-notify.js', () => ({ notify: jest.fn(async () => []) }));
const mockApproved: string[] = [];
const mockTrace: Array<{ ev: string; f: Record<string, unknown> }> = [];
jest.mock('../trace.js', () => ({ trace: (ev: string, f: Record<string, unknown> = {}) => { mockTrace.push({ ev, f }); } }));
jest.mock('../chat.js', () => ({
  nameOf: async (id: string) => id,
  postReply: async () => ({ id: 'm' }),
  postApprovedAnswer: async (_c: string, text: string) => { mockApproved.push(text); return { id: 'a' }; },
  postPrivately: async () => true,
  postNoticeQuietly: async () => undefined,
  noticeText: (jest.requireActual('../chat.js') as typeof import('../chat.js')).noticeText,
  postAction: async () => ({ message: { id: 'x' }, created: true }),
  moveAction: async () => null,
}));

import { LineIntake } from '../intake.js';
import { MemoryAssistantStore } from '../store.js';
import { MockTranscriptSource } from '../transcript-source.js';
import { addScriptRules } from '../scripted-session.js';
import { setAssistantStore } from '../store-select.js';
import { DEFAULT_POLICY, registerMeetingAssistantPolicy } from '../policy.js';
import { VOICE_TOOLS } from '../../voice/catalogue.js';
import { registerServerTools, resetServerTools, runServerTool, serverToolPolicy, type ServerToolDef, type ServerToolFamily } from '../server-tools.js';

const CALL = 'call-standup';
const ALICE = 'u-alice', BOB = 'u-bob';
const FAMILY = 'orgiq:standup';
const AGENDA = 'Today: the release, then the on-call handover.';

// ── The whole of a new family: one tool and its registration ──────────────────────────────────────────────────────────────
const logged: Array<{ line: string; kind: string; via: string }> = [];
const READ_AGENDA: ServerToolDef<{ callId: string }> = {
  name: 'read_agenda', description: 'Read the stand-up agenda aloud.', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  says: 'Says the agenda.', mapsTo: 'server: test read_agenda', writes: false, spend: null,
  mayAsk: async (_ctx, askedBy) => (askedBy === ALICE ? true : { refusal: 'Only the host can ask for the agenda.' }),
  run: async () => ({ line: AGENDA, kind: 'agenda' }),
};
const STANDUP: ServerToolFamily<{ callId: string }> = {
  family: FAMILY, tenants: ['orgiq'], tools: [READ_AGENDA],
  context: async (call) => ({ callId: call.callId }),
  backendInstructions: () => 'Call read_agenda when someone asks for the agenda.',
  log: async (_ctx, _by, said, via) => { logged.push({ line: said.line, kind: said.kind, via }); },
};
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

let now: number;
let store: MemoryAssistantStore;
let intake: LineIntake;
let offTools: () => void;
let offPolicy: () => void;
let offRules: () => void;

beforeAll(() => {
  offTools = registerServerTools(STANDUP);
  // The family's policy spreads in the tool answers and writes no tool code of its own.
  offPolicy = registerMeetingAssistantPolicy(FAMILY, { ...DEFAULT_POLICY, id: 'standup', relaysLiveSpeech: () => false, ...serverToolPolicy(FAMILY) });
  // The scripted session's stand-in for the background agent: "the agenda" calls the tool.
  offRules = addScriptRules([{ id: 'standup-agenda', match: /\bagenda\b/i, run: () => ({ call: { name: 'read_agenda', args: {} } }) }]);
});
afterAll(() => { offRules(); offPolicy(); offTools(); });
beforeEach(() => {
  now = Date.parse('2026-11-18T09:00:00.000Z'); mockApproved.length = 0; mockTrace.length = 0; logged.length = 0; resetServerTools();
  store = new MemoryAssistantStore(); setAssistantStore(store);
  const source = new MockTranscriptSource();
  intake = new LineIntake(store, { clock: () => now, tickMs: 0, source: () => source });
  intake.start(CALL);
});
afterEach(() => { intake.dispose(); setAssistantStore(null); });

describe('a family registered in a few lines (server-tools.ts)', () => {
  it('its tool is offered to its calls and run as the turn owner runs it (turn/act.ts, via `model`), logged by the family', async () => {
    const mine = { callId: 'c1', lobby: `${FAMILY}:daily`, tenant: 'orgiq' };
    expect((await serverToolPolicy(FAMILY).sessionTools(mine)).tools.map((t) => t.name)).toEqual(['read_agenda']);
    expect(await runServerTool(mine, ALICE, 'read_agenda', {}, 'model')).toEqual({ line: AGENDA, retry: false });
    expect(logged).toEqual([{ line: AGENDA, kind: 'agenda', via: 'model' }]);
    expect(mockTrace.some((t) => t.ev === 'server.tool' && t.f['via'] === 'model' && t.f['outcome'] === 'ran')).toBe(true);
  });

  it('its refusal is the tool\'s own sentence, logged as a refusal', async () => {
    const mine = { callId: 'c1b', lobby: `${FAMILY}:daily2`, tenant: 'orgiq' };
    expect(await runServerTool(mine, BOB, 'read_agenda', {}, 'model')).toMatchObject({ line: 'Only the host can ask for the agenda.' });
    expect(logged.map((l) => l.kind)).toEqual(['refusal']);
  });

  it('no other family is offered it or runs it, and the runner does not assume a voice (a button or a typed request runs it the same way)', async () => {
    const other = { callId: 'c2', lobby: 'orgiq:initiative:p-1', tenant: 'orgiq' };
    expect((await serverToolPolicy(FAMILY).sessionTools(other)).tools).toEqual([]);
    expect(await runServerTool(other, ALICE, 'read_agenda', {}, 'model')).toBeNull();
    const mine = { callId: 'c3', lobby: `${FAMILY}:weekly`, tenant: 'orgiq' };
    expect(await runServerTool(mine, ALICE, 'read_agenda', {}, 'typed')).toEqual({ line: AGENDA, retry: false });
    expect(logged.map((l) => l.via)).toEqual(['typed']);
  });
});

describe('the registry guards (server-tools.ts)', () => {
  const SLOW: ServerToolDef<{ callId: string }> = {
    name: 'slow_agenda', description: 'A slow one.', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    says: 'x', mapsTo: 'server: test slow_agenda', writes: false, spend: null,
    mayAsk: async () => true, run: async () => ({ line: 'done', kind: 'agenda' }),
  };
  const SLOW_FAMILY: ServerToolFamily<{ callId: string }> = {
    ...STANDUP, family: 'orgiq:slowfam', tools: [SLOW],
  };

  it('a call of another tenant naming this family\'s lobby runs nothing and is told nothing', async () => {
    const off = registerServerTools(SLOW_FAMILY);
    try {
      const foreign = { callId: 'c9', lobby: `${FAMILY}:weekly`, tenant: 'access' };
      expect(await runServerTool(foreign, ALICE, 'read_agenda', {}, 'model')).toBeNull();
      expect((await serverToolPolicy(FAMILY).sessionTools(foreign)).tools).toEqual([]);
    } finally { off(); }
  });

  it('a tool\'s phrase is a whole request in its own family\'s calls only: the detector need not wait for more words', async () => {
    const PHRASED: ServerToolDef<{ callId: string }> = {
      name: 'phrased_agenda', description: 'Read it.', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      says: 'x', mapsTo: 'server: test phrased_agenda', writes: false, spend: null, phrase: (t) => /^read the agenda$/i.test(t.trim()),
      mayAsk: async () => true, run: async () => ({ line: 'done', kind: 'agenda' }),
    };
    const off = registerServerTools({ ...STANDUP, family: 'orgiq:phrased', tools: [PHRASED] });
    try {
      const policy = serverToolPolicy('orgiq:phrased');
      const mine = { callId: 'c7', lobby: 'orgiq:phrased:weekly', tenant: 'orgiq' };
      expect(await policy.wholeRequest!(mine, 'read the agenda')).toBe(true);
      expect(await policy.wholeRequest!(mine, 'read the agenda and then the minutes')).toBe(false);
      expect(await policy.wholeRequest!({ ...mine, lobby: 'orgiq:initiative:p-1' }, 'read the agenda')).toBe(false);
    } finally { off(); }
  });

  it('refuses a tool named like a browser voice tool, and a tool with both a phrase and writes', () => {
    const clash = { ...READ_AGENDA, name: VOICE_TOOLS[0]!.name };
    expect(() => registerServerTools({ ...STANDUP, family: 'orgiq:clash', tools: [clash] })).toThrow(/voice tool/);
    const both = { ...READ_AGENDA, name: 'both_ways', writes: true, phrase: async () => false };
    expect(() => registerServerTools({ ...STANDUP, family: 'orgiq:both', tools: [both] })).toThrow(/phrase/);
  });

  it('a repeat is not used up by a run that failed', async () => {
    let n = 0;
    const flaky: ServerToolDef<{ callId: string }> = { ...READ_AGENDA, name: 'flaky_agenda', repeatWindowMs: 60_000, run: async () => { n += 1; return n === 1 ? null : { line: AGENDA, kind: 'agenda' }; } };
    const off = registerServerTools({ ...STANDUP, family: 'orgiq:flaky', tools: [flaky] });
    try {
      const call = { callId: 'c7', lobby: 'orgiq:flaky:w', tenant: 'orgiq' };
      expect(await runServerTool(call, ALICE, 'flaky_agenda', {}, 'model')).toBeNull();
      expect(await runServerTool(call, ALICE, 'flaky_agenda', {}, 'model')).toEqual({ line: AGENDA, retry: false });
      expect(await runServerTool(call, ALICE, 'flaky_agenda', {}, 'model')).toBeNull(); // now the window holds
    } finally { off(); }
  });

  it('the window holds one request heard twice (the phrase and the model), never a second phrase request: a re-ask is answered', async () => {
    const twice: ServerToolDef<{ callId: string }> = { ...READ_AGENDA, name: 'twice_agenda', repeatWindowMs: 60_000, run: async () => ({ line: AGENDA, kind: 'agenda' }) };
    const off = registerServerTools({ ...STANDUP, family: 'orgiq:twice', tools: [twice] });
    try {
      const call = { callId: 'c8', lobby: 'orgiq:twice:w', tenant: 'orgiq' };
      expect(await runServerTool(call, ALICE, 'twice_agenda', {}, 'phrase')).toEqual({ line: AGENDA, retry: false });
      expect(await runServerTool(call, ALICE, 'twice_agenda', {}, 'model')).toBeNull(); // the same request, heard by the model too
      expect(await runServerTool(call, ALICE, 'twice_agenda', {}, 'phrase')).toEqual({ line: AGENDA, retry: false }); // asked again
      expect(await runServerTool(call, ALICE, 'twice_agenda', {}, 'model')).toBeNull();
    } finally { off(); }
  });

  it('a caller that hears each request once (hands-free: one verdict per sentence) is never held by the window', async () => {
    const once: ServerToolDef<{ callId: string }> = { ...READ_AGENDA, name: 'once_agenda', repeatWindowMs: 60_000, run: async () => ({ line: AGENDA, kind: 'agenda' }) };
    const off = registerServerTools({ ...STANDUP, family: 'orgiq:once', tools: [once] });
    try {
      const call = { callId: 'c9', lobby: 'orgiq:once:w', tenant: 'orgiq' };
      expect(await runServerTool(call, ALICE, 'once_agenda', {}, 'model')).toEqual({ line: AGENDA, retry: false });
      expect(await runServerTool(call, ALICE, 'once_agenda', {}, 'phrase', { heardOnce: true })).toEqual({ line: AGENDA, retry: false });
      expect(await runServerTool(call, ALICE, 'once_agenda', {}, 'model')).toBeNull(); // the run is recorded: the model's call after it is held
    } finally { off(); }
  });
});

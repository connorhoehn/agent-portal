// Row C-8's room tools on the turn contract (milo-turn.ts): an interviewer asks Milo to switch the pad's language, run the pad, move
// to the next question or write on the board, through the real Decide and Act with a scripted model (no live spend). Who may ask
// (the panel, never the candidate), what each one changes, and that the board never gets the answer key (the probe's check).
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true, cloudwatch: true, guardrails: true, agentcore: true } } }));
import * as Y from 'yjs';
import { turnPolicyOf } from '../../meeting-assistant/policy.js';
import { act, _resetActed } from '../../meeting-assistant/turn/act.js';
import { decide } from '../../meeting-assistant/turn/decide.js';
import type { TurnPolicy, TurnSentence } from '../../meeting-assistant/turn/types.js';
import type { TextToolReply } from '../../voice/openai-text.js';
import { answerKeyText, candidateQuestion } from '../answer-key.js';
import { INTERVIEWS_MILO_POLICY, setInterviewConsentSource } from '../milo-policy.js';
import { MemoryMiloSettingsStore } from '../milo-settings.js';
import { INTERVIEWERS_ONLY, interviewCall, NO_PAD, NO_WHITEBOARD, resetMiloTools, runMiloTool, setMiloToolDeps } from '../milo-tools/index.js';
import { BOARD_NOTE_ADDED, BOARD_NOTE_REFUSED, indexAfter, liveElements, MILO_NOTE_FILL } from '../milo-tools/board-write.js';
import { NO_MORE_QUESTIONS } from '../milo-tools/next-question.js';
import { padLanguageSame, padLanguageSet } from '../milo-tools/pad-language.js';
import { RUN_EMPTY, RUN_LIMIT, RUN_STARTED } from '../milo-tools/pad-run.js';
import { resetPendingPadWrites } from '../milo-tools/pad-request.js';
import type { MiloDocEdit } from '../pad/milo-doc.js';
import type { MiloPadPlan, MiloPadWriteResult } from '../pad/milo-writer.js';
import type { RunBody, StartOutcome } from '../runs/service.js';
import type { RunPerson, RunRecord } from '../runs/store.js';
import { MemorySaidStore, setSaidStore, setSpeakDeps } from '../speak/index.js';
import type { Interview, KitQuestion, PadLanguage, RoundSurface } from '../types.js';

const IV = 'iv-room';
const LEAD = 'u-hugo';
const PANEL = 'u-wen';
const GUEST = 'guest:inv-mateo';
const T0 = Date.parse('2026-12-08T15:00:00Z');
const SOLUTION = 'seen = {}\nfor i, n in enumerate(nums):\n    if target - n in seen: return [seen[target - n], i]\n    seen[n] = i';
const TWO_SUM: KitQuestion = {
  id: 'q-twosum', competencyId: 'problem-solving', roundType: 'technical', followUps: [], referenceSolution: SOLUTION,
  prompt: 'Given an array of integers and a target, return the indices of the two numbers that add up to the target.',
};
const MERGE: KitQuestion = { id: 'q-merge', competencyId: 'problem-solving', roundType: 'technical', followUps: [], prompt: 'Merge two sorted lists into one sorted list.' };
const FEED: KitQuestion = {
  id: 'q-feed', competencyId: 'system-design', roundType: 'technical', followUps: [], prompt: 'Design a news feed for a social app.',
  designQuestions: [{ text: 'How do timelines stay fresh?', answer: 'Fan-out on read for the celebrity tier, merged at request time.' }],
};

const policy = turnPolicyOf(INTERVIEWS_MILO_POLICY) as TurnPolicy;
const call = interviewCall(IV);
let interview: Interview;
let pad: { text: string; language: PadLanguage };
let surface: RoundSurface | null;
let said: MemorySaidStore;
let questions: KitQuestion[];
let runs: Array<{ by: RunPerson; body: RunBody }>;
let runOutcome: StartOutcome['kind'];
let board: Y.Doc;
let n = 0;

const write = async (_id: string, plan: MiloPadPlan): Promise<MiloPadWriteResult> => {
  await plan({ ...pad });
  return { ok: false, code: 'nothing' };
};

beforeEach(() => {
  n += 1000; surface = 'pad'; runs = []; runOutcome = 'created'; questions = [TWO_SUM, MERGE];
  interview = {
    id: IV, leadId: LEAD, panelIds: [PANEL], state: 'live', type: 'technical', callId: 'call-room', minutes: 60, scheduledAt: new Date(T0 - 600_000).toISOString(),
    questionIds: ['q-twosum', 'q-merge'], applicationId: 'app-x',
  } as unknown as Interview;
  pad = { text: 'def two_sum(nums, target):\n    pass\n', language: 'python' };
  board = new Y.Doc();
  said = new MemorySaidStore(); setSaidStore(said);
  resetMiloTools(); resetPendingPadWrites(); _resetActed();
  setInterviewConsentSource(async () => ({ transcription: true, milo: true }));
  let id = 0;
  setSpeakDeps({ callOf: async () => 'call-room', miloJoinedAt: async () => T0 - 600_000, now: () => T0, newId: () => `said-${n}-${++id}` });
  const settings = new MemoryMiloSettingsStore();
  setMiloToolDeps({
    interview: async (i) => (i === IV ? interview : null),
    guestOf: async (u) => u === GUEST,
    settings: (i) => settings.get(i),
    questions: async () => questions.map(candidateQuestion),
    roundQuestions: async () => questions.map(candidateQuestion),
    answerKey: async () => answerKeyText(questions),
    surface: async () => surface,
    write,
    said: (i) => said.list(i),
    setPadLanguage: async (_i, language) => { if (pad.language === language) return 'same'; pad.language = language; return 'set'; },
    startRun: async (_i, by, body) => {
      runs.push({ by, body });
      return runOutcome === 'limit' ? { kind: 'limit' } : { kind: 'created', run: { runId: body.runId } as unknown as RunRecord };
    },
    editBoard: async (_i, edit: MiloDocEdit) => {
      let changed = false;
      board.transact(() => { changed = edit(board); });
      return changed ? { ok: true } : { ok: false, code: 'nothing' };
    },
    personName: async () => null,
    now: () => T0,
  });
});
afterAll(() => { setMiloToolDeps(null); setSaidStore(null); setSpeakDeps(null); setInterviewConsentSource(null); });

/** One sentence through Decide (the scripted model calls `tool`) and Act, and the line the tenant logs when the tool did not. */
async function turn(who: string, text: string, tool: string, args: Record<string, unknown> = {}) {
  const sentence: TurnSentence = { id: `s-${++n}`, who, text, atMs: T0, via: 'name' };
  const reply: TextToolReply = { call: { name: tool, arguments: JSON.stringify(args) }, text: '', usage: null, ms: 1 };
  const decision = await decide({ call, policy, sentence, recent: [], lastAction: null }, { request: async () => reply, modelReads: async () => () => true });
  const out = await act({ call, policy, sentence, decision });
  if (out.line && !out.logged) await policy.logSpoken(call, { text: out.line, askedBy: who, tool: out.tool!, sentenceId: sentence.id });
  return { out, offered: decision.kind === 'none' ? [] : [...decision.offered] };
}

describe('the pad language', () => {
  it('the lead switches the pad to Swift; asked again, Milo says it already is', async () => {
    const t = await turn(LEAD, 'Milo, switch the pad to Swift.', 'pad_set_language', { language: 'swift' });
    expect(t.out).toMatchObject({ tool: 'pad_set_language', line: padLanguageSet('swift'), logged: true });
    expect(pad.language).toBe('swift');
    expect((await turn(PANEL, 'Milo, make it Swift.', 'pad_set_language', { language: 'swift' })).out.line).toBe(padLanguageSame('swift'));
    expect((await said.list(IV)).map((r) => r.source)).toEqual(['language', 'language']);
  });

  it('the candidate is never offered it, and asking anyway is refused in a fixed sentence', async () => {
    const t = await turn(GUEST, 'Milo, switch the pad to Go.', 'pad_set_language', { language: 'go' });
    expect(t.offered).not.toContain('pad_set_language');
    expect(t.out.tool).toBe('cannot_help');
    expect(await runMiloTool(IV, GUEST, 'pad_set_language', { language: 'go' })).toBe(INTERVIEWERS_ONLY);
    expect(pad.language).toBe('python');
  });
});

describe('running the pad', () => {
  it('a panel member has Milo run it: the pad as it is, as one file for its language, started as the asker', async () => {
    const t = await turn(PANEL, 'Milo, run the code.', 'pad_run');
    expect(t.out).toMatchObject({ tool: 'pad_run', line: RUN_STARTED });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.by).toEqual({ id: PANEL, name: 'Milo', side: 'panel' });
    expect(runs[0]!.body).toMatchObject({ language: 'python', entrypoint: 'main.py', files: [{ path: 'main.py', content: pad.text }], stdin: null });
    expect(runs[0]!.body.runId).toMatch(/^milo-[A-Za-z0-9_-]{8,}$/);
  });

  it('an empty pad is not run; the run limit is said plainly; the candidate cannot run it through Milo', async () => {
    pad.text = '  \n';
    expect((await turn(LEAD, 'Milo, run it.', 'pad_run')).out.line).toBe(RUN_EMPTY);
    pad.text = 'print(1)\n'; runOutcome = 'limit';
    expect((await turn(LEAD, 'Milo, run it again.', 'pad_run')).out.line).toBe(RUN_LIMIT);
    expect(await runMiloTool(IV, GUEST, 'pad_run', {})).toBe(INTERVIEWERS_ONLY);
    expect(runs).toHaveLength(1);
  });

  it('a whiteboard round has no pad: neither pad tool is offered, and running one says so', async () => {
    surface = 'board';
    const t = await turn(LEAD, 'Milo, run it.', 'pad_run');
    expect(t.offered).not.toContain('pad_run');
    expect(t.offered).not.toContain('pad_set_language');
    expect(await runMiloTool(IV, LEAD, 'pad_run', {})).toBe(NO_PAD);
  });
});

describe('the next question', () => {
  it('none asked yet: the first; then the one after the last Milo asked, logged as a kit question; then the end of the list', async () => {
    const first = await turn(LEAD, 'Milo, ask the first question.', 'next_question');
    expect(first.out).toMatchObject({ tool: 'next_question', line: TWO_SUM.prompt, logged: true });
    const second = await turn(PANEL, 'Milo, next question please.', 'next_question');
    expect(second.out.line).toBe(MERGE.prompt);
    expect((await said.list(IV)).map((r) => [r.kind, r.source, r.questionId, r.askedBy])).toEqual([
      ['question', 'kit', 'q-twosum', LEAD], ['question', 'kit', 'q-merge', PANEL],
    ]);
    expect((await turn(LEAD, 'Milo, next one.', 'next_question')).out.line).toBe(NO_MORE_QUESTIONS);
  });

  it('the candidate cannot move the round on', async () => {
    const t = await turn(GUEST, 'Milo, next question.', 'next_question');
    expect(t.offered).not.toContain('next_question');
    expect(await runMiloTool(IV, GUEST, 'next_question', {})).toBe(INTERVIEWERS_ONLY);
    expect((await said.list(IV)).filter((r) => r.kind === 'question')).toEqual([]);
  });
});

describe('writing on the board', () => {
  beforeEach(() => { surface = 'board'; questions = [FEED]; });

  it('the lead has Milo put a note on the board: one sticky from Milo, right of the design, after every index', async () => {
    const elements = new Y.Map<unknown>();
    board.getMap('excalidraw').set('elements', elements);
    const drawn = new Y.Map<unknown>();
    for (const [k, v] of Object.entries({ id: 'r1', type: 'rectangle', x: 100, y: 40, width: 300, height: 80, index: 'a5' })) drawn.set(k, v);
    elements.set('r1', drawn);
    const t = await turn(LEAD, 'Milo, write "cache the timeline" on the board.', 'board_write', { text: 'cache the timeline' });
    expect(t.out).toMatchObject({ tool: 'board_write', line: BOARD_NOTE_ADDED, logged: true });
    const live = liveElements(board);
    const note = live.find((e) => e['type'] === 'rectangle' && e['id'] !== 'r1')!;
    const text = live.find((e) => e['type'] === 'text')!;
    expect(note).toMatchObject({ x: 460, y: 40, backgroundColor: MILO_NOTE_FILL });
    expect(text).toMatchObject({ text: 'cache the timeline', containerId: note['id'] });
    expect(String(note['index']) > 'a5' && String(text['index']) > String(note['index'])).toBe(true);
    expect((await said.list(IV)).map((r) => r.source)).toEqual(['board']);
  });

  it('never the answer key: words of a design answer the candidate has not seen are refused and nothing is drawn', async () => {
    const t = await turn(PANEL, 'Milo, write the answer on the board.', 'board_write', { text: 'Fan-out on read for the celebrity tier' });
    expect(t.out.line).toBe(BOARD_NOTE_REFUSED);
    expect(liveElements(board)).toEqual([]);
  });

  it('the candidate cannot write through Milo; a pad round has no board', async () => {
    expect((await turn(GUEST, 'Milo, write hello on the board.', 'board_write', { text: 'hello' })).offered).not.toContain('board_write');
    expect(await runMiloTool(IV, GUEST, 'board_write', { text: 'hello' })).toBe(INTERVIEWERS_ONLY);
    surface = 'pad';
    expect(await runMiloTool(IV, LEAD, 'board_write', { text: 'hello' })).toBe(NO_WHITEBOARD);
    expect(liveElements(board)).toEqual([]);
  });

  it('an index after every one: an empty board starts at a0', () => {
    expect(indexAfter([])).toBe('a0');
    expect(indexAfter([{ index: 'a1' }, { index: 'b0z' }])).toBe('b0zV');
  });
});

describe('the reference solution stays off the candidate side', () => {
  it('the pad tools never hand on the reference solution: the questions the tools see carry none', async () => {
    expect(candidateQuestion(TWO_SUM)).not.toHaveProperty('referenceSolution');
    expect(answerKeyText([TWO_SUM])).toContain('    seen[n] = i');
  });
});

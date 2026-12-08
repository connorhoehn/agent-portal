// Row C-8: the recap reads the work left at the end (the pad, the newest runs, the board as text) and may cite it.
jest.mock('../../../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));
import { scriptedRecap, WORK_TEXT } from '../model.js';
import { parseRecapAnswer } from '../parse.js';
import { recapUserText, type RecapInput, type WorkSource } from '../prompt.js';
import { recapBody } from '../service.js';
import { runText, workSources } from '../work.js';
import type { Opening } from '../../types.js';

const PAD = 'def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i';
const run = (stdout: string, exitCode = 0) => ({
  entrypoint: 'main.py', language: 'python' as const, stdin: null,
  result: { status: 'succeeded' as const, exitCode, compileOutput: '', stdout, stderr: '', truncated: { stdout: false, stderr: false }, timeMs: 12, peakMemoryMb: null, backend: 'mock', runtimeVersion: '3.12' },
});
const opening = {
  kit: {
    competencies: [{ id: 'problem-solving', name: 'Problem solving', lookFor: 'x', anchors: { 1: 'a', 2: 'b', 3: 'c', 4: 'd' } }],
    questions: [{ id: 'q1', prompt: 'Find two numbers that add up to a target.', followUps: [], competencyId: 'problem-solving', roundType: 'technical' }],
    rounds: [],
  },
} as unknown as Opening;
const ref = { interview: { questionIds: ['q1'] }, opening };

describe('workSources', () => {
  it('gives the pad, the newest finished runs numbered as the room numbers them, and leaves out empty pieces', () => {
    const runs = [run('first'), { ...run('x'), result: null }, run('[0, 1]'), run('[1, 2]'), run('[2, 3]')];
    const out = workSources({ pad: { text: PAD, language: 'python' }, runs, board: null }, ref);
    expect(out.map((w) => [w.id, w.label, w.competencyId])).toEqual([
      ['pad', 'Final pad (Python)', 'problem-solving'],
      ['run-3', 'Run 3', 'problem-solving'], ['run-4', 'Run 4', 'problem-solving'], ['run-5', 'Run 5', 'problem-solving'],
    ]);
    expect(workSources({ pad: { text: '  ', language: null }, runs: [], board: null }, ref)).toEqual([]);
  });

  it('says what was run, how it ended and what it printed', () => {
    expect(runText(run('[0, 1]'))).toBe('Ran main.py (Python). Exit code 0.\nOutput:\n[0, 1]');
  });
});

describe('the recap on the work', () => {
  const work: WorkSource[] = [
    { id: 'pad', kind: 'pad', label: 'Final pad (Python)', text: PAD, competencyId: 'problem-solving' },
    { id: 'run-1', kind: 'run', label: 'Run 1', text: 'Ran main.py (Python). Exit code 0.\nOutput:\n[0, 1]', competencyId: 'problem-solving' },
  ];
  const input: RecapInput = {
    competencies: opening.kit.competencies,
    questions: [{ text: 'Find two numbers that add up to a target.', competencyId: 'problem-solving', how: 'chosen' }],
    lines: [
      { seq: 1, side: 'panel', text: 'Find two numbers that add up to a target.' },
      { seq: 2, side: 'candidate', text: 'I would keep a dictionary of the numbers seen so far and look up the complement.' },
    ],
    work,
  };
  const ctx = { competencyIds: ['problem-solving'], lines: input.lines, work };

  it('puts the work in the request as fenced data with its id', () => {
    const text = recapUserText(input);
    expect(text).toContain('Work at the end of the interview:');
    expect(text).toMatch(/id="run-1"/);
    expect(recapUserText({ ...input, work: [] })).not.toContain('Work at the end');
  });

  it('keeps a statement whose quote is in the piece it cites, and drops one that is not or that says more than the piece', () => {
    const raw = JSON.stringify({ competencies: [{ id: 'problem-solving', evidence: [
      { text: 'The final pad enumerates nums.', source: 'pad', quote: 'for i, n in enumerate(nums):' },
      { text: 'The run printed this.', source: 'run-1', quote: 'seen = {}' },
      { text: 'The final pad uses a heap.', source: 'pad', quote: 'seen = {}' },
      { text: 'The final pad holds this code.', source: 'nowhere', quote: 'seen = {}' },
    ] }], notCovered: [] });
    const out = parseRecapAnswer(raw, ctx);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.recap.competencies[0]!.evidence).toEqual([
      { text: 'The final pad enumerates nums.', seq: 0, quote: 'for i, n in enumerate(nums):', work: { id: 'pad', kind: 'pad', label: 'Final pad (Python)' } },
    ]);
    expect(out.droppedClaims).toBe(3);
  });

  it('still rejects a whole recap when a statement on the work judges', () => {
    const raw = JSON.stringify({ competencies: [{ id: 'problem-solving', evidence: [
      { text: 'The final pad shows an excellent solution.', source: 'pad', quote: 'seen = {}' },
    ] }], notCovered: [] });
    expect(parseRecapAnswer(raw, ctx)).toEqual({ ok: false, code: 'judges' });
  });

  it('the scripted stand-in cites the pad and the newest run beside the answer, and its answer parses', () => {
    const answer = scriptedRecap(input);
    const ev = answer.competencies[0]!.evidence;
    expect(ev.map((e) => e.source ?? e.seq)).toEqual([2, 'pad', 'run-1']);
    expect(ev[1]!.text).toBe(WORK_TEXT.pad);
    expect(ev[2]!.quote).toBe('[0, 1]');
    const parsed = parseRecapAnswer(JSON.stringify(answer), ctx);
    expect(parsed.ok && parsed.recap.competencies[0]!.evidence.length).toBe(3);
    if (!parsed.ok) return;
    const body = recapBody({
      interviewId: 'i1', state: 'ready', content: parsed.recap, writtenAt: '2026-12-08T10:00:00.000Z', modelId: 'scripted-recap', promptVersion: 'p', attempts: 1, droppedCodes: [], droppedClaims: 0,
    }, opening);
    expect(body.competencies[0]!.evidence.map((e) => e.source)).toEqual([
      { kind: 'transcript', seq: 2, quote: 'I would keep a dictionary of the numbers seen so far and look up the complement.' },
      { kind: 'pad', label: 'Final pad (Python)', quote: 'for i, n in enumerate(nums):' },
      { kind: 'run', label: 'Run 1', quote: '[0, 1]' },
    ]);
  });
});

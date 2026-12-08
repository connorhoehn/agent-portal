// The work left at the end of an interview, as the recap reads it (row C-8): the code pad's final snapshot, the newest
// finished code runs and the whiteboard as text. Each piece gets an id a recap statement cites in place of a line number,
// and a label the screen shows beside the quote.
//
// `workSources` is pure (the tests pin it); `readInterviewWork` reads the three stores. A piece with nothing in it is left
// out, so a behavioural round gives the recap no work at all and its prompt is unchanged.
import { runWithDbTenant } from '../../../providers/db-tenant.js';
import { boardSnapshotStore } from '../board/snapshots.js';
import { boardOutline } from '../milo-tools/board-outline.js';
import { latestPadSnapshot } from '../pad/log/index.js';
import type { RunRecord } from '../runs/store.js';
import { INTERVIEWS_TENANT, type Interview, type Opening } from '../types.js';
import { RECAP_MAX_RUNS, RECAP_MAX_WORK_CHARS, type WorkSource } from './prompt.js';

const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  python: 'Python', javascript: 'JavaScript', typescript: 'TypeScript', java: 'Java', go: 'Go', cpp: 'C++', swift: 'Swift', kotlin: 'Kotlin', ruby: 'Ruby', csharp: 'C#',
};
const languageName = (l: string | null | undefined): string | null => (l ? LANGUAGE_NAMES[l] ?? l : null);

/** What the recap is given about one finished run: what was run, how it ended and what it printed. */
export function runText(r: Pick<RunRecord, 'entrypoint' | 'language' | 'result' | 'stdin'>): string | null {
  const res = r.result;
  if (!res) return null;
  const parts = [`Ran ${r.entrypoint} (${languageName(r.language)}). Exit code ${res.exitCode ?? 'none'}.`];
  if (r.stdin?.trim()) parts.push(`Input:\n${r.stdin.trim()}`);
  if (res.compileOutput.trim()) parts.push(`Compiler output:\n${res.compileOutput.trim()}`);
  if (res.stdout.trim()) parts.push(`Output:\n${res.stdout.trim()}`);
  if (res.stderr.trim()) parts.push(`Errors:\n${res.stderr.trim()}`);
  return parts.join('\n').slice(0, RECAP_MAX_WORK_CHARS);
}

export interface InterviewWork {
  pad: { text: string; language: string | null } | null;
  /** Oldest first, as the store lists them. */
  runs: readonly Pick<RunRecord, 'entrypoint' | 'language' | 'result' | 'stdin'>[];
  /** The board's last saved scene. */
  board: ReadonlyArray<Record<string, unknown>> | null;
}

/**
 * The pieces, in a fixed order: the pad, the newest RECAP_MAX_RUNS finished runs (oldest of them first, numbered by their
 * place among all the interview's runs, as the room numbers them), then the board without the kit's own starting elements.
 * Each is filed under the competency of the round's first chosen question that works on that surface, when there is one.
 */
export function workSources(work: InterviewWork, ref: { interview: Pick<Interview, 'questionIds'>; opening: Pick<Opening, 'kit'> }): WorkSource[] {
  const bank = new Map(ref.opening.kit.questions.map((q) => [q.id, q]));
  const chosen = ref.interview.questionIds.map((id) => bank.get(id)).filter((q): q is NonNullable<typeof q> => !!q);
  const codeCompetency = chosen.find((q) => q.roundType === 'technical' && !q.board)?.competencyId ?? chosen.find((q) => q.starter)?.competencyId;
  const boardCompetency = chosen.find((q) => q.board)?.competencyId;
  const out: WorkSource[] = [];
  const padText = work.pad?.text.trim() ?? '';
  if (padText) {
    const lang = languageName(work.pad?.language);
    out.push({ id: 'pad', kind: 'pad', label: lang ? `Final pad (${lang})` : 'Final pad', text: padText.slice(0, RECAP_MAX_WORK_CHARS), ...(codeCompetency ? { competencyId: codeCompetency } : {}) });
  }
  const numbered = work.runs.map((r, i) => ({ r, n: i + 1 })).filter(({ r }) => r.result !== null).slice(-RECAP_MAX_RUNS);
  for (const { r, n } of numbered) {
    const text = runText(r);
    if (text) out.push({ id: `run-${n}`, kind: 'run', label: `Run ${n}`, text, ...(codeCompetency ? { competencyId: codeCompetency } : {}) });
  }
  if (work.board?.length) {
    const template = new Set(chosen.flatMap((q) => (q.board?.elements ?? []).map((e) => String((e as Record<string, unknown>)['id']))));
    const outline = boardOutline(work.board, { template, maxChars: RECAP_MAX_WORK_CHARS });
    if (outline?.trim()) out.push({ id: 'board', kind: 'board', label: 'Final board', text: outline.trim(), ...(boardCompetency ? { competencyId: boardCompetency } : {}) });
  }
  return out;
}

/** The interview's work as the stores hold it now. A store that cannot be read gives nothing for its piece. */
export async function readInterviewWork(interviewId: string): Promise<InterviewWork> {
  const [pad, runs, board] = await Promise.all([
    latestPadSnapshot(interviewId).catch(() => null),
    import('../runs/service.js').then((m) => runWithDbTenant(INTERVIEWS_TENANT, () => m.listRuns(interviewId))).then((rows) => [...rows].reverse()).catch(() => []),
    runWithDbTenant(INTERVIEWS_TENANT, () => boardSnapshotStore().latest(interviewId)).then((last) => {
      if (!last) return null;
      const scene: unknown = JSON.parse(last.scene);
      return Array.isArray(scene) ? (scene as Array<Record<string, unknown>>) : null;
    }).catch(() => null),
  ]);
  return { pad, runs, board };
}

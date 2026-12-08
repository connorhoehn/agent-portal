// Milo's interview tool `pad_run` (row C-8, the turn owner's only): an interviewer asks Milo to run the code ("Milo, run it"), and
// the pad as it is now (read through Milo's own seat, which writes nothing) is started through the run service exactly as the
// pad's Run button starts it: the one file named for the pad's language, the interview's queue, its run limit and the money hold.
// The run is the asker's (their id, shown as Milo); its output reaches the pad's Output panel like any run's.
import type { ServerToolDef } from '../../meeting-assistant/server-tools.js';
import type { SaidSource } from '../speak/store.js';
import { MAX_RUNS_PER_INTERVIEW } from '../runs/service.js';
import type { PadLanguage } from '../types.js';
import { deps, interviewersMayAsk, type MiloInterview } from './deps.js';

/** The file a run of the pad is, by language (portal/src/lib/interviewsPad.ts RUN_ENTRYPOINTS). */
export const RUN_ENTRYPOINTS: Readonly<Record<PadLanguage, string>> = {
  python: 'main.py', swift: 'main.swift', javascript: 'main.js', typescript: 'main.ts', java: 'Main.java', go: 'main.go', cpp: 'main.cpp',
};
export const RUN_STARTED = 'Running the pad now. The output shows under it.';
export const RUN_EMPTY = 'The pad is empty, so there is nothing to run.';
export const RUN_NOT_STARTED = "Milo couldn't start a run this time.";
export const RUN_LIMIT = `This interview has used all ${MAX_RUNS_PER_INTERVIEW} of its runs.`;
export const RUN_NO_MONEY = 'This run would cost more than this interview has left, so it was not started.';

export const PAD_RUN: ServerToolDef<MiloInterview, SaidSource> = {
  name: 'pad_run',
  description: 'Run the code on the shared pad, when an interviewer asks Milo to run it, run the code or run the tests.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  says: 'Starts a run of the pad as it is now, for the interviewer who asked; the output shows under the pad.',
  mapsTo: 'server: lib/interviews/milo-tools pad_run (the turn owner only)',
  writes: true,
  spend: null,
  offered: () => false,
  mayAsk: (interview, askedBy) => interviewersMayAsk(interview, askedBy, 'pad'),
  run: async (interview, askedBy) => {
    const d = deps();
    let seen: { text: string; language: PadLanguage } | null = null;
    await d.write(interview.id, ({ text, language }) => { seen = { text, language }; return null; }).catch(() => null);
    const pad = seen as { text: string; language: PadLanguage } | null;
    if (!pad) return { line: RUN_NOT_STARTED, kind: 'refusal' };
    if (!pad.text.trim()) return { line: RUN_EMPTY, kind: 'refusal' };
    const entrypoint = RUN_ENTRYPOINTS[pad.language];
    const out = await d.startRun(interview.id, { id: askedBy, name: 'Milo', side: 'panel' }, {
      runId: `milo-${d.newId().replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 80), language: pad.language, files: [{ path: entrypoint, content: pad.text }], entrypoint, stdin: null,
    }).catch(() => null);
    if (!out) return { line: RUN_NOT_STARTED, kind: 'refusal' };
    if (out.kind === 'limit') return { line: RUN_LIMIT, kind: 'refusal' };
    if (out.kind === 'refused') return { line: RUN_NO_MONEY, kind: 'refusal' };
    return { line: RUN_STARTED, kind: 'run' };
  },
};

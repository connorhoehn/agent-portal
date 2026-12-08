// Milo's interview tools as one server-tool family (meeting-assistant/server-tools.ts): the six tools, in the order the live session
// is offered them, and what is about the interview rather than one tool: the interview behind a call (a LIVE one), what the
// background agent is told (the round's coding questions as the thing not to solve, and the pad as the session starts), and the
// said log. Importing this module registers the family.
import { registerServerTools, registeredServerTools, type ServerToolFamily } from '../../meeting-assistant/server-tools.js';
import { interviewOfLobby } from './call.js';
import type { SaidSource } from '../speak/store.js';
import type { PadLanguage, RoundSurface } from '../types.js';
import { hasPad, interviewBackendInstructions } from './context.js';
import { deps, liveInterview, logLine, PAD_BUSY, PAD_FAILED, type MiloInterview, type Standing } from './deps.js';
import { ASK_PROBE } from './ask-probe.js';
import { INTRODUCE } from './introduce.js';
import { PAD_ADD_HELPER } from './pad-add-helper.js';
import { PAD_ADD_IMPORT } from './pad-add-import.js';
import { PAD_ADD_TESTS } from './pad-add-tests.js';
import { CONFIRM_PAD_WRITE, DECLINE_PAD_WRITE, PAD_WRITE } from './pad-request.js';
import { REPEAT_QUESTION } from './repeat-question.js';
import { BOARD_WRITE } from './board-write.js';
import { NEXT_QUESTION } from './next-question.js';
import { PAD_SET_LANGUAGE } from './pad-language.js';
import { PAD_RUN } from './pad-run.js';
import { TIME_LEFT } from './time-left.js';

/**
 * What this asker may ask for, said when Milo heard a request it could not serve (the family's `whatICanDo`), by where the round
 * is worked: the pad tools on the code pad only, a note on the whiteboard in a board round.
 */
export function whatICanDo(standing: Standing, padHelp: boolean, surface: RoundSurface | null): string | null {
  if (standing === 'panel') return null;
  const padRound = surface === 'pad';
  if (standing === 'candidate' && !(padHelp && padRound)) return null; // the candidate's own fixed sentence (speak/index.ts MILO_CAN_DO)
  if (standing === 'candidate') return "I can repeat the question, tell you how much time is left, or add test cases, imports or a helper to the pad. I can't write the solution.";
  if (padRound) return "I can add test cases, imports or a helper to the pad, switch its language, run it, ask the next question, introduce myself, or tell you how much time is left. I can't write the solution.";
  if (surface === 'board') return 'I can put a note on the board, ask the next question, introduce myself, repeat the question or tell you how much time is left.';
  return 'I can ask the next question, introduce myself, repeat the question or tell you how much time is left.';
}

/**
 * What the background agent is told: the round's questions and the pad as it is now (read through Milo's own seat, which writes
 * nothing). The turn owner reads the pad afresh for every turn, so nothing of it is noted here.
 */
async function backendInstructions(interview: MiloInterview): Promise<string> {
  const d = deps();
  const pad = hasPad(interview);
  let seen: { text: string; language: PadLanguage } | null = null;
  if (pad) await d.write(interview.id, ({ text, language }) => { seen = { text, language }; return null; }).catch(() => null);
  const questions = pad ? await d.questions(interview).catch(() => []) : [];
  return interviewBackendInstructions(questions, seen);
}

export const INTERVIEW_TOOL_FAMILY: ServerToolFamily<MiloInterview, SaidSource> = {
  family: 'interviews:interview',
  tenants: ['interviews'],
  // The six the old live session is offered, then the turn owner's tools (pad-request.ts, ask-probe.ts and row C-8's room tools),
  // which no session is ever offered.
  tools: [TIME_LEFT, REPEAT_QUESTION, INTRODUCE, PAD_ADD_TESTS, PAD_ADD_IMPORT, PAD_ADD_HELPER, PAD_WRITE, CONFIRM_PAD_WRITE, DECLINE_PAD_WRITE, ASK_PROBE,
    PAD_SET_LANGUAGE, PAD_RUN, NEXT_QUESTION, BOARD_WRITE],
  context: async (call) => {
    const interviewId = interviewOfLobby(call.lobby);
    return interviewId ? liveInterview(interviewId) : null;
  },
  backendInstructions,
  log: async (interview, askedBy, said) => { await logLine(interview, askedBy, { line: said.line, source: said.kind }); },
  busy: PAD_BUSY,
  failed: PAD_FAILED,
  now: () => deps().now(),
};

registerServerTools(INTERVIEW_TOOL_FAMILY);

/** The interview tools as registered (name, schema, `writes`, the family and its tenants). */
export const INTERVIEW_TOOLS = registeredServerTools(INTERVIEW_TOOL_FAMILY.family);

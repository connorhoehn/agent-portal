// Milo's interview tool `next_question` (row C-8, the turn owner's only): an interviewer asks Milo to move on ("Milo, next
// question"), and Milo asks the round's next chosen question aloud: the one after the last kit question Milo asked (the said log's
// question rows), else the round's first. The words are the kit's own prompt, as the candidate's side may hold it (never the
// answer key); the row is logged as a kit question with its id, so "repeat the question" and the recap read it like the lead's
// "Have Milo ask".
import type { ServerToolDef } from '../../meeting-assistant/server-tools.js';
import { runWithDbTenant } from '../../../providers/db-tenant.js';
import type { SaidSource } from '../speak/store.js';
import { logSaid } from '../speak/index.js';
import { INTERVIEWS_TENANT } from '../types.js';
import { deps, interviewersMayAsk, type MiloInterview } from './deps.js';
import { noArgs } from './schema.js';

export const NO_MORE_QUESTIONS = 'That was the last question for this round.';
export const NO_ROUND_QUESTIONS = 'This round has no questions to ask.';

export const NEXT_QUESTION: ServerToolDef<MiloInterview, SaidSource> = {
  name: 'next_question',
  description: 'Ask the candidate the round\'s next question aloud, when an interviewer asks Milo to move on, go to the next question or ask the next one.',
  parameters: noArgs(),
  says: 'Asks the round\'s next chosen question aloud, after the last one Milo asked.',
  mapsTo: 'server: lib/interviews/milo-tools next_question (the turn owner only)',
  writes: false,
  spend: null,
  offered: () => false,
  mayAsk: (interview, askedBy) => interviewersMayAsk(interview, askedBy),
  run: async (interview, askedBy) => {
    const d = deps();
    const [questions, said] = await Promise.all([d.roundQuestions(interview).catch(() => []), d.said(interview.id).catch(() => [])]);
    const asked = questions.filter((q) => q.prompt.trim());
    if (!asked.length) return { line: NO_ROUND_QUESTIONS, kind: 'refusal' };
    let last = -1;
    for (const row of said) {
      if (row.kind !== 'question' || !row.questionId) continue;
      const at = asked.findIndex((q) => q.id === row.questionId);
      if (at >= 0) last = at;
    }
    const next = asked[last + 1];
    if (!next) return { line: NO_MORE_QUESTIONS, kind: 'refusal' };
    const text = next.prompt.trim();
    await runWithDbTenant(INTERVIEWS_TENANT, () => logSaid(interview, { kind: 'question', source: 'kit', text, askedBy, questionId: next.id }));
    return { line: text, kind: 'kit', logged: true };
  },
};

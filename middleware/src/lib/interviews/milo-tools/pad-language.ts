// Milo's interview tool `pad_set_language` (row C-8, the turn owner's only): an interviewer asks Milo to switch the shared pad to a
// language ("Milo, switch the pad to Swift"), and Milo sets the pad's shared language as its own seat (pad/milo-doc.ts), the same
// key the pad's Language menu writes, so every pad on the document follows. The pad's text is left as it is.
import type { ServerToolDef } from '../../meeting-assistant/server-tools.js';
import type { SaidSource } from '../speak/store.js';
import { PAD_LANGUAGE_LABELS } from '../kit.js';
import { PAD_LANGUAGES, type PadLanguage } from '../types.js';
import { deps, interviewersMayAsk, PAD_FAILED, type MiloInterview } from './deps.js';

export const PAD_LANGUAGE_UNKNOWN = 'The pad offers Python, Swift, JavaScript, TypeScript, Java, Go or C++.';
export const padLanguageSet = (language: PadLanguage): string => `The pad is in ${PAD_LANGUAGE_LABELS[language]} now.`;
export const padLanguageSame = (language: PadLanguage): string => `The pad is already in ${PAD_LANGUAGE_LABELS[language]}.`;

export const PAD_SET_LANGUAGE: ServerToolDef<MiloInterview, SaidSource> = {
  name: 'pad_set_language',
  description: 'Switch the shared code pad to another programming language, when an interviewer asks Milo to change, switch or set the pad\'s language. language: the one they named.',
  parameters: {
    type: 'object',
    properties: { language: { type: 'string', enum: [...PAD_LANGUAGES], description: 'The language they named (C++ is cpp).' } },
    required: ['language'], additionalProperties: false,
  },
  says: 'Sets the shared pad\'s language as Milo; the text is left as it is.',
  mapsTo: 'server: lib/interviews/milo-tools pad_set_language (the turn owner only)',
  writes: true,
  spend: null,
  offered: () => false,
  mayAsk: (interview, askedBy) => interviewersMayAsk(interview, askedBy, 'pad'),
  run: async (interview, _askedBy, args) => {
    const raw = (args as { language?: unknown } | null)?.language;
    if (typeof raw !== 'string' || !(PAD_LANGUAGES as readonly string[]).includes(raw)) return { line: PAD_LANGUAGE_UNKNOWN, kind: 'refusal' };
    const language = raw as PadLanguage;
    const out = await deps().setPadLanguage(interview.id, language).catch(() => 'failed' as const);
    if (out === 'failed') return { line: PAD_FAILED, kind: 'refusal' };
    return { line: out === 'same' ? padLanguageSame(language) : padLanguageSet(language), kind: 'language' };
  },
};

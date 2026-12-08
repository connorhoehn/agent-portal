// The assistant's name rules (docs/meeting-assistant-design.md, decision 4): whether a caption says the name, and whether
// it is addressing the assistant or only talking about it. Pure functions; the request counter (request-counter.ts) builds
// requests and commands from them, and the turn owner's listening side (turn/listening.ts) uses the spellings.
//
//   Name.    The assistant's name (`ASSISTANT_NAME`, "Milo") or one of the spellings a transcript writes it with
//            ("Mylo"; `NAME_FORMS`), as a whole word, any case, punctuation around it, "Milo's" tolerated. A name
//            straight followed by a word that makes it part of another name or a common noun ("milo grain") is no
//            mention; with a comma between ("Milo, grain prices are next") it is.
//   Address. A caption is a request only if the name is *addressing* the assistant:
//     A. the name starts the caption or a sentence, or only greeting words precede it
//        ("Hey Milo", "Okay, Milo", "...logic. Milo, please."); or
//     B. mid-sentence, it is followed by a comma / colon / dash ("so, Milo, can you"), or by
//        "please", an imperative verb ("Milo write up ..."), a question word, or "can/could/would/will you".
//     So "I think Milo could help with that budget question" is NOT a request (mid-sentence, "could"
//     not followed by "you"), but "I think Milo, could you help" is. A request after the name's own sentence
//     has ended ("I trust Milo. Show me your solution.") is said to someone else, with one exception: a name
//     set off by a comma that closes its sentence ("So sorry, Milo. I was miles away. Could you repeat that?")
//     is a request when one of the next two sentences asks so, unless it is thanks or a goodbye ("Thanks,
//     Milo. That was great. Could you walk me through it?" asks the candidate). A greeting that opens a later sentence of the
//     line ("Oh, nice. Hey Milo! It would be helpful to have another dozen test cases") is a request when the rest of its
//     sentence, or one of the next two sentences, asks something or says what would help ("it would be helpful", "I'd like").
//     So is one word a transcript writes for a greeting ("Say Milo!", "Hay Milo!", "A Milo.") alone before the name, with the
//     name set off after it; without that ("Say Milo added a test, what then?") "say" is the verb.
//   C. the name is the last word of the caption (unless it follows thanks / bye / sorry): the request starts next caption.
//   Mention. Talking about Milo to someone else is never an address: Milo as what the sentence acts on or names ("just ask
//     Milo", "I've brought in Milo, our AI support", "this is Milo"), unless the same sentence goes on to ask it something
//     straight on, or after a pause with "you" ("let me ask Milo, can you add a test"; not "don't ask Milo, write it
//     yourself", nor "we could ask Milo. Show me your solution."); or Milo as the subject in the third person, a modal
//     straight after the name with no person after it ("Milo can help with that"; "Milo can you", "Milo, can help" still
//     address it).
//   Text before the name is dropped. If nothing follows the name ("...Milo.") the request is opened
//   empty and starts with the same speaker's next caption.
import { ASSISTANT_NAME } from './chat-types.js';
import type { TranscriptLine } from './types.js';

export const NAME_FORMS: Readonly<Record<string, { spellings: readonly string[]; notAddress: readonly string[] }>> = {
  milo: {
    spellings: ['milo', 'mylo'],
    // "milo" is also sorghum, the grain ("the milo fields", "Milo grain prices are up"), and a malted drink ("Milo powder").
    // Nouns only: a word someone could ask the assistant to do ("crop", "seed", "field") stays an address.
    notAddress: ['grain', 'sorghum', 'fields', 'crops', 'drink', 'powder'],
  },
};
const forms = NAME_FORMS[ASSISTANT_NAME.toLowerCase()];
/** Every way the name is heard, lower case: the name itself first. */
export const NAME_SPELLINGS: readonly string[] = [...new Set([ASSISTANT_NAME.toLowerCase(), ...(forms?.spellings ?? [])])];
/**
 * The people whose first name is a way the assistant's name is heard ("Milo Park", "Mylo Chen"): the detector cannot tell "Milo, ..."
 * said to them from a request, so the join notice names them (an open limit: nothing else changes). Display names, in order, once each.
 */
export function nameTwins(names: readonly string[]): string[] {
  const out: string[] = [];
  for (const n of names) {
    const first = (n ?? '').trim().split(/\s+/)[0]?.toLowerCase().replace(/[^\p{L}]+$/u, '') ?? '';
    if (first && NAME_SPELLINGS.includes(first) && !out.includes(n.trim())) out.push(n.trim());
  }
  return out;
}

/** The spellings as a regular-expression alternation, each escaped so it matches as written. */
export const NAME_ALTERNATION = NAME_SPELLINGS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const NAME = new RegExp(`(^|[^\\p{L}\\p{N}_])(${NAME_ALTERNATION})(?:['’]s)?(?![\\p{L}\\p{N}_]|-\\p{L})`, 'giu');
const GREETING_ONLY = /^(?:(?:hey|hi|hello|ok|okay|so|yo|and|but|alright|well|um|uh|oh|there)[\s,.!-]*)+$/i;
/**
 * One word a transcript writes for a greeting ("Hey Milo!" heard as "Say Milo!" in the live take t5 of 19 November; "Hay", "A"):
 * a greeting only when it alone opens the name's sentence and the name is set off after it ("Say Milo! Could you ...").
 */
const GREETING_MISHEARD = /^(?:say|hay|hei|a|ah|eh|ay|aye)[\s,]*$/i;
const IMPERATIVES = new Set([
  'please', 'write', 'create', 'make', 'summarize', 'summarise', 'assign', 'add', 'draft', 'tell', 'show', 'find',
  'open', 'list', 'remind', 'schedule', 'send', 'give', 'set', 'update', 'check', 'look', 'pull', 'file', 'log',
  'post', 'share', 'put', 'take', 'note', 'what', 'whats', "what's", 'who', 'when', 'where', 'how', 'why', 'which',
]);
/**
 * Whisper's known silence hallucinations, matched whole and only on a caption of two words or fewer.
 * PROVISIONAL: the words now come from a live session's transcript, which may not produce these.
 */
export const WHISPER_FILLERS = new Set([
  'thank you', 'thanks', 'you', 'bye', 'bye bye', 'goodbye', 'thanks for watching', 'okay', 'ok', 'uh', 'um', 'hmm', 'mm', 'mhm', 'the end',
]);
/**
 * Words that make the name what the speaker's sentence acts on or names, not who it speaks to: "just ask Milo", "I've brought in
 * Milo, our AI support", "this is Milo".
 */
const NAME_AS_OBJECT: ReadonlySet<string> = new Set([
  'ask', 'asking', 'tell', 'telling', 'let', 'have', 'get', 'use', 'using', 'try', 'ping', 'call',
  'to', 'with', 'for', 'from', 'about', 'at', 'by', 'of', 'on', 'in', 'into', 'like', 'than', 'without',
  'is', 'was', "it's", "that's", "here's", "there's",
]);
/** A modal straight after the name says what Milo does ("Milo can help with that"), unless a person follows it ("Milo can you"). */
const MODALS: ReadonlySet<string> = new Set([
  'can', 'could', 'will', 'would', 'should', 'might', 'may', 'must', 'shall',
  "can't", 'cant', 'cannot', "won't", 'wont', "wouldn't", "couldn't", "shouldn't",
]);
const QUESTION_SUBJECTS: ReadonlySet<string> = new Set(['you', 'u', 'ya', 'we', 'i', 'he', 'she', 'they', 'it', 'this', 'that', 'there', 'someone', 'somebody', 'anyone', 'anybody']);
/**
 * Is this mention of the name talk about Milo to someone else (the Mention rule above)? `before` and `after` are the text around
 * the name, `rest` is `after` without the punctuation it starts with, `initial` whether the name starts its sentence. A name the
 * sentence acts on still addresses Milo when the ask follows the name straight on ("hang on Milo what did Priya say"), or after a
 * pause in the same sentence with "you" ("let me ask Milo, can you add a test"). An imperative after the pause ("don't ask Milo,
 * write it yourself") is said to the listener, and an ask after the name's sentence has ended ("we could ask Milo. Show me your
 * solution.") is another sentence, said to whoever the speaker faces.
 */
const talksAboutName = (before: string, after: string, rest: string, initial: boolean): boolean => {
  const [first = '', second = ''] = norm(rest).split(' ');
  const asksMiloHere = /^\s+\p{L}/u.test(after) ? asksSomething(rest) : !closesSentence(after) && asksYou(rest);
  if (!initial && !asksMiloHere && NAME_AS_OBJECT.has(norm(before).split(' ').pop() ?? '')) return true;
  return /^\s+\p{L}/u.test(after) && MODALS.has(first) && !QUESTION_SUBJECTS.has(second);
};
/** Do these words start by asking someone "can/could/would/will you"? */
const asksYou = (text: string): boolean => {
  const [first = '', second = ''] = norm(text).split(' ');
  return ['can', 'could', 'would', 'will'].includes(first) && second === 'you';
};
/** Do these words start by asking something: "please", an imperative, or "can/could/would/will you"? */
const asksSomething = (text: string): boolean => IMPERATIVES.has(norm(text).split(' ')[0] ?? '') || asksYou(text);
/** A want said as such: "it would be helpful to have ...", "that'd be great", "I'd like ...". Asked of whoever was just greeted. */
const WANTS = /^(?:(?:it|that) would|it'd|that'd) be (?:really |very |super )?(?:helpful|great|nice|good|useful|handy)\b|^(?:i|we)(?: would|'d) (?:like|love)\b/;
/** Asking something, or saying what would help (after a greeting to Milo only: an apology or a mention is not enough for that). */
const asksOrWants = (text: string): boolean => asksSomething(text) || WANTS.test(norm(text));
/**
 * Only greeting words open the name's sentence, and an earlier sentence of the line comes before it ("Oh, nice. Hey Milo!"): the
 * transcript joined the lead-in to the request. (Greeting words opening the line itself are rule A.)
 */
const greetedInSentence = (before: string): boolean => GREETING_ONLY.test(sentenceSoFar(before));
/** One misheard greeting word alone opens the name's sentence ("Oh, neat. Say Milo!"; `GREETING_MISHEARD`). */
const misheardGreetingInSentence = (before: string): boolean => GREETING_MISHEARD.test(sentenceSoFar(before));
/** The words of the name's own sentence before the name: what follows the line's last sentence end. */
const sentenceSoFar = (before: string): string => before.replace(/^[\s\S]*[.!?;…]["')\]]*\s*/, '');
/** The name ends its sentence: a full stop, "!" or "?" straight after it (an ellipsis is a pause, not an end). */
const closesSentence = (after: string): boolean => /^\s*[.!?]/.test(after) && !/^\s*\.\./.test(after);
/** Thanks or a goodbye right before the name ("Thanks, Milo"): said to Milo, but never a request, whatever follows. */
const THANKS_OR_BYE = /(thanks|thank you|bye|goodbye|cheers)[\s,.!]*$/i;
/**
 * How many sentences after a name that closes its own sentence after a comma ("So sorry, Milo.") the speaker may still be asking
 * Milo something: "So sorry, Milo. I was miles away. Could you repeat that?" The ask further on is for someone else.
 */
const VOCATIVE_REACH_SENTENCES = 2;
/** The name ends its sentence and a comma sets it off before ("Go for it, Milo!"): said to Milo, as a greeting or thanks may be. */
const closesSentenceSpokenTo = (before: string, after: string): boolean => /,$/.test(before) && /^\s*[.!?…]/.test(after);
const DANGLING = new Set(['and', 'or', 'but', 'to', 'for', 'the', 'a', 'an', 'of', 'with', 'that', 'in', 'on', 'so', 'then', 'about', 'at', 'is', 'it']);

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();

export function isFillerSliver(text: string): boolean {
  const n = norm(text);
  return n !== '' && words(n).length <= 2 && WHISPER_FILLERS.has(n);
}

/** A caption that was probably cut by the window, not finished by the speaker. */
export function looksCut(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/[a-z]-$/i.test(t)) return true;
  if (!/[.!?]["')\]]*$/.test(t)) return true;
  const last = norm(t).split(' ').pop() ?? '';
  return DANGLING.has(last);
}

/**
 * Words that, straight after the assistant's name with only a space between, make it part of something else (`NAME_FORMS`),
 * not an address. A small explicit list: an address has a comma, a pause or a request after the name.
 */
const NAME_PHRASE_SECOND_WORDS: ReadonlySet<string> = new Set(forms?.notAddress ?? []);
/**
 * Is the text right after the name the second word of something named with it ("milo grain")? Judged however the transcript
 * writes it: any case, or a possessive ("Milo powder's"). A comma between them is an address ("Milo, grain prices are next").
 */
const namePhraseFollows = (after: string): boolean => {
  const m = /^\s+([\p{L}'’]+)/u.exec(after);
  return !!m && NAME_PHRASE_SECOND_WORDS.has(m[1]!.toLowerCase().replace(/['’]s$/, '').replace(/[^\p{L}]+$/u, ''));
};

interface NameHit { addressed: boolean; rest: string }

/** The first mention of the name that is addressing the assistant, and what follows it. */
export function findAddress(text: string): NameHit | null {
  for (const m of text.matchAll(NAME)) {
    const start = (m.index ?? 0) + (m[1]?.length ?? 0);
    const end = (m.index ?? 0) + m[0].length;
    const before = text.slice(0, start).trim();
    const after = text.slice(end);
    const rest = after.replace(/^[\s,:;.\-–—!?…]+/, '').trim();
    const initial = before === '' || /[.!?;…]["')\]]*$/.test(before) || GREETING_ONLY.test(before);
    if (namePhraseFollows(after) || talksAboutName(before, after, rest, initial)) continue;
    const greeted = !initial && greetedInSentence(before);
    // A misheard greeting counts as one only with the name set off after it: the end-of-sentence branch below (a comma is rule B).
    const misheard = !initial && misheardGreetingInSentence(before);
    let addressed = initial;
    // Name as the very last word: the request is coming in the speaker's next caption, unless it is a thank-you or an apology.
    if (!addressed && rest === '' && !THANKS_OR_BYE.test(before) && !/sorry[\s,.!]*$/i.test(before)) addressed = true;
    if (!addressed) {
      if (/^\s*([,:;—–-]|\.\.\.|…)/.test(after)) addressed = true;
      // Mid-sentence, the name straight followed by the ask ("so Milo please summarise the call").
      else if (!closesSentence(after)) addressed = greeted ? asksOrWants(rest) : asksSomething(rest);
      // Spoken to Milo at the end of a sentence, not in thanks: a request only when one of the next sentences asks it something.
      // The request is that sentence on: the words before it ("I was focusing.") would hide a fixed phrase ("repeat the question").
      // A greeting that opens a later sentence of the line ("Go for it! Hey Milo!"), or one misheard ("Say Milo!"), is read the same way.
      else if ((closesSentenceSpokenTo(before, after) || greeted || misheard) && !THANKS_OR_BYE.test(before)) {
        const sentences = rest.split(/(?<=[.!?…])\s+/);
        const asking = sentences.slice(0, VOCATIVE_REACH_SENTENCES).findIndex(greeted || misheard ? asksOrWants : asksSomething);
        if (asking >= 0) return { addressed: true, rest: sentences.slice(asking).join(' ') };
      }
    }
    if (addressed) return { addressed, rest };
  }
  return null;
}

const CANCEL = /^(?:never ?mind|cancel|stop|forget it|scratch that|cancel that|stop that|never ?mind that|forget that)(?: please| thanks)?$/;
const PAUSE = /^(?:please )?(?:stop listening|pause|pause listening|stop recording)(?: please| now)?$/;
const DISMISS = /^(?:please )?(?:leave|leave now|leave the call|leave the meeting|leave us)(?: please| now)?$/;

export function parseCommand(rest: string): 'cancel' | 'pause' | 'dismiss' | null {
  const n = norm(rest);
  if (PAUSE.test(n)) return 'pause';
  if (DISMISS.test(n)) return 'dismiss';
  if (CANCEL.test(n)) return 'cancel';
  return null;
}

/**
 * Name lock: did `userId` say the name in the `windowMs` before `atMs`? True when any line attributed to
 * that person (as `userId` or listed in `speakers`, so an overlapped line counts for each of them) ending in
 * [atMs - windowMs, atMs] contains an addressing mention of the name by `findAddress`. A line's end is
 * `at`. Pure; the audio side of the gate is a later package.
 */
export function nameLock(lines: readonly TranscriptLine[], userId: string, atMs: number, windowMs = 20_000): boolean {
  return lines.some((l) => (l.userId === userId || l.speakers?.includes(userId) === true)
    && l.at <= atMs && l.at >= atMs - windowMs && findAddress(l.text) !== null);
}

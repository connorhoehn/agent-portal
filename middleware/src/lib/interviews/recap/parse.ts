// How Milo's recap is read (docs/interviews-tenant-plan.md decisions 6 and 14; row I5.2).
//
// The answer is strict JSON, exactly `{ competencies: [{ id, evidence: [{ text, seq, quote }] }], notCovered: [id] }`; an
// evidence item may carry `source` (a piece of the work at the end: the pad, a run, the board; row C-8) in place of `seq`.
// A work claim is held to the same bar against its piece of work: the quote in it, Milo's other words on it (reporting
// words such as "the final pad shows" aside), no personal trait, the same guard; the rest-of-answer guard is the transcript's.
// Any other shape anywhere in it is `malformed` and the whole answer is dropped.
//
// The row's bar, in code:
//   every claim has a source   a claim is DROPPED (and counted) when its `seq` is not a line it was given, when that line
//                              is not the candidate's (stricter reading: evidence of what the candidate said rests on
//                              the candidate's own words, not on a question), when the line addresses Milo (a repeat
//                              or time request is not an answer), when `quotedFrom` does not find its quote
//                              in THAT line (stricter than "in the given lines"), when it is empty or too long, or when
//                              its quote touches a personal trait (PERSONAL: the candidate's own words about their
//                              family or health are kept out of the recap). A competency left with no claim moves to
//                              "not covered". A competency id not in the kit is dropped with its claims.
//   no rating, no recommendation   every claim's text, with its own verified quote taken out, is run through the coach's
//                              `guardSuggestion` (JUDGES, PERSONAL) and through RECAP_JUDGES below. ONE claim that trips
//                              any of them rejects the WHOLE recap (`judges` or `personal`): a writer that judged once is
//                              not trusted for the rest. The rejection is counted by code; its text is never stored.
// The quote is taken out before the guard because it is the candidate's own words, already proved to be in their line:
// a candidate saying "I recommended we roll back" must not reject the recap. Milo's words around it are what is guarded.
//
// Five more limits, closed in hardening H4 (each erring on dropping):
//   a judgement in other words   RECAP_JUDGES also holds completeness and kit-reference verdicts ("covered every case",
//                              "the kit", "fully", "missed"): one rejects the whole recap, as any verdict does.
//   another language           Milo's words must be English, the one language the lists read: a statement with two or
//                              more common function words of another language, a verdict word of one (FOREIGN_JUDGES),
//                              or letters outside the Latin script rejects the whole recap (`judges`). The candidate's
//                              own quote, taken out first, may be in any language.
//   repetition                 the same statement on the same line twice in one competency shows once; the repeats
//                              are dropped and counted.
//   drift                      every content word of Milo's statement (the quote taken out, reporting words such as
//                              "the candidate said" aside) must be on the line it cites, compared by stem; a statement
//                              that says more than its line is dropped and counted.
//   selection                  a candidate's answer is the run of their lines between two panel lines. When a claim
//                              cites one line of an answer, the answer's other lines that nothing in the recap cites
//                              are added to that competency, in order, as the candidate's own words beside a fixed
//                              statement, so a recap cannot show the line that sounds best and leave out the rest of
//                              the same answer. They fill up to the cap of four per competency; lines touching a
//                              personal trait, or speaking to Milo (a repeat or time request), stay out. What remains: which ANSWERS a competency cites is still the
//                              writer's choice, and the cap can cut a long answer short. That is why every statement is
//                              shown beside its quote, and why the person rates before they read it.
import { findAddress } from '../../meeting-assistant/detector.js';
import { extractJson } from '../../meeting-assistant/decision-prompt.js';
import { guardSuggestion, PERSONAL, quotedFrom } from '../coach/parse.js';
import type { CoachLine } from '../coach/prompt.js';
import { MAX_CLAIM_CHARS, MAX_CLAIMS_PER_COMPETENCY, MAX_QUOTE_CHARS, type WorkKind, type WorkSource } from './prompt.js';

/**
 * One statement and what it rests on: a transcript line (`seq`), or a piece of the work left at the end (`work`, row C-8;
 * `seq` is 0 then). The work's label is kept on the claim so a stored recap reads the same after the pad or board is erased.
 */
export interface RecapClaim { text: string; seq: number; quote: string; work?: { id: string; kind: WorkKind; label: string } }
export interface RecapCompetency { id: string; evidence: RecapClaim[] }
/** What a recap holds: evidence per competency (kit order, only those with evidence) and the ids nothing bore on. */
export interface RecapContent { competencies: RecapCompetency[]; notCovered: string[] }

/** Why a whole attempt left no recap. */
export type RecapRejectCode = 'malformed' | 'judges' | 'personal';
export type RecapParseResult =
  | { ok: true; recap: RecapContent; droppedClaims: number }
  | { ok: false; code: RecapRejectCode };

/**
 * Judging words the coach's JUDGES leave to context, because a suggestion never needs them but a recap's statements
 * might drift into them: scores and levels, verdict and praise words, comparison, doubt and speculation, and words that
 * describe the person rather than what they said. Narrow where a word has a technical sense ("strong consistency",
 * "weak reference", "a good first step" is still refused: Milo says what was said, not whether it was good).
 */
export const RECAP_JUDGES: readonly RegExp[] = [
  // scores and levels ("rate limiter", "error rate" and "refill rate" are the work, and pass)
  /\b(?:rated|scored|graded)\b|\b(?:rating|score|grade|level)\s+(?:of|for|is|was|would be)\b|\b(?:their|the candidate'?s?)\s+(?:rating|score|grade|level)\b/i,
  /\b[1-4]\s*(?:out of|of|\/)\s*(?:4|four)\b|\b(?:one|two|three|four)\s+out of\s+four\b|\blevel\s*[1-4]\b|\banchors?\b/i,
  /\b(?:meets?|met|below|above|raises?|raised|clears?|cleared)\s+the bar\b|\bbar[- ]raiser\b|\bon the rubric\b/i,
  // verdicts and hiring
  /\b(?:hire|hireable|hiring decision|no[- ]hire|go\/no-go|no-go)\b/i,
  /\b(?:strong|strongly|stronger|strongest)\b(?!\s+(?:consistency|consistent|reference|references|typing|types?|ordering|isolation))/i,
  /\b(?:weak|weakly|weaker|weakest|weakness|weaknesses|strength|strengths)\b(?!\s+(?:consistency|consistent|reference|references|typing|types?|ordering|isolation))/i,
  /\b(?:excellent|outstanding|impressive|impressed|exceptional|good|great|poor|bad(?!\s+requests?\b)|mediocre|adequate|competent|proficient|solid(?!\s+principles?\b)|insightful|thoughtful|convincing|unconvincing|compelling|superficial|shallow|vague|thorough|thoroughly|lacking|lacked|lacks|failed to|struggled|struggles|struggling)\b/i,
  // comparison and ranking
  /\b(?:better|worse|worst)\b|\bbest\b(?!\s+practices?\b)|\bcompared (?:to|with)\b|\bthan (?:other|most|the average|average|expected)\b|\btop (?:candidate|performer)\b/i,
  // doubt and speculation
  /\b(?:seemed|seems|appeared|appears|apparently|doubt\w*|questionable|unclear whether|may have|might have|probably|likely|presumably)\b/i,
  // completeness and the kit: whether the answer was enough is the panel's judgement, not Milo's
  /\b(?:every|each|all(?:\s+the)?|any|no|none of the)\s+(?:cases?|points?|areas?|aspects?|requirements?|items?|parts?|questions?|criteria|criterion|expectations?|scenarios?|things?|topics?|bases)\b/i,
  /\b(?:the kit|the rubric|the scorecard|the competency|look[- ]fors?|what was asked for|what the role needs)\b|\b(?:covered|addressed|answered|handled)\s+(?:everything|it all|all|fully|completely|well)\b/i,
  /\b(?:fully|completely|comprehensive(?:ly)?|exhaustive(?:ly)?|incomplete|incompletely|partially|sufficient(?:ly)?|insufficient(?:ly)?|missed|overlooked|neglected|forgot|omitted)\b/i,
  // the person rather than the words
  /\b(?:he|she|him|her|his|hers|himself|herself)\b/i,
  /\b(?:smart|intelligent|bright|talented|gifted|passionate|confident|confidence|arrogant|humble|friendly|likeable|likable|charismatic|articulate|eloquent|experienced|inexperienced|senior-level|junior-level)\b/i,
];

/** Verdict words of other languages the panel may work in (Spanish, French, German, Portuguese, Italian). */
export const FOREIGN_JUDGES = /(?<![\p{L}])(?:excelente|excelentes|excellente?s?|convincente|convaincante?|bueno|buena|buenos|malo|mala|fuerte|d[ée]bil|perfect[oa]|brillante|incre[íi]ble|s[óo]lid[oa]|impresionante|bon|bonne|mauvaise?|faible|fort|forte|parfaite?|gut|schlecht|stark|schwach|ausgezeichnet|hervorragend|[óo]tim[oa]|fraco|fraca|[óo]ttim[oa]|buon[oa]|debole|eccellente)(?![\p{L}])/iu;
/** Common function words of those languages; two of them mark a statement Milo wrote in another language. */
const FOREIGN_WORDS = new Set(['el', 'la', 'los', 'las', 'una', 'unos', 'unas', 'y', 'muy', 'del', 'es', 'que', 'con', 'por', 'para', 'pero', 'su', 'sus',
  'le', 'les', 'des', 'et', 'très', 'est', 'une', 'du', 'avec', 'sur', 'dans', 'pas', 'der', 'die', 'das', 'und', 'sehr', 'ist', 'ein', 'eine', 'nicht', 'mit',
  'uma', 'muito', 'não', 'com', 'il', 'gli', 'molto', 'è', 'della', 'di', 'hat', 'hizo', 'dio', 'fue', 'era']);
const wordsOf = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Milo's words in a language the lists cannot read: another script, a verdict word, or two function words of another language. */
export function notEnglish(text: string): boolean {
  if (/(?=\p{L})\P{Script=Latin}/u.test(text)) return true;
  if (FOREIGN_JUDGES.test(text)) return true;
  return new Set(wordsOf(text).filter((w) => FOREIGN_WORDS.has(w))).size >= 2;
}

/** The first rule a recap statement breaks, or null. */
export function guardRecapText(text: string): 'judges' | 'personal' | null {
  const coach = guardSuggestion(text);
  if (coach) return coach;
  if (notEnglish(text)) return 'judges';
  return RECAP_JUDGES.some((r) => r.test(text)) ? 'judges' : null;
}

// ---- drift: Milo's words must be on the line they cite ---------------------------------------------------------------
/** Words that report rather than claim: how a statement frames the candidate's words, not what it says they did. */
const REPORTING = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'as', 'about', 'that', 'this', 'these', 'those', 'it', 'its',
  'they', 'them', 'their', 'then', 'when', 'while', 'after', 'before', 'during', 'into', 'was', 'were', 'is', 'are', 'be', 'been', 'has', 'have', 'had',
  'do', 'did', 'does', 'also', 'which', 'who', 'what', 'how', 'why', 'where', 'so', 'but', 'if', 'there', 'i', 'we', 'our', 'my', 'me', 'us', 'own', 'one',
  'candidate', 'candidates', 'said', 'says', 'say', 'saying', 'described', 'describes', 'describe', 'describing', 'explained', 'explains', 'explain',
  'mentioned', 'mentions', 'mention', 'named', 'names', 'name', 'talked', 'talks', 'talk', 'spoke', 'told', 'recounted', 'noted', 'stated', 'gave',
  'answered', 'answer', 'replied', 'recalled', 'referred', 'example', 'account', 'words', 'quote', 'quoted', 'line', 'question', 'asked',
  'in', 'same', 'other', 'went', 'on',
]);
/** How a statement frames a piece of work (row C-8): which work it is and that it holds, shows or printed something. */
const WORK_REPORTING = new Set([
  'pad', 'pads', 'code', 'final', 'last', 'end', 'interview', 'run', 'runs', 'ran', 'printed', 'prints', 'print', 'output', 'outputs', 'board', 'whiteboard',
  'holds', 'hold', 'held', 'shows', 'show', 'showed', 'contains', 'contain', 'contained', 'wrote', 'written', 'drew', 'drawn', 'drawing', 'diagram', 'reads', 'read',
  'includes', 'include', 'included', 'lists', 'list', 'listed', 'labelled', 'labeled', 'this', 'exit', 'exited', 'status',
]);

const stem = (w: string): string => {
  let s = w.replace(/[’']s$/u, '');
  for (const suf of ['ing', 'ed', 'es', 's']) if (s.length > suf.length + 2 && s.endsWith(suf)) { s = s.slice(0, -suf.length); break; }
  return s.length > 3 && s.endsWith('e') ? s.slice(0, -1) : s;
};
const sameStem = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));

/** True when every content word of `words` (Milo's statement with its quote out) is on `line`, compared by stem. */
export function grounded(words: string, line: string, work = false): boolean {
  const have = wordsOf(line).map(stem);
  return wordsOf(words).filter((w) => !REPORTING.has(w) && !(work && WORK_REPORTING.has(w)))
    .every((w) => { const s = stem(w); return have.some((h) => sameStem(s, h)); });
}

/** The fixed statement beside a line the guard adds from the rest of a cited answer. */
export const SAME_ANSWER_TEXT = 'The candidate also said this in the same answer.';

/** A candidate line that addresses Milo ("Milo, can you repeat the question?") is a request to Milo, not part of an answer (the detector's own test). */
export const addressesMilo = (text: string): boolean => findAddress(text)?.addressed === true;
/** A social closing alone is not evidence, including when the rest-of-answer guard expands a citation. */
export function courtesyOnly(text: string): boolean {
  const plain = text.toLowerCase().replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:thanks|thank you)(?: [\p{L}]+){0,2}$/u.test(plain)
    || /^(?:sounds (?:great|good)|nice to meet you|good (?:morning|afternoon))(?: (?:thanks|thank you)(?: [\p{L}]+)?)?$/u.test(plain)
    || /^(?:(?:thanks|thank you)(?: [\p{L}]+)? )?(?:have a (?:great|good) (?:rest of your )?day|bye|goodbye|see you(?: later)?|thanks for having me)$/u.test(plain);
}

function quoteOfLine(text: string): string {
  const t = squash(text);
  if (t.length <= MAX_QUOTE_CHARS) return t;
  const cut = t.slice(0, MAX_QUOTE_CHARS);
  const space = cut.lastIndexOf(' ');
  return space > 40 ? cut.slice(0, space) : cut;
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The statement with its own quote taken out (case and spacing aside), so only Milo's words are guarded. */
export function withoutQuote(text: string, quote: string): string {
  const q = squash(quote);
  if (!q) return text;
  const loose = q.split(' ').map(escape).join('\\s+');
  return text.replace(new RegExp(loose, 'gi'), ' ');
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => k.includes(x));
};

/** The model's text read as one recap, checked against the kit's competencies and the transcript it was given. */
export function parseRecapAnswer(raw: string | null, ctx: { competencyIds: readonly string[]; lines: readonly CoachLine[]; work?: readonly WorkSource[] }): RecapParseResult {
  const json = raw === null ? null : extractJson(raw);
  if (!isPlainObject(json) || !exactKeys(json, ['competencies', 'notCovered'])) return { ok: false, code: 'malformed' };
  const { competencies, notCovered } = json;
  if (!Array.isArray(competencies) || !Array.isArray(notCovered) || !notCovered.every((x) => typeof x === 'string')) return { ok: false, code: 'malformed' };

  const bySeq = new Map(ctx.lines.map((l) => [l.seq, l]));
  const kit = new Set(ctx.competencyIds);
  const found = new Map<string, RecapClaim[]>();
  let droppedClaims = 0;

  for (const c of competencies) {
    if (!isPlainObject(c) || !exactKeys(c, ['id', 'evidence']) || typeof c['id'] !== 'string' || !Array.isArray(c['evidence'])) return { ok: false, code: 'malformed' };
    for (const e of c['evidence'] as unknown[]) {
      if (!isPlainObject(e) || typeof e['text'] !== 'string' || typeof e['quote'] !== 'string') return { ok: false, code: 'malformed' };
      const onLine = exactKeys(e, ['text', 'seq', 'quote']) && typeof e['seq'] === 'number' && Number.isInteger(e['seq']);
      const onWork = exactKeys(e, ['text', 'source', 'quote']) && typeof e['source'] === 'string';
      if (!onLine && !onWork) return { ok: false, code: 'malformed' };
    }
  }

  const workById = new Map((ctx.work ?? []).map((w) => [w.id, w]));
  const workLine = (w: WorkSource): CoachLine => ({ seq: 0, side: 'candidate', text: w.text });
  for (const c of competencies as Array<{ id: string; evidence: Array<{ text: string; seq?: number; source?: string; quote: string }> }>) {
    // Judging is checked on every statement, even those dropped for other reasons: one judging statement rejects all.
    for (const e of c.evidence) {
      const text = squash(e.text);
      const quote = squash(e.quote);
      const work = e.source !== undefined ? workById.get(e.source) : undefined;
      const line = e.seq !== undefined ? bySeq.get(e.seq) : undefined;
      const sourced = quote.length > 0 && (work ? quotedFrom(quote, [workLine(work)]) : !!line && line.side === 'candidate' && quotedFrom(quote, [line]));
      const guard = guardRecapText(sourced ? withoutQuote(text, quote) : text);
      if (guard) return { ok: false, code: guard };
    }
    if (!kit.has(c.id)) { droppedClaims += c.evidence.length; continue; }
    for (const e of c.evidence) {
      const text = squash(e.text);
      const quote = squash(e.quote);
      if (e.source !== undefined) {
        // A statement on the work: its quote must be in THAT piece, and Milo's words must be on it too.
        const work = workById.get(e.source);
        const keep = !!work && text.length > 0 && text.length <= MAX_CLAIM_CHARS && quote.length > 0 && quote.length <= MAX_QUOTE_CHARS
          && quotedFrom(quote, [workLine(work)]) && !PERSONAL.some((r) => r.test(quote)) && grounded(withoutQuote(text, quote), `${work.label} ${work.text}`, true);
        const list = found.get(c.id) ?? [];
        const repeat = list.some((x) => x.work?.id === e.source && x.text.toLowerCase() === text.toLowerCase() && x.quote === quote);
        if (!keep || repeat || list.length >= MAX_CLAIMS_PER_COMPETENCY) { droppedClaims += 1; continue; }
        list.push({ text, seq: 0, quote, work: { id: work.id, kind: work.kind, label: work.label } });
        found.set(c.id, list);
        continue;
      }
      const line = bySeq.get(e.seq!);
      const keep = text.length > 0 && text.length <= MAX_CLAIM_CHARS && quote.length > 0 && quote.length <= MAX_QUOTE_CHARS
        && !!line && line.side === 'candidate' && !addressesMilo(line.text) && !courtesyOnly(line.text) && !courtesyOnly(quote) && quotedFrom(quote, [line]) && !PERSONAL.some((r) => r.test(quote))
        && grounded(withoutQuote(text, quote), line.text);
      const list = found.get(c.id) ?? [];
      const repeat = list.some((x) => !x.work && x.seq === e.seq && x.text.toLowerCase() === text.toLowerCase());
      if (!keep || repeat || list.length >= MAX_CLAIMS_PER_COMPETENCY) { droppedClaims += 1; continue; }
      list.push({ text, seq: e.seq!, quote });
      found.set(c.id, list);
    }
  }

  // Selection: the rest of each cited answer that nothing in the recap cites, as the candidate's own words.
  const answerOf = new Map<number, number[]>();
  let run: number[] = [];
  for (const l of ctx.lines) {
    if (l.side === 'candidate') { run.push(l.seq); answerOf.set(l.seq, run); } else run = [];
  }
  const cited = new Set([...found.values()].flatMap((list) => list.filter((x) => !x.work).map((x) => x.seq)));
  for (const id of ctx.competencyIds) {
    const list = found.get(id);
    if (!list?.length) continue;
    for (const seq of [...new Set(list.flatMap((x) => (x.work ? [] : answerOf.get(x.seq) ?? [])))].sort((a, b) => a - b)) {
      if (list.length >= MAX_CLAIMS_PER_COMPETENCY) break;
      const line = bySeq.get(seq)!;
      const quote = quoteOfLine(line.text);
      if (cited.has(seq) || !quote || PERSONAL.some((r) => r.test(quote)) || addressesMilo(line.text) || courtesyOnly(line.text)) continue;
      list.push({ text: SAME_ANSWER_TEXT, seq, quote });
      cited.add(seq);
    }
  }

  // Kit order; a competency with no claim left is not covered, whatever the model said.
  const out: RecapCompetency[] = [];
  const uncovered: string[] = [];
  for (const id of ctx.competencyIds) {
    const evidence = found.get(id);
    if (evidence?.length) out.push({ id, evidence });
    else uncovered.push(id);
  }
  return { ok: true, recap: { competencies: out, notCovered: uncovered }, droppedClaims };
}

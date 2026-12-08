// What the scorecard shows at a glance (docs/interviews-tenant-plan.md, "Milo's recommendation on the scorecard"):
// each rating as stars on the kit's own 1 to 4 scale, each piece of Milo's evidence as the quote itself, and Milo's
// recommendation (Advance, Inconclusive, Don't advance) as a deterministic rule over the interviewers' ratings and how much of
// the round the recap's evidence covers. No model is asked: the rule reads what the people rated and what the
// transcript holds, and the panel decides.

import type { RecapClaim } from './interviewsScorecard.ts';

/** The kit's scale: every competency is rated 1 to 4 (lib/interviewsScorecard.ts `Rating`). */
export const SCALE_MAX = 4;

/** The rating as stars, filled then empty: 3 → "★★★☆". Out-of-range values are clamped. */
export function starsOf(rating: number, of: number = SCALE_MAX): string {
  const n = Math.max(0, Math.min(of, Math.round(rating)));
  return '★'.repeat(n) + '☆'.repeat(of - n);
}

/** "3 of 4", or "3.5 of 4" for a pooled average. */
export const ratingWords = (rating: number, of: number = SCALE_MAX): string => `${oneDecimal(rating)} of ${of}`;

const oneDecimal = (n: number): string => (Math.round(n * 10) / 10).toString();

// ── the evidence rows ───────────────────────────────────────────────────────

/**
 * The stand-in recap's reporting sentences (middleware lib/interviews/recap model.ts ANSWER_TEXT and parse.ts
 * SAME_ANSWER_TEXT): they say only that the line was an answer, so a row never repeats them.
 */
const GENERIC = /^the candidate (also )?said this( in answer to the question| in the same answer)?\.?$/i;
/** The stand-in's sentences for the work at the end (recap model.ts WORK_TEXT, row C-8): the row's label already says which work. */
const GENERIC_WORK = /^(?:the final pad holds this code|this run printed this|the final board shows this)\.?$/i;

export const isGenericClaim = (text: string): boolean => {
  const t = text.replace(/\s+/g, ' ').trim();
  return GENERIC.test(t) || GENERIC_WORK.test(t);
};

/** How long the one-line quote in a row may be before it is cut. */
export const ROW_QUOTE_CHARS = 110;

export interface EvidenceRow {
  /** The quote, cut to one line at a word boundary with "…" when longer. */
  quote: string;
  /** "Line 12": where the quote sits in the transcript. */
  where: string;
  seq: number;
  /** The whole quote, only when the row had to cut it. */
  fullQuote: string | null;
  /** Milo's own statement, only when it says more than that the line was an answer. */
  context: string | null;
  /** True when there is anything to expand. */
  expandable: boolean;
}

export function evidenceRow(claim: RecapClaim, max: number = ROW_QUOTE_CHARS): EvidenceRow {
  const full = claim.source.quote.replace(/\s+/g, ' ').trim();
  let quote = full;
  if (full.length > max) {
    const cut = full.slice(0, max);
    const space = cut.lastIndexOf(' ');
    quote = `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '')}…`;
  }
  const text = claim.text.replace(/\s+/g, ' ').trim();
  const context = text && !isGenericClaim(text) && text.toLowerCase() !== full.toLowerCase() ? text : null;
  const fullQuote = quote === full ? null : full;
  const src = claim.source;
  // A statement on the work at the end (the pad, a run, the board) is placed by its label, not a line (row C-8).
  const where = src.kind === 'transcript' ? `Line ${src.seq}` : src.label;
  return { quote, where, seq: src.kind === 'transcript' ? src.seq : 0, fullQuote, context, expandable: fullQuote !== null || context !== null };
}

// ── Milo's recommendation ───────────────────────────────────────────────────

/** What Milo may recommend: the pill's three outcomes. */
export type MiloRecommendation = 'advance' | 'inconclusive' | 'dont-advance';
export type MiloAdviceOutcome = MiloRecommendation | 'not-enough';

export const MILO_ADVICE_LABELS: Readonly<Record<MiloRecommendation, string>> = {
  advance: 'Advance', inconclusive: 'Inconclusive', 'dont-advance': 'Don\'t advance',
};

/** The library Chip tone of each pill: green, yellow, red. No recommendation shows no pill. */
export const MILO_ADVICE_TONES: Readonly<Record<MiloRecommendation, 'success' | 'warning' | 'danger'>> = {
  advance: 'success', inconclusive: 'warning', 'dont-advance': 'danger',
};

/** A recommendation (its pill and at most two reasons, the deciding one first), or none and the one reason why, as the server sends it. */
export type MiloAdvice =
  | { outcome: MiloRecommendation; label: string; tone: 'success' | 'warning' | 'danger'; reasons: [string] | [string, string] }
  | { outcome: 'not-enough'; reasons: [string] };

/** What a submitted version keeps: the advice its author was shown as they submitted, with the rule that made it. */
export type StoredMiloAdvice = MiloAdvice & { rule: string };

/**
 * The line a debrief shows under a version that kept one (ledger C-9): what Milo recommended to its author as they
 * submitted, then the deciding reason. "Milo recommended Advance to Dana Ortiz on version 2: Rated 3.5 of 4 on average…".
 */
export function adviceShownLine(author: string, version: number, advice: MiloAdvice): string {
  const on = version > 1 ? ` on version ${version}` : '';
  return advice.outcome === 'not-enough'
    ? `Milo had no recommendation for ${author}${on}: ${advice.reasons[0]}`
    : `Milo recommended ${advice.label} to ${author}${on}: ${advice.reasons[0]}`;
}

/** The sentence's ending under a recommendation: where it comes from, and who decides. */
export const ADVICE_SOURCES = 'From the panel\'s ratings and the transcript evidence; the panel decides.';

/**
 * What the scorecard shows (docs/interviews-tenant-plan.md, "Milo's recommendation on the scorecard"): a recommendation
 * reads "Milo recommends" with its pill and one sentence, the deciding reason then where it comes from and that the panel
 * decides; with none, the heading says Milo has no recommendation yet, and the sentence says why.
 */
export function adviceWords(advice: MiloAdvice): { heading: string; pill: { label: string; tone: 'success' | 'warning' | 'danger' } | null; sentence: string } {
  if (advice.outcome === 'not-enough') return { heading: 'Milo has no recommendation yet', pill: null, sentence: advice.reasons[0] };
  return { heading: 'Milo recommends', pill: { label: advice.label, tone: advice.tone }, sentence: `${advice.reasons[0]} ${ADVICE_SOURCES}` };
}

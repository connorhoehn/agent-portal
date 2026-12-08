// Whether the scorecard page shows "Milo recommends" (ledger row C-9, decision of 28 November). The advice is computed on
// the server and kept with each scorecard version, but the one notice candidates accept says the assistant does not recommend,
// so it is off until the notice covers it (C-27). INTERVIEWS_MILO_RECOMMENDATION: `on` or
// `off`; anything else (or nothing) is off. Read on every request; never throws. Read-only in Settings.
export const MILO_RECOMMENDATION_SETTING = 'INTERVIEWS_MILO_RECOMMENDATION';

/** True only when the deployment sets the value to `on`. */
export function miloRecommendationShown(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[MILO_RECOMMENDATION_SETTING]?.trim().toLowerCase() === 'on';
}

// ── the rule (moved here from the portal, ledger C-9) ───────────────────────
// Milo's recommendation (Advance, Inconclusive, Don't advance) is a deterministic rule over the interviewers' ratings and
// how much of the round the recap's evidence covers. No model is asked: the rule reads what the people rated and what the
// transcript holds, and the panel decides. The server computes it: the scorecard page reads it (and, while someone
// rates, asks for it with their draft ratings), and each submitted version keeps the one its author was shown.

/** Names this rule; stored with each version so a later change to the rule never rewrites what was shown. */
export const MILO_ADVICE_RULE = 'milo-advice-2026-12-08';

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

/** A recommendation (its pill and at most two reasons, the deciding one first), or none and the one reason why. */
export type MiloAdvice =
  | { outcome: MiloRecommendation; label: string; tone: 'success' | 'warning' | 'danger'; reasons: [string] | [string, string] }
  | { outcome: 'not-enough'; reasons: [string] };

/** What a submitted version keeps: the advice its author was shown when they submitted, with the rule that made it. */
export type StoredMiloAdvice = MiloAdvice & { rule: string };

/** Below this average a competency is under the bar (1 is "does not meet", 2 "partly meets"). */
export const LOW_BELOW = 2;
/** At or above this overall average, with nothing under the bar and every competency evidenced, Milo says Advance. */
export const ADVANCE_FROM = 3;
/** Below this overall average, or with two or more competencies under the bar, Milo says Don't advance. */
export const DONT_ADVANCE_BELOW = 2.25;
const SCALE_MAX = 4;

const oneDecimal = (n: number): string => (Math.round(n * 10) / 10).toString();
const ratingWords = (rating: number): string => `${oneDecimal(rating)} of ${SCALE_MAX}`;
const names = (xs: ReadonlyArray<{ name: string }>): string => xs.length <= 2 ? xs.map((x) => x.name).join(' and ') : `${xs.slice(0, -1).map((x) => x.name).join(', ')} and ${xs[xs.length - 1]!.name}`;

/** Each competency's ratings across the scorecards given (one per interviewer, latest version). */
export function pooledRatings(cards: ReadonlyArray<{ ratings: ReadonlyArray<{ competencyId: string; rating: number }> }>): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const card of cards) for (const r of card.ratings) (out[r.competencyId] ??= []).push(r.rating);
  return out;
}

/**
 * Is the lead's scorecard in? Their submitted card among `cards` (this round's), or, while someone rates, their own
 * draft when the one rating holds the lead's seat. A panelist's card or draft alone never is.
 */
export function leadCardIn(input: { leadId: string; draftingSeat: 'lead' | 'panel' | null; cards: ReadonlyArray<{ interviewerId: string }> }): boolean {
  return input.draftingSeat === 'lead' || input.cards.some((c) => c.interviewerId === input.leadId);
}

/** The recap as the rule reads it: whether it is ready, and the competencies it holds evidence for. */
export interface AdviceRecap { state: string; competencies: ReadonlyArray<{ id: string; evidence: readonly unknown[] }> }

/**
 * The rule, in order:
 * 0. The lead's scorecard not in yet (leadCardIn): no recommendation.
 * 1. No ready recap, a required competency nobody rated, or evidence for fewer than half the required competencies:
 *    not enough evidence, and no recommendation.
 * 2. Each competency's score is the average of its ratings; the overall score is the average of those.
 * 3. Don't advance: overall under 2.25, or two or more competencies under 2.
 * 4. Advance: overall 3 or more, no competency under 2, and evidence for every required competency.
 * 5. Otherwise Inconclusive.
 * At most two reasons, the deciding one first.
 */
export function miloAdvice(input: {
  required: ReadonlyArray<{ id: string; name: string }>;
  ratings: Readonly<Record<string, readonly number[]>>;
  recap: AdviceRecap | null;
  leadIn: boolean;
}): MiloAdvice {
  const out = (outcome: MiloRecommendation, first: string, second?: string): MiloAdvice => (
    { outcome, label: MILO_ADVICE_LABELS[outcome], tone: MILO_ADVICE_TONES[outcome], reasons: second === undefined ? [first] : [first, second] });
  const none = (reason: string): MiloAdvice => ({ outcome: 'not-enough', reasons: [reason] });
  const { required, ratings, recap } = input;
  if (required.length === 0) return none('This round has no competencies to weigh.');
  if (!input.leadIn) return none('The lead interviewer\'s scorecard is not in yet.');
  if (!recap || recap.state !== 'ready') return none('Milo has no recap of the transcript for this round, so there is no evidence to weigh.');
  const unrated = required.filter((c) => !(ratings[c.id]?.length));
  if (unrated.length) return none(`${names(unrated)} ${unrated.length === 1 ? 'is' : 'are'} not rated yet.`);
  const evidenced = (id: string) => (recap.competencies.find((c) => c.id === id)?.evidence.length ?? 0) > 0;
  const uncovered = required.filter((c) => !evidenced(c.id));
  const covered = required.length - uncovered.length;
  if (covered * 2 < required.length) {
    return none(`The transcript has evidence for only ${covered} of ${required.length} competencies.`);
  }
  const scored = required.map((c) => { const rs = ratings[c.id]!; return { ...c, score: rs.reduce((a, b) => a + b, 0) / rs.length }; });
  const overall = scored.reduce((a, c) => a + c.score, 0) / scored.length;
  const low = scored.filter((c) => c.score < LOW_BELOW);
  const average = `Rated ${ratingWords(overall)} on average across ${scored.length} ${scored.length === 1 ? 'competency' : 'competencies'}.`;
  if (overall < DONT_ADVANCE_BELOW || low.length >= 2) {
    return low.length ? out('dont-advance', `Below the bar on ${names(low)}.`, average) : out('dont-advance', average);
  }
  if (overall >= ADVANCE_FROM && low.length === 0 && uncovered.length === 0) {
    const best = [...scored].sort((a, b) => b.score - a.score)[0]!;
    return out('advance', average, `Strongest on ${best.name} (${ratingWords(best.score)}), with evidence for every competency.`);
  }
  const why: string[] = [];
  if (low.length) why.push(`Below the bar on ${names(low)}.`);
  if (uncovered.length) why.push(`No evidence in the transcript for ${names(uncovered)}.`);
  why.push(average);
  return out('inconclusive', why[0]!, why[1]);
}

/** A stored advice read back from a row: null unless it has an outcome this rule knows and at least one reason. */
export function storedMiloAdviceOf(v: unknown): StoredMiloAdvice | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const reasons = Array.isArray(o['reasons']) ? o['reasons'].filter((r): r is string => typeof r === 'string').slice(0, 2) : [];
  const rule = typeof o['rule'] === 'string' ? o['rule'] : MILO_ADVICE_RULE;
  if (!reasons.length) return null;
  if (o['outcome'] === 'not-enough') return { outcome: 'not-enough', reasons: [reasons[0]!], rule };
  const outcome = o['outcome'] as MiloRecommendation;
  if (!(outcome in MILO_ADVICE_LABELS)) return null;
  return { outcome, label: MILO_ADVICE_LABELS[outcome], tone: MILO_ADVICE_TONES[outcome], reasons: reasons as [string] | [string, string], rule };
}

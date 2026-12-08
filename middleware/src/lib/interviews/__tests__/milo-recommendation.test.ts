// Milo's recommendation rule on the server (ledger C-9; moved from the portal's lib/interviewsMiloAdvice.ts): each outcome,
// the lead's card, pooled ratings, and a stored advice read back from a row.
import { MILO_ADVICE_LABELS, MILO_ADVICE_RULE, MILO_ADVICE_TONES, leadCardIn, miloAdvice, pooledRatings, storedMiloAdviceOf } from '../milo-recommendation.js';

const eq = (a: unknown, b: unknown): void => { expect(a).toBe(b); };
const eqDeep = (a: unknown, b: unknown): void => { expect(a).toEqual(b); };
const REQ = [{ id: 'a', name: 'Ownership' }, { id: 'b', name: 'Clarity' }, { id: 'c', name: 'Testing' }, { id: 'd', name: 'Design' }];
const claim = { text: 'The candidate said this in answer to the question.' };
const recapFor = (ids: string[]) => ({ state: 'ready' as const, competencies: REQ.map((c) => ({ id: c.id, evidence: ids.includes(c.id) ? [claim] : [] })) });
const all = recapFor(['a', 'b', 'c', 'd']);
const r = (a: number, b: number, c: number, d: number) => ({ a: [a], b: [b], c: [c], d: [d] });

test('Advance: high ratings, nothing under the bar, evidence for every competency', () => {
  const a = miloAdvice({ required: REQ, ratings: r(4, 3, 3, 4), recap: all, leadIn: true });
  eq(a.outcome, 'advance');
  eq((a as { label?: string }).label, 'Advance');
  eq((a as { tone?: string }).tone, 'success');
  eqDeep(a.reasons, ['Rated 3.5 of 4 on average across 4 competencies.', 'Strongest on Ownership (4 of 4), with evidence for every competency.']);
});

test('Inconclusive: high ratings but a competency without evidence', () => {
  const a = miloAdvice({ required: REQ, ratings: r(4, 3, 3, 4), recap: recapFor(['a', 'b', 'c']), leadIn: true });
  eq(a.outcome, 'inconclusive');
  eq((a as { tone?: string }).tone, 'warning');
  eq(a.reasons[0], 'No evidence in the transcript for Design.');
  eq(a.reasons.length, 2);
});

test('Inconclusive: middling ratings, or one competency under the bar', () => {
  eq(miloAdvice({ required: REQ, ratings: r(3, 2, 3, 2), recap: all, leadIn: true }).outcome, 'inconclusive');
  const one = miloAdvice({ required: REQ, ratings: r(4, 1, 4, 4), recap: all, leadIn: true });
  eq(one.outcome, 'inconclusive');
  eq(one.reasons[0], 'Below the bar on Clarity.');
});

test("Don't advance: a low average, or two competencies under the bar", () => {
  const low = miloAdvice({ required: REQ, ratings: r(2, 2, 2, 2), recap: all, leadIn: true });
  eq(low.outcome, 'dont-advance');
  eq((low as { label?: string }).label, 'Don\'t advance');
  eq((low as { tone?: string }).tone, 'danger');
  eqDeep(low.reasons, ['Rated 2 of 4 on average across 4 competencies.']);
  const two = miloAdvice({ required: REQ, ratings: r(1, 1, 4, 4), recap: all, leadIn: true });
  eq(two.outcome, 'dont-advance');
  eq(two.reasons[0], 'Below the bar on Ownership and Clarity.');
});

test('not enough evidence: no recap, an unrated competency, or evidence for under half', () => {
  const none = miloAdvice({ required: REQ, ratings: r(4, 4, 4, 4), recap: null, leadIn: true });
  eq(none.outcome, 'not-enough');
  // No recommendation carries no pill: no label and no tone.
  eqDeep(Object.keys(none).sort(), ['outcome', 'reasons']);
  eq(miloAdvice({ required: REQ, ratings: r(4, 4, 4, 4), recap: { state: 'no-transcript', competencies: [] }, leadIn: true }).outcome, 'not-enough');
  const unrated = miloAdvice({ required: REQ, ratings: { a: [4], b: [4] }, recap: all, leadIn: true });
  eq(unrated.outcome, 'not-enough');
  eq(unrated.reasons[0], 'Testing and Design are not rated yet.');
  const thin = miloAdvice({ required: REQ, ratings: r(4, 4, 4, 4), recap: recapFor(['a']), leadIn: true });
  eq(thin.outcome, 'not-enough');
  eq(thin.reasons[0], 'The transcript has evidence for only 1 of 4 competencies.');
  // Exactly half evidenced is enough to recommend (at most Inconclusive, since two lack evidence).
  eq(miloAdvice({ required: REQ, ratings: r(4, 4, 4, 4), recap: recapFor(['a', 'b']), leadIn: true }).outcome, 'inconclusive');
});

test('pooled ratings average across interviewers', () => {
  const pooled = pooledRatings([{ ratings: [{ competencyId: 'a', rating: 4 }] }, { ratings: [{ competencyId: 'a', rating: 1 }, { competencyId: 'b', rating: 3 }] }]);
  eqDeep(pooled, { a: [4, 1], b: [3] });
  // Ownership averages 2.5: not under the bar.
  eq(miloAdvice({ required: REQ.slice(0, 2), ratings: pooled, recap: all, leadIn: true }).outcome, 'inconclusive');
});

test('no recommendation until the lead\'s scorecard is in: a panelist\'s card alone never yields one', () => {
  const panelOnly = miloAdvice({ required: REQ, ratings: r(4, 4, 4, 4), recap: all, leadIn: false });
  eq(panelOnly.outcome, 'not-enough');
  eq(panelOnly.reasons[0], 'The lead interviewer\'s scorecard is not in yet.');
  eq(miloAdvice({ required: REQ, ratings: r(4, 4, 4, 4), recap: all, leadIn: true }).outcome, 'advance');
});

test('the lead\'s card is in: their submitted card on this round, or their own draft while the lead rates', () => {
  const wen = { interviewerId: 'u-wen' };
  const hugo = { interviewerId: 'u-hugo' };
  eq(leadCardIn({ leadId: 'u-wen', draftingSeat: null, cards: [hugo] }), false);
  eq(leadCardIn({ leadId: 'u-wen', draftingSeat: null, cards: [hugo, wen] }), true);
  // A panelist's draft is not the lead's; the lead's own draft is.
  eq(leadCardIn({ leadId: 'u-wen', draftingSeat: 'panel', cards: [] }), false);
  eq(leadCardIn({ leadId: 'u-wen', draftingSeat: 'panel', cards: [wen] }), true);
  eq(leadCardIn({ leadId: 'u-wen', draftingSeat: 'lead', cards: [] }), true);
});

test('the pill has three labels and a tone each; there is no label for no recommendation', () => {
  eqDeep(MILO_ADVICE_LABELS, { advance: 'Advance', inconclusive: 'Inconclusive', 'dont-advance': 'Don\'t advance' });
  eqDeep(MILO_ADVICE_TONES, { advance: 'success', inconclusive: 'warning', 'dont-advance': 'danger' });
});

test('a stored advice reads back with its label and tone, and anything malformed reads as none', () => {
  const kept = { ...miloAdvice({ required: REQ, ratings: r(4, 3, 3, 4), recap: all, leadIn: true }), rule: MILO_ADVICE_RULE };
  eqDeep(storedMiloAdviceOf(JSON.parse(JSON.stringify(kept))), kept);
  eqDeep(storedMiloAdviceOf({ outcome: 'not-enough', reasons: ['The lead interviewer\'s scorecard is not in yet.'], rule: MILO_ADVICE_RULE }),
    { outcome: 'not-enough', reasons: ['The lead interviewer\'s scorecard is not in yet.'], rule: MILO_ADVICE_RULE });
  eq(storedMiloAdviceOf(null), null);
  eq(storedMiloAdviceOf({ outcome: 'hire', reasons: ['x'] }), null);
  eq(storedMiloAdviceOf({ outcome: 'advance', reasons: [] }), null);
});

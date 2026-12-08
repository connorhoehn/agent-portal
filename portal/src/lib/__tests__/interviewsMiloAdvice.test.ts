// The scorecard at a glance (lib/interviewsMiloAdvice.ts): stars on the kit's 1 to 4 scale, evidence rows that show
// the quote and expand only when there is more, and Milo's recommendation in words (the rule is the server's: middleware
// lib/interviews/__tests__/milo-recommendation.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MILO_ADVICE_LABELS, MILO_ADVICE_TONES, adviceShownLine, adviceWords, evidenceRow, isGenericClaim, ratingWords, starsOf, type MiloAdvice } from '../interviewsMiloAdvice.ts';

const claim = (seq: number, quote = 'I paged the on-call lead.') => ({ text: 'The candidate said this in answer to the question.', source: { kind: 'transcript' as const, seq, quote } });
// As the server sends them (middleware lib/interviews/milo-recommendation.ts miloAdvice).
const ADVANCE: MiloAdvice = { outcome: 'advance', label: 'Advance', tone: 'success', reasons: ['Rated 3.5 of 4 on average across 4 competencies.', 'Strongest on Ownership (4 of 4), with evidence for every competency.'] };
const NONE: MiloAdvice = { outcome: 'not-enough', reasons: ['The lead interviewer\'s scorecard is not in yet.'] };

test('stars and words on the 1 to 4 scale', () => {
  assert.equal(starsOf(3), '★★★☆');
  assert.equal(starsOf(1), '★☆☆☆');
  assert.equal(starsOf(9), '★★★★');
  assert.equal(starsOf(3.5), '★★★★');
  assert.equal(ratingWords(3), '3 of 4');
  assert.equal(ratingWords(3.25), '3.3 of 4');
});

test('an evidence row is the quote with its line; the generic sentence never shows', () => {
  const row = evidenceRow(claim(7));
  assert.equal(row.quote, 'I paged the on-call lead.');
  assert.equal(row.where, 'Line 7');
  assert.equal(row.context, null);
  assert.equal(row.fullQuote, null);
  assert.equal(row.expandable, false);
  assert.equal(isGenericClaim('The candidate also said this in the same answer.'), true);
  assert.equal(isGenericClaim('Describes splitting the incident work between two people.'), false);
});

test('an evidence row expands only for a cut quote or a statement that adds something', () => {
  const long = 'We had the payments queue backing up on a Friday night, so I paged the on-call lead, split the work between the two of us and wrote the timeline as we went.';
  const cut = evidenceRow(claim(3, long));
  assert.ok(cut.quote.endsWith('…'));
  assert.ok(cut.quote.length <= 111);
  assert.equal(cut.fullQuote, long);
  assert.equal(cut.expandable, true);
  const said = evidenceRow({ text: 'Describes splitting the incident work.', source: { kind: 'transcript', seq: 2, quote: 'Short.' } });
  assert.equal(said.context, 'Describes splitting the incident work.');
  assert.equal(said.expandable, true);
  const same = evidenceRow({ text: 'Short.', source: { kind: 'transcript', seq: 2, quote: 'Short.' } });
  assert.equal(same.expandable, false);
});

test('the words: "Milo recommends" and the pill with one sentence that names the sources and says the panel decides; none without that heading', () => {
  const advance = adviceWords(ADVANCE);
  assert.deepEqual(advance, {
    heading: 'Milo recommends', pill: { label: 'Advance', tone: 'success' },
    sentence: 'Rated 3.5 of 4 on average across 4 competencies. From the panel\'s ratings and the transcript evidence; the panel decides.',
  });
  const none = adviceWords(NONE);
  assert.deepEqual(none, { heading: 'Milo has no recommendation yet', pill: null, sentence: 'The lead interviewer\'s scorecard is not in yet.' });
});

test('a statement on the work at the end is placed by its label, and the stand-in sentence is not repeated (row C-8)', () => {
  const pad = evidenceRow({ text: 'The final pad holds this code.', source: { kind: 'pad', label: 'Final pad (Python)', quote: 'seen = {}' } });
  assert.equal(pad.where, 'Final pad (Python)');
  assert.equal(pad.context, null);
  assert.equal(isGenericClaim('This run printed this.'), true);
  const run = evidenceRow({ text: 'Run 3 printed the pair of indices.', source: { kind: 'run', label: 'Run 3', quote: '[0, 1]' } });
  assert.equal(run.where, 'Run 3');
  assert.equal(run.context, 'Run 3 printed the pair of indices.');
});

test('the debrief line says what Milo recommended to the author as they submitted, and on which version (ledger C-9)', () => {
  assert.equal(adviceShownLine('Wen Li', 1, ADVANCE), 'Milo recommended Advance to Wen Li: Rated 3.5 of 4 on average across 4 competencies.');
  assert.equal(adviceShownLine('Wen Li', 2, NONE), 'Milo had no recommendation for Wen Li on version 2: The lead interviewer\'s scorecard is not in yet.');
});

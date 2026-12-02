// AT-6 (audit AS-29): how a story's review and its history read on the card.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { revisionSentence, storyDecisionSentence } from '../assessmentFormat.ts';

test('a draft has no decision line; accepted and discarded name who, when and why', () => {
  assert.equal(storyDecisionSentence({ review_state: 'draft' }), null);
  assert.equal(
    storyDecisionSentence({ review_state: 'accepted', decided_by_name: 'Jonas Lindqvist', decided_at: '2026-12-02T10:00:00Z' }),
    "Accepted by Jonas Lindqvist on 2 Dec 2026. This is the team's story for this entry.",
  );
  assert.equal(
    storyDecisionSentence({ review_state: 'discarded', decided_by_name: 'Farah Osei', decided_at: '2026-12-02T10:00:00Z', discard_reason: 'Already attached' }),
    'Discarded by Farah Osei on 2 Dec 2026: Already attached.',
  );
});

test('a history line says whether the version was edited in place or revised by the agent', () => {
  const base = { title: 't', markdown: 'm', revised_by_name: 'Asha Nair', revised_at: '2026-12-02T10:00:00Z' };
  assert.match(revisionSentence({ ...base, instruction: null }, 1), /Version 1, replaced on 2 Dec 2026 when Asha Nair edited it in place/);
  assert.match(revisionSentence({ ...base, instruction: 'Shorter' }, 2), /asked the agent: "Shorter"/);
});

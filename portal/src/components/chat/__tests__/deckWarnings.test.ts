// Run with:  cd portal && node --test 'src/components/chat/__tests__/deckWarnings.test.ts'
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatDeckWarnings } from '../deckWarnings.ts';

test('layout findings fold into one sentence with no ids or points', () => {
  const out = chatDeckWarnings([
    'Slide 5 (topic-3) bullet 2: 3 lines need 85.8pt of a 69.86pt region',
    'Slide 2 (overview) standfirst: 5 lines need 120pt of a 90pt region',
    'Slide 5 (topic-3) title: 2 lines need 80pt of a 60pt region',
    'Two messages could not be quoted and were left out.',
  ]);
  assert.deepEqual(out, ['Two messages could not be quoted and were left out.', 'Slides 2 and 5 have more text than fits. Open the deck to shorten them.']);
});

test('no findings, nothing added', () => {
  assert.deepEqual(chatDeckWarnings([]), []);
});

// Ledger W-4, audit WP-9: the Designs page says where designs come from, and a
// design is commented on in its own page thread.
// Run with:  cd portal && node --test 'src/pages/designs/__tests__/designDiscussion.test.ts'

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESIGNS_ORIGIN, designChannel } from '../designFormat.ts';

test('a design discussion is the orgiq:design family thread, one per design', () => {
  assert.equal(designChannel('des-auth-rotation'), 'orgiq:design:des-auth-rotation');
});

test('the Designs page says designs are opened by agents, not here', () => {
  assert.match(DESIGNS_ORIGIN, /agents open/i);
  assert.match(DESIGNS_ORIGIN, /cannot be started here/i);
});

// UX walk, 9 November 2026, defect 22: the Proposals pane with
// nothing open say what fills them and offer the one action that does.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { proposalsEmpty } from '../emptyPick.ts';

const href = (id: string) => `/x/${id}`;

test('proposals: the first open one, else the latest decided one, else the library', () => {
  assert.deepEqual(proposalsEmpty([{ id: 'd1', groupId: 'decided' }, { id: 'o1', groupId: 'open' }], href, '/lib').action, { label: 'Open the first open proposal', href: '/x/o1' });
  const decided = proposalsEmpty([{ id: 'd1', groupId: 'decided' }], href, '/lib');
  assert.equal(decided.title, 'Nothing to review');
  assert.deepEqual(decided.action, { label: 'Open the latest proposal', href: '/x/d1' });
  const none = proposalsEmpty([], href, '/lib');
  assert.equal(none.title, 'No proposals yet');
  assert.match(none.description, /suggests an edit from the runbook's page/);
  assert.deepEqual(none.action, { label: 'Open the runbook library', href: '/lib' });
});

// Ledger W-10: Runbooks and Runbook proposals open on the most recent item; the placeholder is only for an empty list.
test('the most recent item is the one a list opens on, and an empty list has none', async () => {
  const { mostRecentId } = await import('../emptyPick.ts');
  assert.equal(mostRecentId([{ id: 'a', at: '2026-11-01T00:00:00Z' }, { id: 'b', at: '2026-11-20T00:00:00Z' }, { id: 'c', at: '2026-11-10T00:00:00Z' }]), 'b');
  assert.equal(mostRecentId([]), null);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { myWorkEmptyMessage } from '../myWorkModel.ts';

test('the empty message names a missing person link only when the session says unlinked', () => {
  assert.match(myWorkEmptyMessage(false, false), /not linked to a person/);
  assert.equal(myWorkEmptyMessage(false, true), 'Nothing is assigned to you right now. To take something on, open an initiative and ask its composer, for example "assign the logout bug to me".');
  assert.equal(myWorkEmptyMessage(false, null), 'Nothing is assigned to you right now. To take something on, open an initiative and ask its composer, for example "assign the logout bug to me".');
  assert.equal(myWorkEmptyMessage(true, false), 'No open work item matches these filters.');
});

test('the My work composer searches, filters by status and opens by key or exact title (AG-16)', async () => {
  const { MY_WORK_GRAMMAR, matchesMyWork, resolveMyWorkTarget } = await import('../myWorkModel.ts');
  const { parseCollectionCommand } = await import('../../../components/collections/collectionCommands.ts');
  const a = { id: 'wi-1', key: 'ORG-AUTH-2', projectId: 'p-auth', projectName: 'Auth Migration', type: 'story', title: 'Rotate signing keys', status: 'in_review', updatedAt: '2026-12-01T00:00:00Z' };
  const b = { ...a, id: 'wi-2', key: 'ORG-COST-2', projectName: 'Observability Platform', title: 'Trace sampling', status: 'open' };
  assert.equal(matchesMyWork(a, 'auth'), true);
  assert.equal(matchesMyWork(b, 'auth'), false);
  assert.deepEqual(parseCollectionCommand('show in review work items', MY_WORK_GRAMMAR), { kind: 'filter', value: 'in_review' });
  assert.equal(resolveMyWorkTarget('org-cost-2', [a, b]).id, 'wi-2');
  assert.equal(resolveMyWorkTarget('Rotate signing keys', [a, b]).id, 'wi-1');
  assert.throws(() => resolveMyWorkTarget('nothing', [a, b]));
});

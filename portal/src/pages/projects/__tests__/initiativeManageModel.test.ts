import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initiativeManageView, closedLine } from '../initiativeManageModel.ts';
import { groupIdOf } from '../initiativeListModel.ts';
import { STATUS_LABELS } from '../projectFormat.ts';

const base = { id: 'p-a', name: 'A', status: 'in_progress', closure: null };

test('the page offers exactly what the read says this person may do (W-4)', () => {
  assert.deepEqual(initiativeManageView({ ...base, manage: { edit: true, close: true } }), { rename: true, close: true, reopen: false, closed: false });
  assert.deepEqual(initiativeManageView({ ...base, manage: { edit: true, close: false } }), { rename: true, close: false, reopen: false, closed: false });
  assert.deepEqual(initiativeManageView({ ...base, manage: { edit: false, close: false } }), { rename: false, close: false, reopen: false, closed: false });
  // An older middleware with no `manage` offers nothing.
  assert.deepEqual(initiativeManageView(base), { rename: false, close: false, reopen: false, closed: false });
});

test('a closed initiative offers reopen, not close or rename, and says who closed it and why', () => {
  const closed = { ...base, status: 'closed', manage: { edit: true, close: true }, closure: { at: '2026-12-01T10:00:00Z', byName: 'Vera Green', reason: 'Folded into Platform' } };
  assert.deepEqual(initiativeManageView(closed), { rename: false, close: false, reopen: true, closed: true });
  assert.equal(closedLine(closed.closure), 'Closed by Vera Green on Dec 1, 2026: Folded into Platform');
});

test('the list folds closed initiatives into their own group and labels them', () => {
  assert.equal(groupIdOf('closed'), 'closed');
  assert.equal(STATUS_LABELS['closed'], 'Closed');
});

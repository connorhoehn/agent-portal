import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sprintManageView, datesError } from '../sprintManageModel.ts';

test('a sprint shows the controls its read grants, by status (W-4, WP-7)', () => {
  assert.deepEqual(sprintManageView({ status: 'planned', manage: { edit: true } }), { edit: true, start: true, complete: false });
  assert.deepEqual(sprintManageView({ status: 'active', manage: { edit: true } }), { edit: true, start: false, complete: true });
  assert.deepEqual(sprintManageView({ status: 'done', manage: { edit: true } }), { edit: false, start: false, complete: false });
  assert.deepEqual(sprintManageView({ status: 'active', manage: { edit: false } }), { edit: false, start: false, complete: false });
  assert.deepEqual(sprintManageView({ status: 'active' }), { edit: false, start: false, complete: false });
});

test('dates are checked before they are sent', () => {
  assert.equal(datesError('2026-12-01', '2026-12-14'), null);
  assert.match(datesError('2026-12-14', '2026-12-01')!, /after the start/);
  assert.match(datesError('', '2026-12-01')!, /both dates/);
});

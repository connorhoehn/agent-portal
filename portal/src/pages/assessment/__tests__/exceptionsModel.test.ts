// AT-1: the N/A exceptions dialog (AS-24).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXCEPTION_REASON_LAYOUT } from '../dashboard/exceptionsModel.ts';

test('AS-24: the Reason column wraps to two lines and is cut, so the actions stay in view', () => {
  assert.deepEqual(EXCEPTION_REASON_LAYOUT, { truncate: true, wrap: 'two-lines' });
});

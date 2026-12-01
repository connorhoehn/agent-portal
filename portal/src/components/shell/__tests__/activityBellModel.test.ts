// Run with:  cd portal && node --test src/components/shell/__tests__/activityBellModel.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerBellEntries } from '../activityBellModel.ts';

const item = (id: string, tenant?: string) => ({ id, ...(tenant ? { payload: { tenant } } : {}) });
const inbox = [item('w1', 'orgiq'), item('s1', 'social'), item('a1', 'access'), item('x1'), item('p1', 'pipelines')];
const granted = new Set(['orgiq', 'social', 'access']);

test("Work's header bell lists Work's items, not Social's or another tenant's (S-1, CM-5)", () => {
  assert.deepEqual(headerBellEntries(inbox, 'orgiq', granted).map((e) => e.id), ['w1']);
});

test("each tenant's header bell lists its own items", () => {
  assert.deepEqual(headerBellEntries(inbox, 'social', granted).map((e) => e.id), ['s1']);
  assert.deepEqual(headerBellEntries(inbox, 'access', granted).map((e) => e.id), ['a1']);
});

test('an item in a tenant this session no longer holds is never listed', () => {
  assert.deepEqual(headerBellEntries(inbox, 'pipelines', granted).map((e) => e.id), []);
});

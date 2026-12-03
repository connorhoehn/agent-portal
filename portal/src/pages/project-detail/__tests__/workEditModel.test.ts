import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemFieldReadOnly, ASSIGNEE_ONLY_REASON, ROLE_READ_ONLY_REASON, statusChoices } from '../workEditModel.ts';

const GRANT = { personId: 'p-theo', assigneeFields: ['status', 'priority', 'title', 'description', 'labels', 'prUrl', 'prStatus'] };

test('W-5: the assignee changes the fields of their own work and reads the rest with why', () => {
  const ro = itemFieldReadOnly({ canEdit: false, assigneeId: 'p-theo', workEdit: GRANT });
  for (const f of ['status', 'priority', 'description']) assert.equal(ro(f), undefined, f);
  for (const f of ['storyPoints', 'assigneeId', 'sprintId']) assert.equal(ro(f), ASSIGNEE_ONLY_REASON, f);
});

test('W-5: a member on someone else\'s item, or with no person, reads every field', () => {
  assert.equal(itemFieldReadOnly({ canEdit: false, assigneeId: 'p-other', workEdit: GRANT })('status'), ROLE_READ_ONLY_REASON);
  assert.equal(itemFieldReadOnly({ canEdit: false, assigneeId: null, workEdit: { ...GRANT, personId: null } })('status'), ROLE_READ_ONLY_REASON);
  assert.equal(itemFieldReadOnly({ canEdit: false, assigneeId: 'p-other', workEdit: GRANT, readOnlyReason: 'off' })('status'), 'off');
});

test('an editor changes every field', () => {
  assert.equal(itemFieldReadOnly({ canEdit: true, assigneeId: 'p-other', workEdit: GRANT })('storyPoints'), undefined);
});

test('W-13 (WP-14): a done item is not offered Cancelled, which the server refuses; it reopens to In progress', () => {
  const all = ['open', 'in_progress', 'in_review', 'done', 'cancelled'].map((value) => ({ value }));
  assert.deepEqual(statusChoices('done', all).map((o) => o.value), ['in_progress', 'done']);
  assert.deepEqual(statusChoices('open', all).map((o) => o.value), ['open', 'in_progress', 'cancelled']);
  assert.deepEqual(statusChoices('in_progress', all).map((o) => o.value), ['open', 'in_progress', 'in_review', 'done', 'cancelled']);
  assert.deepEqual(statusChoices('cancelled', all).map((o) => o.value), ['open', 'cancelled']);
});

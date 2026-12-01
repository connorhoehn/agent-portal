import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelledLine, inFlightJobs, jobRowVerbs } from '../jobVerbs.ts';

test('W-6: the row offers exactly what the server says, never a capability guess', () => {
  assert.deepEqual(jobRowVerbs({ status: 'failed', mayRequeue: true }), { requeue: true, cancel: false });
  assert.deepEqual(jobRowVerbs({ status: 'failed' }), { requeue: false, cancel: false });
  assert.deepEqual(jobRowVerbs({ status: 'running', mayCancel: true }), { requeue: false, cancel: true });
  assert.deepEqual(jobRowVerbs({ status: 'done', mayCancel: true }), { requeue: false, cancel: false });
});

test('W-6: in flight is queued, claimed and running', () => {
  const rows = ['queued', 'claimed', 'running', 'done', 'failed', 'cancelled', 'awaiting_review'].map((status) => ({ status }));
  assert.deepEqual(inFlightJobs(rows).map((r) => r.status), ['queued', 'claimed', 'running']);
});

test('W-6: a cancel names who and when', () => {
  const row = { status: 'cancelled', result: { cancelledBy: 'u-vera', cancelledAt: '2026-12-01T10:00:00Z' } };
  assert.equal(cancelledLine(row, () => 'Vera Green', () => 'just now'), 'Cancelled by Vera Green, just now');
  assert.equal(cancelledLine({ status: 'cancelled' }, (s) => s, (s) => s), null);
});

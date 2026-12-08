import assert from 'node:assert/strict';
import test from 'node:test';
import { draftFromParams, obstaclesQuery, repoName, runWriteRunbookHref, writeRunbookHref } from '../obstaclesModel.ts';
import { newRunbookRequest } from '../runbooksModel.ts';

test('the write-a-runbook link carries the obstacle and its scope, and the form reads them back', () => {
  const href = writeRunbookHref({ text: 'The CSRF check failed & blocked the push.', scope: { kind: 'repo', ref: 'org/auth' } });
  const params = new URL(href, 'http://x').searchParams;
  assert.deepEqual(draftFromParams(params), { description: 'The CSRF check failed & blocked the push.', scopeKind: 'repo', scopeRef: 'org/auth' });
});

test('a library URL without new=1 opens no form, and a bad scope kind is ignored', () => {
  assert.equal(draftFromParams(new URLSearchParams('description=x')), null);
  assert.deepEqual(draftFromParams(new URLSearchParams('new=1&scopeKind=org&scopeRef=x')), { scopeRef: 'x' });
});

test('the query lists only the filters that are set; repoName takes the last segment', () => {
  assert.equal(obstaclesQuery({ initiative: '', repo: '', days: '' }), '');
  assert.equal(obstaclesQuery({ initiative: 'p-1', repo: '', days: '7' }), '?initiative=p-1&days=7');
  assert.equal(repoName('org/svc.git'), 'svc');
});

test('W-13 WB-39: the work item rides from an obstacle or a failed run into the proposal', () => {
  const href = writeRunbookHref({ text: 'Lockfile drift', scope: { kind: 'repo', ref: 'org/auth' }, workItemId: 'wi-7' });
  const draft = draftFromParams(new URL(href, 'http://x').searchParams)!;
  assert.equal(draft.workItemId, 'wi-7');
  const req = newRunbookRequest({ name: 'n', description: 'd', scopeKind: 'repo', scopeRef: 'org/auth', body: 'b', rationale: 'r', workItemId: 'wi-7' });
  assert.ok(req.ok && (req.body['source'] as { work_item_id: string }).work_item_id === 'wi-7');
  const run = { outcome: 'failed', initiativeId: 'p-1', workItemId: 'wi-2', obstacles: ['Tests time out'], summary: 's' };
  const fromRun = new URL(runWriteRunbookHref(run)!, 'http://x').searchParams;
  assert.equal(fromRun.get('scopeRef'), 'p-1');
  assert.equal(fromRun.get('workItem'), 'wi-2');
  assert.equal(fromRun.get('description'), 'Tests time out');
  assert.equal(runWriteRunbookHref({ ...run, outcome: 'done' }), null);
  assert.equal(runWriteRunbookHref({ ...run, initiativeId: null }), null);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceRefusal } from '../workspaceRefusal.ts';

test('a refused workspace is explained in plain words, not the raw server error', () => {
  const text = workspaceRefusal('Pipelines', 'Operator', "no grants in tenant 'pipelines'");
  assert.match(text, /^You could not enter Pipelines as Operator: you no longer hold that access\./);
  assert.doesNotMatch(text, /tenant 'pipelines'/);
  assert.match(workspaceRefusal('Work', 'HR Admin', "no grant for role 'hr-admin' in tenant 'orgiq'"), /no longer hold that access/);
});

test('an ended sign-in and other refusals say so', () => {
  assert.match(workspaceRefusal('Work', 'Member', 'Unauthenticated'), /sign-in has ended/);
  assert.equal(workspaceRefusal('Work', 'Member', 'Too many sign-in attempts from this machine'),
    'You could not enter Work as Member. Too many sign-in attempts from this machine.');
});

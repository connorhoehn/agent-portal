import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inViewNote } from '../pipelineRuns.ts';

// Ledger PL-1: the Pipelines Runs page names the tenants in view, so a narrowed list is not read as an empty system.
test('names the tenants the viewer holds a role in', () => {
  assert.equal(inViewNote({ all: false, tenants: ['orgiq', 'assessment'], names: ['Work', 'Assessment'] }), 'Showing Work and Assessment, where you hold a role');
  assert.equal(inViewNote({ all: false, tenants: ['orgiq'], names: ['Work'] }), 'Showing Work, where you hold a role');
});
test('says when no tenant is in view, and when every one is', () => {
  assert.match(inViewNote({ all: false, tenants: [], names: [] }) ?? '', /^Showing no workspace/);
  assert.match(inViewNote({ all: true, tenants: ['orgiq', 'assessment'], names: ['Work', 'Assessment'] }) ?? '', /^Showing every workspace/);
});
test('is silent off Pipelines, where the list carries no scope', () => {
  assert.equal(inViewNote(undefined), null);
});

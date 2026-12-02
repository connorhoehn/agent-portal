import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inViewNote, noTenantInView } from '../pipelineRuns.ts';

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
test('a viewer with no Work or Assessment role is told why the list is empty and where to ask', () => {
  const empty = noTenantInView({ all: false, tenants: [], names: [] }, true);
  assert.equal(empty?.description, 'You hold a Pipelines role only. Runs appear here for the tenants where you also hold a role; ask an access admin.');
  assert.deepEqual(empty?.action, { label: 'Request access', href: '/access/requests/new' });
  // Without an Access role the form would refuse them: the sentence names whom to ask instead.
  assert.equal(noTenantInView({ all: false, tenants: [], names: [] }, false)?.action, null);
  assert.equal(noTenantInView({ all: false, tenants: ['orgiq'], names: ['Work'] }, true), null);
  assert.equal(noTenantInView({ all: true, tenants: ['orgiq', 'assessment'], names: ['Work', 'Assessment'] }, true), null);
  assert.equal(noTenantInView(undefined, true), null);
});

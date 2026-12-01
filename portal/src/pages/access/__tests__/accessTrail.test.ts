// Ledger AC-1: the page's mirror of the server's "second admin" rule, and the audit URL the filters and the export share.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditUrl, eventHref, loosensSensitive } from '../../../lib/accessRequests.ts';

test('a change that makes a sensitive item not sensitive, or standing, waits for a second admin; tightening never does', () => {
  const sensitive = { sensitive: true, defaultDuration: '7d' as const };
  assert.equal(loosensSensitive(sensitive, { sensitive: false }), true);
  assert.equal(loosensSensitive(sensitive, { defaultDuration: 'standing' }), true);
  assert.equal(loosensSensitive(sensitive, { defaultDuration: '30d' }), false);
  assert.equal(loosensSensitive({ sensitive: false, defaultDuration: '7d' }, { defaultDuration: 'standing' }), false);
  assert.equal(loosensSensitive({ sensitive: false, defaultDuration: '7d' }, { sensitive: true }), false);
});

test('the audit URL carries only the filters that are set; the export asks the server for CSV of the same set', () => {
  assert.equal(auditUrl({ kind: '', actor: '', from: '', to: '' }), '/api/access/audit');
  assert.equal(auditUrl({ kind: 'catalog-updated', actor: 'u-priya', from: '2026-12-01', to: '' }), '/api/access/audit?kind=catalog-updated&actor=u-priya&from=2026-12-01');
  assert.equal(auditUrl({ kind: '', actor: 'system', from: '', to: '2026-12-02' }, true), '/api/access/audit?actor=system&to=2026-12-02&format=csv');
});

test('a catalog event opens the configuration; a review event its campaign', () => {
  assert.equal(eventHref({ requestId: null, policyId: null, catalogItemId: 'role:orgiq:sme' }), '/access/configuration');
  assert.equal(eventHref({ requestId: null, policyId: null, reviewId: 'rev-0002' }), '/access/reviews/rev-0002');
});

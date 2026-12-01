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

test('the Expires line: an ended grant says how it ended, never "Expires in"; a live one counts down by the server clock (AC-3)', async () => {
  const { expiryLine } = await import('../../../lib/accessRequests.ts');
  const fmt = (iso: string) => `at ${iso.slice(0, 13)}`;
  const base = { duration: '24h' as const, expiresAt: '2026-12-02T10:00:00.000Z', revokedAt: '2026-12-01T09:00:00.000Z', expiresInMs: null };
  assert.equal(expiryLine({ ...base, status: 'revoked' }, fmt), 'Revoked at 2026-12-01T09');
  assert.equal(expiryLine({ ...base, status: 'expired' }, fmt), 'Ended at 2026-12-01T09');
  assert.match(expiryLine({ ...base, status: 'renewed' }, fmt), /^Renewed/);
  // Live: the server says 3 hours are left, whatever the browser's clock reads against expiresAt.
  assert.equal(expiryLine({ ...base, status: 'active', revokedAt: null, expiresInMs: 3 * 3_600_000 }, fmt, Date.parse('2026-12-01T00:00:00.000Z')), 'at 2026-12-01T03');
  assert.equal(expiryLine({ ...base, status: 'pending', expiresAt: null, revokedAt: null }, fmt), 'When provisioned');
  // Revoked an hour ago by a server clock 18 hours ahead of the browser: still an hour ago here.
  assert.equal(expiryLine({ ...base, status: 'revoked', revokedAt: '2026-12-01T17:00:00.000Z', asOf: '2026-12-01T18:00:00.000Z' }, fmt, Date.parse('2026-12-01T00:00:00.000Z')), 'Revoked at 2026-11-30T23');
});

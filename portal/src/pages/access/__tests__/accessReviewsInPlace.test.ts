// Ledger AC-6: the New campaign form sits in the Reviews page, not a drawer;
// keep / revoke confirm in the item's own row, not a dialog; and the campaign
// says what it does not cover (initiative memberships, sprint envelopes).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { auditUrl, REVIEW_SCOPE } from '../../../lib/accessRequests.ts';

const list = fs.readFileSync(new URL('../ReviewsPage.tsx', import.meta.url), 'utf8');
const record = fs.readFileSync(new URL('../ReviewRecordPage.tsx', import.meta.url), 'utf8');
const audit = fs.readFileSync(new URL('../AuditPage.tsx', import.meta.url), 'utf8');

test('New campaign is a section of the Reviews page', () => {
  assert.doesNotMatch(list, /<Drawer\b/);
  assert.match(list, /data-testid="access-review-new-section"/);
});

test('keep and revoke confirm in the row', () => {
  assert.doesNotMatch(record, /ConfirmDialog/);
  assert.match(record, /<ConfirmButton(?:(?!<ConfirmButton)[\s\S])*?data-testid=\{`access-review-keep-\$\{i\.id\}`\}/);
  assert.match(record, /<ConfirmButton(?:(?!<ConfirmButton)[\s\S])*?data-testid=\{`access-review-revoke-confirm-\$\{i\.id\}`\}/);
});

test('a campaign says what it does not cover', () => {
  assert.match(REVIEW_SCOPE, /initiative memberships and sprint envelopes are not covered/);
  for (const src of [list, record]) assert.match(src, /\$\{REVIEW_SCOPE\}/);
});

test('the trail filters by the person an event is about, on the page and in the export', () => {
  assert.match(audit, /id: 'person'/);
  assert.equal(auditUrl({ kind: '', actor: '', person: 'u-dana', from: '', to: '' }), '/api/access/audit?person=u-dana');
  assert.equal(auditUrl({ kind: '', actor: '', person: 'u-dana', from: '', to: '' }, true), '/api/access/audit?person=u-dana&format=csv');
});

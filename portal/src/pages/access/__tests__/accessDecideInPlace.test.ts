// Ledger AC-5 (audit PA-14): a request's decisions confirm in place on the record
// page — the owner's rule is no modals, use the layout — and the revoke reason
// sits in the page beside its button.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const src = fs.readFileSync(new URL('../RequestRecordPage.tsx', import.meta.url), 'utf8');

test('the request record opens no dialog', () => {
  assert.doesNotMatch(src, /ConfirmDialog/);
});

test('approve, reject, withdraw, override and revoke confirm in place', () => {
  for (const id of ['access-request-approve', 'access-request-reject', 'access-request-withdraw', 'access-request-override-submit', 'access-request-revoke']) {
    assert.match(src, new RegExp(`<ConfirmButton(?:(?!<ConfirmButton|/>\\n)[\\s\\S])*?data-testid="${id}"`), `${id} is a ConfirmButton`);
  }
  assert.match(src, /actionKind="approve"/);
  assert.match(src, /actionKind="reject"/);
});

test('the revoke reason is a field on the page', () => {
  assert.match(src, /data-testid="access-request-revoke-section"/);
});

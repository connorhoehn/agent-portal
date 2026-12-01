import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DENY_LIST_SKIPPED, PLACEHOLDER_ACCOUNT, expectedLabAccount, forbiddenAccounts } from '../accounts.mjs';

const missing = join(tmpdir(), 'no-such-forbidden-accounts.json');

test('the dry-run default is the documentation placeholder', () => {
  assert.equal(PLACEHOLDER_ACCOUNT, '123456789012');
});

test('the deny-list comes from the environment first', () => {
  const r = forbiddenAccounts({ env: { FORBIDDEN_AWS_ACCOUNTS: ' 111122223333, 444455556666 ' }, file: missing });
  assert.deepEqual(r, { accounts: ['111122223333', '444455556666'], source: 'env' });
});

test('then from the untracked file', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'forbidden-')), 'f.json');
  writeFileSync(file, JSON.stringify({ accounts: ['111122223333'] }));
  assert.deepEqual(forbiddenAccounts({ env: {}, file }), { accounts: ['111122223333'], source: 'file' });
});

test('with neither, the check is skipped and the message says how to configure it', () => {
  assert.deepEqual(forbiddenAccounts({ env: {}, file: missing }), { accounts: [], source: null });
  assert.match(DENY_LIST_SKIPPED, /FORBIDDEN_AWS_ACCOUNTS/);
  assert.match(DENY_LIST_SKIPPED, /\.forbidden-accounts\.json/);
});

test('the expected lab account is read from the environment only', () => {
  assert.equal(expectedLabAccount({}), null);
  assert.equal(expectedLabAccount({ LAB_AWS_ACCOUNT_ID: '123456789012' }), '123456789012');
});

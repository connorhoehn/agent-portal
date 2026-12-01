// Run: node --test scripts/tests/check-sensitive-values.test.mjs
// The sample values are built at run time so this file passes the check it tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findingsInLine, parseAllowlist } from '../check-sensitive-values.mjs';

const fakeAccount = '98765' + '4321098';
const home = (root, name) => [root, name].join('/');

test('a 12-digit number that is not a documentation placeholder is an account id', () => {
  assert.deepEqual(findingsInLine(`arn:aws:iam::${fakeAccount}:role/x`), ['account-id']);
  assert.deepEqual(findingsInLine(`orgiq-documents-${fakeAccount}-us-east-1`), ['account-id']);
});

test('the documentation placeholders, fillers, UUID tails, mock session counters and longer numbers pass', () => {
  for (const line of [
    'arn:aws:iam::123456789012:role/x', 'account 111122223333', '000000000000',
    `b1f0a1e1-0003-4a00-8000-${fakeAccount}`, `sess-mock-auth-cutover-order-${fakeAccount}`,
    `t=${fakeAccount}9`, `sha ab${fakeAccount}cd`,
  ]) assert.deepEqual(findingsInLine(line), [], line);
});

test('a home directory path is flagged unless it belongs to a generic service user or is a shape', () => {
  assert.deepEqual(findingsInLine(`cd ${home('/Users', 'someone')}/repo`), ['home-path']);
  assert.deepEqual(findingsInLine(`${home('/home', 'someone')}/.ssh`), ['home-path']);
  assert.deepEqual(findingsInLine(`${home('/home', 'node')}/app`), []);
  assert.deepEqual(findingsInLine(`${home('/Users', '<name>')}/x`), []);
});

test('the provider user field is flagged unless redacted', () => {
  const field = (v) => ['"user":"', v, '"'].join('');
  assert.deepEqual(findingsInLine(field('user-' + 'AbCd1234')), ['provider-user-id']);
  assert.deepEqual(findingsInLine(field('user-[redacted]')), []);
});

test('the allowlist reads "<path> <kind>" lines and ignores comments', () => {
  const a = parseAllowlist('# note\nfoo/bar.ts home-path\n\nbaz.json\n');
  assert.ok(a.has('foo/bar.ts home-path'));
  assert.ok(a.has('baz.json *'));
  assert.equal(a.size, 2);
});

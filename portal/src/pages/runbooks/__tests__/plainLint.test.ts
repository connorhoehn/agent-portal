// Ledger W-10 (audit WB-37): lint findings read in plain words beside the field, not as rule ids.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainLint } from '../runbooksModel.ts';

test('a finding names the part of the runbook and says what to do, without its rule id', () => {
  const v = plainLint({ rule: 'R-verify', severity: 'error', path: 'verify', message: 'no Verify section: say how to confirm the whole procedure worked' });
  assert.equal(v.where, 'Verify');
  assert.match(v.message, /^No Verify section: say how to confirm/);
  assert.doesNotMatch(`${v.where} ${v.message}`, /R-verify/);
  assert.equal(plainLint({ rule: 'R-rollback', severity: 'error', path: 'rollback', message: 'the steps change state but there is no Roll back section' }).where, 'Roll back');
  assert.equal(plainLint({ rule: 'R-imperative', severity: 'error', path: 'steps[2].do', message: 'x' }).where, 'Step 3');
  assert.equal(plainLint({ rule: 'R-length', severity: 'warning', path: 'summary', message: 'x' }).where, 'Summary');
});

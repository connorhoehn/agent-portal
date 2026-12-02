import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceTriggerText, sourceModelText } from '../sourceFormat.ts';

// Ledger PL-3, audit PA-11: the Bots list printed cron strings ("0 8 * * 1") and model ids ("us.amazon.nova-lite-v1:0").
test('a bot schedule reads in words', () => {
  const text = sourceTriggerText('Schedule', '0 8 * * 1');
  assert.doesNotMatch(text, /\* \*/);
  assert.match(text, /Monday/i);
  assert.equal(sourceTriggerText('Manual', null), 'Manual');
});

test('a model reads by name', () => {
  assert.equal(sourceModelText('us.amazon.nova-lite-v1:0'), 'Nova Lite');
  assert.equal(sourceModelText(''), '—');
});

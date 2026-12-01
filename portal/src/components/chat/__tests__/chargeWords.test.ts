import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chargeWords } from '../chargeWords.ts';

describe('chargeWords (P-15, AG-15)', () => {
  it('says what an answer was charged, and nothing when it was free', () => {
    assert.equal(chargeWords({ charge: { usd: 0.0127, basis: 'estimated' } }), 'Charged $0.01, estimated');
    assert.equal(chargeWords({ charge: { usd: 0.0017, basis: 'estimated' } }), 'Charged $0.0017, estimated');
    assert.equal(chargeWords({ charge: { usd: 1.5, basis: 'reported' } }), 'Charged $1.50');
    assert.equal(chargeWords({ charge: null }), null);
    assert.equal(chargeWords(undefined), null);
  });
});

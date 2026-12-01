import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { costHeaderSubline } from '../spendCoverage.ts';

describe('spendCoverage (P-15)', () => {
  it('labels the Cost total an estimate, and leaves dollars out below the budget tier', () => {
    const base = { windowLabel: '24h', blind: false, withheld: false, totalUsd: '$0.402', invocations: 335 };
    assert.equal(costHeaderSubline(base), 'Estimated Bedrock + tool cost · 24h · $0.402 estimated across 335 invocations');
    const below = costHeaderSubline({ ...base, withheld: true });
    assert.doesNotMatch(below, /\$/);
    assert.match(below, /budgets read tier/);
    assert.match(costHeaderSubline({ ...base, blind: true }), /could not be read/);
  });
});

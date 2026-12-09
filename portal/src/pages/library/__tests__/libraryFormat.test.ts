// Run with:  cd portal && node --test 'src/pages/library/__tests__/*.test.ts'

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  contractLine, usageLine, evalLabel, facetOptions, isFenced, libraryEmptyKind, KIND_ORDER,
} from '../libraryFormat.ts';
import type { LibraryAsset } from '../types.ts';

function asset(over: Partial<LibraryAsset> = {}): LibraryAsset {
  return {
    id: 'a', name: 'A', description: 'd', kind: 'prompt', tier: 'sandbox',
    roles: [], tags: [], ownerName: null, version: '1', lifecycleStatus: 'published',
    contract: { kind: 'prompt', tier: 'sandbox', variables: [] },
    evalPassRate: null, usedBy: [], updatedAt: '2026-01-01', template: '', signoffs: 0,
    ...over,
  };
}

test('isFenced marks exactly the untrusted sources', () => {
  assert.equal(isFenced('untrusted'), true);
  assert.equal(isFenced('retrieved'), true);
  assert.equal(isFenced('caller'), false);
  assert.equal(isFenced('literal'), false);
});

test('contractLine counts fenced variables, and says nothing when there are none', () => {
  assert.equal(contractLine(asset()), null);
  const a = asset({ contract: { kind: 'prompt', tier: 'sandbox', variables: [
    { name: 'x', type: 'text', required: true, source: 'caller' },
    { name: 'y', type: 'longtext', required: true, source: 'untrusted' },
  ] } });
  assert.equal(contractLine(a), '2 variables · 1 fenced');
});

test('usageLine treats "nothing yet" as an answer, not a defect', () => {
  assert.equal(usageLine(asset()), 'nothing calls it yet');
  assert.equal(usageLine(asset({ usedBy: ['devbox'] })), 'devbox');
  assert.equal(usageLine(asset({ usedBy: ['a', 'b', 'c'] })), 'a +2 more');
});

test('evalLabel distinguishes never-evaluated from zero', () => {
  assert.equal(evalLabel(null), 'never evaluated');
  assert.equal(evalLabel(0), '0%');
  assert.equal(evalLabel(0.935), '94%');
});

test('facetOptions offers only kinds present in the catalog, in canonical order', () => {
  const opts = facetOptions({ evaluator: 2, prompt: 1, system: 0 }, KIND_ORDER);
  assert.deepEqual(opts, [{ value: 'prompt', count: 1 }, { value: 'evaluator', count: 2 }]);
});

import { readinessRows } from '../libraryFormat.ts';

const checks = {
  contractComplete: true, undeclared: [] as string[], hasOwner: true,
  evaluated: true, evalPassRate: 0.9, guardrailBound: false, signoffs: 0,
};

test('a sandbox asset is asked for nothing — no cargo-cult checklist', () => {
  assert.deepEqual(readinessRows({ tier: 'sandbox', checks }), []);
});

test('internal asks for contract, owner and a green eval — not guardrails', () => {
  const rows = readinessRows({ tier: 'internal', checks });
  assert.deepEqual(rows.map((r) => r.label), ['Contract complete', 'Owner', 'Eval baseline ≥ 80%']);
  assert.ok(rows.every((r) => r.met));
});

test('endpoint additionally asks for a guardrail and two sign-offs', () => {
  const rows = readinessRows({ tier: 'endpoint', checks });
  assert.deepEqual(rows.map((r) => r.label).slice(3), ['Guardrail bound', '2 sign-offs']);
  assert.equal(rows.find((r) => r.label === 'Guardrail bound')!.met, false);
});

test('an unmet row explains itself rather than just failing', () => {
  const rows = readinessRows({ tier: 'internal', checks: {
    ...checks, contractComplete: false, undeclared: ['rogue'], evaluated: false, evalPassRate: null,
  } });
  assert.match(rows[0]!.detail!, /rogue would render as untrusted/);
  assert.equal(rows[2]!.detail, 'never evaluated');
});

test('libraryEmptyKind distinguishes a filtered-to-zero result from a genuinely empty catalog', () => {
  assert.equal(libraryEmptyKind(false, 3), null);
  assert.equal(libraryEmptyKind(true, 3), null);
  assert.equal(libraryEmptyKind(true, 0), 'filtered');
  assert.equal(libraryEmptyKind(false, 0), 'catalog-empty');
});

test('a simulated or runner-less pass rate is shown for what it is and never meets the eval row (ledger P-23)', () => {
  const simulated = readinessRows({ tier: 'internal', checks: { ...checks, evalPassRate: 0.95, evalSource: 'simulated' } });
  const sim = simulated.find((r) => r.label.startsWith('Eval'))!;
  assert.equal(sim.met, false);
  assert.match(sim.detail ?? '', /95% on simulated outputs/);
  const none = readinessRows({ tier: 'internal', checks: { ...checks, evalPassRate: 0.95, evalSource: 'none' } }).find((r) => r.label.startsWith('Eval'))!;
  assert.equal(none.met, false);
  assert.equal(none.detail, 'no eval runner on this server');
  const real = readinessRows({ tier: 'internal', checks: { ...checks, evalPassRate: 0.95, evalSource: 'model' } }).find((r) => r.label.startsWith('Eval'))!;
  assert.equal(real.met, true);
});

import { readinessHint } from '../libraryFormat.ts';

test('the server release gate rows are the checklist, sandbox included (ledger AU-3)', () => {
  const gate = [
    { label: 'Published version', met: true },
    { label: 'Eval recorded', met: false, detail: 'no eval rate is recorded for this version; run its eval set first' },
  ];
  assert.deepEqual(readinessRows({ tier: 'sandbox', checks, gate }), [
    { label: 'Published version', met: true },
    { label: 'Eval recorded', met: false, detail: 'no eval rate is recorded for this version; run its eval set first' },
  ]);
});

test('a release that would stand on a simulated eval never reads as a plain pass', () => {
  assert.equal(readinessHint({ ok: true, basis: 'model' }), 'shippable at this tier');
  assert.match(readinessHint({ ok: true, basis: 'simulated' })!, /development only, on a simulated eval/);
  assert.equal(readinessHint({ ok: false, reason: 'no owner' }), 'no owner');
  assert.match(readinessHint({ ok: false, reason: 'no owner', rollbackAllowed: true })!, /live before, so going back to it is allowed/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadCandidatesFrom } from '../dashboard/leadCandidatesModel.ts';

test('lead candidates: the tenant directory, you first and tagged, the rest by name', () => {
  const people = leadCandidatesFrom({
    tenant: 'assessment', lobby: 'assessment:lobby', dmPrefix: 'assessment:dm:',
    me: { userId: 'u-me', displayName: 'Asha Nair' },
    people: [{ userId: 'u-2', displayName: 'Jonas Lindqvist' }, { userId: 'u-3', displayName: 'Dana Ko' }],
  });
  assert.deepEqual(people.map((p) => [p.name, p.tag ?? '']), [['Asha Nair', 'You'], ['Dana Ko', ''], ['Jonas Lindqvist', '']]);
});

test('lead candidates: a malformed directory offers nobody', () => {
  assert.deepEqual(leadCandidatesFrom({ tenant: 'assessment', people: [] }), []);
});

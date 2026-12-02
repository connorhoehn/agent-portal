// Ledger W-4 (audit WP-10): Add contributor opens the Access request for the
// initiative with the person chosen; the form reads `item` and `for`.
// Run with:  cd portal && node --test 'src/pages/project-detail/__tests__/addContributor.test.ts'

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftFromQuery } from '../../../lib/accessRequests.ts';
import { addContributorView } from '../addContributorModel.ts';

test('the request form starts from ?item= and ?for=', () => {
  const d = draftFromQuery(new URLSearchParams('item=initiative%3Ap-auth-migration&for=u-theo'));
  assert.equal(d.itemId, 'initiative:p-auth-migration');
  assert.equal(d.beneficiaryId, 'u-theo');
  assert.equal(draftFromQuery(new URLSearchParams('')).beneficiaryId, '');
});

test('the tab offers the people the server lists and opens the chosen one\'s prefilled form', () => {
  const v = addContributorView({ scope: 'reports', accessRole: 'approver', href: '/access/requests/new?item=x', role: 'contributor',
    people: [{ userId: 'u-theo', personId: 'p-theo', name: 'Theo Park', href: '/access/requests/new?item=x&for=u-theo' }],
    note: 'You can request it for yourself and your direct reports; for anyone else, their manager or an access admin files the request.' }, 'u-theo');
  assert.equal(v.canOpen, true);
  assert.deepEqual(v.options, [{ value: 'u-theo', label: 'Theo Park' }]);
  assert.equal(v.target, '/access/requests/new?item=x&for=u-theo');
  assert.match(v.note ?? '', /access admin/);
});

test('with nobody to file for, the tab only says who can', () => {
  const v = addContributorView({ scope: 'none', accessRole: null, href: null, people: [], role: 'contributor', note: 'Ask Sienna Garcia, who owns it, or an access admin.' }, '');
  assert.equal(v.canOpen, false);
  assert.equal(v.target, null);
  assert.match(v.note ?? '', /Sienna Garcia/);
});

test('when everyone this person may file for is already on it, it says so', () => {
  const v = addContributorView({ scope: 'reports', accessRole: 'approver', href: '/x', people: [], role: 'contributor', note: 'their manager or an access admin files the request.' }, '');
  assert.equal(v.canOpen, false);
  assert.match(v.note ?? '', /already on this initiative/);
});

// Ledger W-4 (audit WP-10): "Add contributor" on an initiative opens an Access
// request for that initiative, prefilled; the server decides who may file for
// whom, and says who can when this person cannot.

jest.mock('../authz.js', () => ({ isAllowed: jest.fn() }));
jest.mock('../record-owner.js', () => ({ recordUserId: (id: string) => id }));

import { decideAddContributor, type AddContributorInput } from '../initiative-add-contributor.js';

const base: AddContributorInput = {
  initiativeId: 'p-auth-migration',
  itemId: 'initiative:p-auth-migration',
  ownerName: 'Sienna Garcia',
  self: { id: 'u-vera', personId: 'p-vera', displayName: 'Vera Green' },
  members: ['p-sienna'],
  users: [
    { id: 'u-vera', personId: 'p-vera', displayName: 'Vera Green' },
    { id: 'u-theo', personId: 'p-theo', displayName: 'Theo Park' },
    { id: 'u-sienna', personId: 'p-sienna', displayName: 'Sienna Garcia' },
    { id: 'u-ines', personId: 'p-ines', displayName: 'Ines Ruiz' },
  ],
  managerOf: (p) => (p === 'p-theo' ? 'p-vera' : null),
  access: { role: 'access-admin', mayRequest: true, mayDecide: true, mayProvision: true },
};

describe('decideAddContributor', () => {
  it('an access admin may file for anyone not already on the initiative, with the item prefilled', () => {
    const a = decideAddContributor(base);
    expect(a.scope).toBe('anyone');
    expect(a.accessRole).toBe('access-admin');
    expect(a.people.map((p) => p.userId)).toEqual(['u-ines', 'u-theo', 'u-vera']);
    expect(a.href).toBe('/access/requests/new?item=initiative%3Ap-auth-migration');
    expect(a.people.find((p) => p.userId === 'u-theo')?.href).toBe('/access/requests/new?item=initiative%3Ap-auth-migration&for=u-theo');
    expect(a.role).toBe('contributor');
    expect(a.note).toBeNull();
  });

  it('an approver may file for their direct reports and themselves, and is told who files for anyone else', () => {
    const a = decideAddContributor({ ...base, access: { role: 'approver', mayRequest: true, mayDecide: true, mayProvision: false } });
    expect(a.scope).toBe('reports');
    expect(a.people.map((p) => p.userId)).toEqual(['u-vera', 'u-theo']);
    expect(a.note).toMatch(/their manager or an access admin/);
  });

  it('a requester files for themselves only and is told who can add someone else', () => {
    const a = decideAddContributor({ ...base, access: { role: 'requester', mayRequest: true, mayDecide: false, mayProvision: false } });
    expect(a.scope).toBe('self');
    expect(a.people.map((p) => p.userId)).toEqual(['u-vera']);
    expect(a.note).toMatch(/Only their manager or an access admin/);
  });

  it('someone with no Access role cannot file and is told who can', () => {
    const a = decideAddContributor({ ...base, access: null });
    expect(a.scope).toBe('none');
    expect(a.href).toBeNull();
    expect(a.people).toEqual([]);
    expect(a.note).toMatch(/Sienna Garcia/);
  });

  it('an initiative missing from the Access catalog says an access admin adds it', () => {
    const a = decideAddContributor({ ...base, itemId: null });
    expect(a.scope).toBe('none');
    expect(a.href).toBeNull();
    expect(a.note).toMatch(/not in the Access catalog/);
  });
});

// The two governance writes (owner, contributor role) against the mock
// initiatives fixture (ledger W-12): they used to answer 503 "require Aurora".
// The change must show on the detail (header + Contributors) and the list.

jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));

import { updateProjectOwner, setContributionRole, getProject, listProjects } from '../projects.js';
import { initiatives, findInitiative } from '../../mock/initiatives.js';

beforeEach(() => initiatives.reset());

const ID = 'p-auth-migration';

describe('updateProjectOwner in the mock', () => {
  it('moves the owner, keeps the previous owner as a contributor, and the list agrees', async () => {
    const before = findInitiative(ID)!;
    const previous = before.owner;
    const next = before.smes[0]!;
    expect(await updateProjectOwner(ID, next)).toEqual({ ok: true });

    const detail = (await getProject(ID))!;
    expect(detail.ownerId).toBe(next);
    const roles = Object.fromEntries(detail.contributors.map((c) => [c.personId, c.role]));
    expect(roles[next]).toBe('owner');
    expect(roles[previous]).toBe('sme');
    expect(detail.contributors.filter((c) => c.personId === next)).toHaveLength(1);

    const row = (await listProjects({})).find((p) => p.id === ID)!;
    expect(row.ownerId).toBe(next);
  });

  it('refuses an unknown person and an unknown initiative', async () => {
    expect(await updateProjectOwner(ID, 'p-nobody')).toMatchObject({ ok: false, status: 400 });
    expect(await updateProjectOwner('p-missing', 'p-002')).toMatchObject({ ok: false, status: 404 });
  });

  it('a reset puts the seeded owner back', async () => {
    const seeded = findInitiative(ID)!.owner;
    await updateProjectOwner(ID, findInitiative(ID)!.smes[0]!);
    initiatives.reset();
    expect((await getProject(ID))!.ownerId).toBe(seeded);
  });
});

describe('setContributionRole in the mock', () => {
  it('sets and clears a contributor role chip', async () => {
    const sme = findInitiative(ID)!.smes[0]!;
    expect(await setContributionRole(ID, sme, 'owner')).toEqual({ ok: true });
    let c = (await getProject(ID))!.contributors.find((x) => x.personId === sme)!;
    expect(c.role).toBe('owner');
    expect(await setContributionRole(ID, sme, null)).toEqual({ ok: true });
    c = (await getProject(ID))!.contributors.find((x) => x.personId === sme)!;
    expect(c.role).toBeNull();
  });

  it('answers 404 for a person with no contribution', async () => {
    expect(await setContributionRole(ID, 'p-055', 'sme')).toMatchObject({ ok: false, status: 404 });
  });
});

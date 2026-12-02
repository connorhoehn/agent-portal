// Ledger W-4 (audit WP-10): "Add contributor" on an initiative.
//
// Membership is governed by Access (docs/access-tenant-design.md decision A2):
// an `initiative-membership` catalog item, approved, provisions a
// project_contributions row (lib/access-provision.ts). So Work never adds a
// contributor itself; it opens the Access request form for that initiative's
// item, with the person already chosen. Whom a person may file for is the
// Access rule (routes/access.ts GET /beneficiaries and the submit's
// assessSubmission): an access admin (DecideAccess + ProvisionAccess) anyone,
// an approver (DecideAccess) themselves and their direct reports, a requester
// (RequestAccess) only themselves. It is decided here from the person's
// Access-tenant grants, so the Contributors tab offers exactly the people the
// request form will accept and, when that is not everyone, says who can.

import type { Session } from './session.js';
import { isAllowed } from './authz.js';
import { recordUserId } from './record-owner.js';

/** The role an Access membership writes (providers/projects.ts ACCESS_CONTRIBUTION_ROLE). */
const MEMBERSHIP_ROLE = 'contributor';

export interface AddContributorPerson { userId: string; personId: string | null; name: string; href: string }

export interface AddContributorAnswer {
  /** Who this person may request membership for: nobody, themselves, themselves and their reports, or anyone. */
  scope: 'none' | 'self' | 'reports' | 'anyone';
  /** The Access role to act as when the form opens (the strongest one held), or null. */
  accessRole: string | null;
  /** The request form for this initiative's item, with nobody chosen; null when it cannot be filed. */
  href: string | null;
  /** The people this person may file for who are not already on the initiative, each with the prefilled form. */
  people: AddContributorPerson[];
  /** The role the membership grants. */
  role: string;
  /** Who can do what this person cannot, in a sentence; null when nothing is out of reach. */
  note: string | null;
}

interface DirUser { id: string; personId: string | null; displayName: string }

export interface AddContributorInput {
  initiativeId: string;
  /** The initiative's `initiative-membership` catalog item, or null when the catalog has none. */
  itemId: string | null;
  ownerName: string | null;
  self: DirUser | null;
  /** Person ids already on the initiative (owner and contributors). */
  members: readonly string[];
  users: readonly DirUser[];
  managerOf(personId: string | null): string | null;
  /** The strongest Access role this person holds and what it allows, or null with none. */
  access: { role: string; mayRequest: boolean; mayDecide: boolean; mayProvision: boolean } | null;
}

const formHref = (itemId: string, userId?: string) =>
  `/access/requests/new?${new URLSearchParams({ item: itemId, ...(userId ? { for: userId } : {}) })}`;

export function decideAddContributor(input: AddContributorInput): AddContributorAnswer {
  const askOwner = input.ownerName ? `${input.ownerName}, who owns it,` : 'its owner';
  const none = (note: string): AddContributorAnswer => ({ scope: 'none', accessRole: null, href: null, people: [], role: MEMBERSHIP_ROLE, note });
  if (!input.itemId) {
    return none('This initiative is not in the Access catalog, so nobody can be added to it yet. An access admin adds it in Access, Catalog.');
  }
  const a = input.access;
  if (!a || !a.mayRequest || !input.self) {
    return none(`Contributors are added through an Access request, and your account cannot file one. Ask ${askOwner} or an access admin.`);
  }
  const itemId = input.itemId;
  const scope: AddContributorAnswer['scope'] = a.mayDecide && a.mayProvision ? 'anyone' : a.mayDecide ? 'reports' : 'self';
  const self = input.self;
  const onIt = (u: DirUser) => !!u.personId && input.members.includes(u.personId);
  let candidates: DirUser[];
  if (scope === 'anyone') {
    candidates = [...input.users].sort((x, y) => x.displayName.localeCompare(y.displayName));
  } else {
    const reports = scope === 'reports' && self.personId
      ? input.users.filter((u) => u.id !== self.id && !!u.personId && input.managerOf(u.personId) === self.personId)
        .sort((x, y) => x.displayName.localeCompare(y.displayName))
      : [];
    candidates = [self, ...reports];
  }
  const people = candidates.filter((u) => !onIt(u))
    .map((u) => ({ userId: u.id, personId: u.personId, name: u.displayName, href: formHref(itemId, u.id) }));
  const note = scope === 'anyone' ? null
    : scope === 'reports' ? 'You can request it for yourself and your direct reports; for anyone else, their manager or an access admin files the request.'
    : 'You can request it for yourself. Only their manager or an access admin can request it for someone else.';
  return { scope, accessRole: a.role, href: formHref(itemId), people, role: MEMBERSHIP_ROLE, note };
}

/** The answer for this session on this initiative, from the live Access catalog and directory. */
export async function addContributorFor(session: Session | null, initiativeId: string,
  initiative: { ownerName: string | null; ownerId: string | null; contributors: ReadonlyArray<{ personId: string }> }): Promise<AddContributorAnswer> {
  const { listCatalog, loadDirectory, withDirectoryUser } = await import('../providers/access.js');
  const item = listCatalog().find((i) => i.kind === 'initiative-membership' && i.projectId === initiativeId) ?? null;
  const userId = session ? recordUserId(session.sub) : null;
  const dir = userId ? await withDirectoryUser(await loadDirectory(), userId) : null;
  const selfRow = dir?.users.find((u) => u.id === userId) ?? null;
  let access: AddContributorInput['access'] = null;
  if (session && selfRow) {
    for (const role of selfRow.grants['access'] ?? []) {
      const p = { sub: session.sub, tenant: 'access', role };
      const [mayRequest, mayDecide, mayProvision] = await Promise.all([
        isAllowed(p, 'RequestAccess'), isAllowed(p, 'DecideAccess'), isAllowed(p, 'ProvisionAccess'),
      ]);
      const rank = (x: NonNullable<typeof access>) => Number(x.mayRequest) + Number(x.mayDecide) + Number(x.mayProvision);
      const next = { role, mayRequest, mayDecide, mayProvision };
      if (mayRequest && (!access || rank(next) > rank(access))) access = next;
    }
  }
  return decideAddContributor({
    initiativeId, itemId: item?.id ?? null, ownerName: initiative.ownerName,
    self: selfRow ? { id: selfRow.id, personId: selfRow.personId, displayName: selfRow.displayName } : null,
    members: [...(initiative.ownerId ? [initiative.ownerId] : []), ...initiative.contributors.map((c) => c.personId)],
    users: (dir?.users ?? []).map((u) => ({ id: u.id, personId: u.personId, displayName: u.displayName })),
    managerOf: (p) => dir?.managerOf(p) ?? null,
    access,
  });
}

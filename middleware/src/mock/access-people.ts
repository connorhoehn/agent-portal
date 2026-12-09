// The access cast's people rows and `people.manager_id` (schema/access_schema.sql),
// offline. The live column is additive on `people`; the org-graph people
// fixture (mock/people.ts) mirrors schema/seed.sql's 56-person cast and carries
// no manager, so the manager links the access tenant reads live here.
//
// A row is a `people` row: id, name, email, managerId (people.manager_id).
// lib/access/ resolves a beneficiary's manager through these rows only — the
// same lookup the Aurora path runs against `people.manager_id` — so Omar
// decides Rhea's manager step with no fixture-specific code in the resolver.
// Registered, so `POST /api/__mock/reset` restores it.

import { defineFixture } from './core/index.js';

export interface AccessPersonRow {
  id: string;
  name: string;
  email: string;
  /** people.manager_id — null when the person has no manager on record. */
  managerId: string | null;
  /** The team the person works in (lane access): a resource's owning team is matched against it by decision rules and answers. */
  team?: string | null;
}

export const accessPeopleFixture = defineFixture<AccessPersonRow>({
  key: 'access.people',
  scenarios: {
    default: () => [
      { id: 'p-priya', name: 'Priya Venkataraman', email: 'priya.venkataraman@orgiq.example', managerId: null, team: 'Security' },
      { id: 'p-omar', name: 'Omar Haddad', email: 'omar.haddad@orgiq.example', managerId: 'p-priya', team: 'Platform' },
      { id: 'p-rhea', name: 'Rhea Castellanos', email: 'rhea.castellanos@orgiq.example', managerId: 'p-omar', team: 'Platform' },
      // Lane access (8 December): the teams the systems catalog is owned by. Payments owns billing, Data
      // platform the warehouse and support console, Platform the production cluster.
      { id: 'p-013', name: 'Caleb Turner', email: 'caleb.turner@orgiq.example', managerId: 'p-omar', team: 'Platform' },
      { id: 'p-002', name: 'Vera Green', email: 'vera.green@orgiq.example', managerId: 'p-priya', team: 'Payments' },
      { id: 'p-004', name: 'Nora DaSilva', email: 'nora.dasilva@orgiq.example', managerId: 'p-002', team: 'Payments' },
      { id: 'p-001', name: 'Theo Chang', email: 'theo.chang@orgiq.example', managerId: 'p-002', team: 'Payments' },
      { id: 'p-012', name: 'Rachel Kowalski', email: 'rachel.kowalski@orgiq.example', managerId: 'p-priya', team: 'Data platform' },
      { id: 'p-008', name: 'Layla Hassan', email: 'layla.hassan@orgiq.example', managerId: 'p-012', team: 'Data platform' },
      { id: 'p-011', name: 'Eli Garcia', email: 'eli.garcia@orgiq.example', managerId: 'p-012', team: 'Data platform' },
      { id: 'p-025', name: 'Anika Mehta', email: 'anika.mehta@orgiq.example', managerId: 'p-012', team: 'Support' },
    ],
  },
});

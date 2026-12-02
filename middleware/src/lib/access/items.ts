// What a request names, resolved (lane A2).
//
// A grant request names a catalog item (access_catalog_items.id) and only a
// catalog item: one that has left the catalog cannot be provisioned. A
// revocation — created by an access review over a STANDING grant — names the
// grant as `role:<tenant>:<role>`, the same id shape a catalog role carries,
// and that grant need not be requestable (orgiq `member`, `hr-admin`, …). So a
// revocation resolves to its catalog item when there is one, and otherwise to
// a role descriptor built from the id itself; the descriptor is never offered
// in the catalog and never provisioned.

import type { AccessCatalogRow } from '../../mock/access-catalog.js';
import { ACCESS_TENANTS, type AccessTenant } from './types.js';
import { TENANT_MANIFEST } from '../tenants.generated.js';

/** The manifest's display names (tenants/manifest.json, DE-29). */
export const TENANT_TITLES: Readonly<Record<AccessTenant, string>> = Object.fromEntries(
  ACCESS_TENANTS.map((t) => [t, TENANT_MANIFEST[t].displayName]),
) as Record<AccessTenant, string>;

/** The id a standing (tenant, role) grant is named by. */
export const roleItemId = (tenant: string, role: string): string => `role:${tenant}:${role}`;

// ── sprint envelopes (2026-10-28) ────────────────────────────────────────────
//
// "A sprint envelope on <initiative>" is requestable for EVERY initiative, so
// the catalog item is DERIVED from the projects table rather than seeded: one
// `envelope:<projectId>` row per initiative, built here from the initiative's
// id and name (providers/access.ts `listCatalog` appends them; the cluster
// statement is LIST_CATALOG_SQL in lib/access/sql.ts). A derived row is never
// edited through PUT /configuration, and its duration is `standing`: the grant
// lives until the release manager revokes it (DELETE /api/grants/:id) or the
// request is revoked in Access, exactly like an envelope granted by hand.

export const ENVELOPE_ITEM_PREFIX = 'envelope:';
export const envelopeItemId = (projectId: string): string => `${ENVELOPE_ITEM_PREFIX}${projectId}`;
export const isEnvelopeItemId = (id: string): boolean => id.startsWith(ENVELOPE_ITEM_PREFIX);
/** `envelope:<projectId>` → the initiative id, else null. */
export const envelopeProjectId = (id: string): string | null => (isEnvelopeItemId(id) ? id.slice(ENVELOPE_ITEM_PREFIX.length) || null : null);

/** The derived catalog row for an initiative's sprint envelope. */
export function envelopeItem(projectId: string, initiativeName: string): AccessCatalogRow {
  return {
    id: envelopeItemId(projectId), kind: 'sprint-envelope', tenant: 'orgiq', role: null, projectId,
    title: `Sprint envelope on ${initiativeName}`,
    description: `A spend envelope on ${initiativeName}: dispatch agent work against it inside the active sprint. Provisioned as a budget grant by the initiative's budget holder.`,
    sensitive: false, defaultDuration: 'standing', stewardRule: 'budget-holder',
  };
}

/**
 * The id a standing (tenant, entry) grant is named by in a review: the catalog
 * item that provisions it when there is one (a capability grant such as orgiq
 * `budgets-reader` is requested as `capability:orgiq:budgets-read`), else the
 * role id.
 */
export function grantItemId(tenant: string, entry: string, catalog: readonly AccessCatalogRow[]): string {
  return catalog.find((i) => i.kind !== 'initiative-membership' && i.tenant === tenant && i.role === entry)?.id ?? roleItemId(tenant, entry);
}

/** `role:<tenant>:<role>` → a role descriptor, or null when the id has another shape. */
export function roleItem(id: string, catalog: readonly AccessCatalogRow[] = []): AccessCatalogRow | null {
  const known = catalog.find((i) => i.id === id);
  if (known) return known;
  const m = /^role:([a-z]+):([a-z][a-z-]*)$/.exec(id);
  if (!m || !(ACCESS_TENANTS as readonly string[]).includes(m[1]!)) return null;
  const tenant = m[1] as AccessTenant;
  const role = m[2]!;
  return {
    id, kind: 'tenant-role', tenant, role, projectId: null,
    title: `${role.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase())} in ${TENANT_TITLES[tenant]}`,
    description: 'A standing grant in the directory; not offered in the catalog.',
    sensitive: false, defaultDuration: 'standing', stewardRule: 'tenant-steward',
  };
}

/** The item a request acts on: the catalog item, or (revocations only) the role descriptor. */
export function requestItem(request: { kind: 'grant' | 'revocation'; itemId: string }, catalog: readonly AccessCatalogRow[]): AccessCatalogRow | undefined {
  const known = catalog.find((i) => i.id === request.itemId);
  if (known) return known;
  return request.kind === 'revocation' ? roleItem(request.itemId) ?? undefined : undefined;
}

/**
 * Ledger AC-2 (PA-23): the role that lets a person enter a workspace at all — the first, least role the
 * manifest lists for it (Work member, Social participant, Pipelines author, ...).
 */
export function entryRoleOf(tenant: string): string | null {
  return (TENANT_MANIFEST as Record<string, { roles: readonly string[] }>)[tenant]?.roles[0] ?? null;
}

/**
 * The entry role a grant of `item` would still need for its beneficiary to use it, else null: an initiative
 * membership, a capability or an envelope means nothing to someone who holds no role in the item's workspace.
 * A workspace role is its own entry.
 */
export function missingEntry(item: Pick<AccessCatalogRow, 'kind' | 'tenant'>, grants: Record<string, readonly string[]>): string | null {
  if (item.kind === 'tenant-role') return null;
  if ((grants[item.tenant] ?? []).length > 0) return null;
  return entryRoleOf(item.tenant);
}

/**
 * Ledger AC-2 (PA-8): the catalog item that lets a person into `tenant` — the role item for its entry role — or
 * null when the catalog offers none (Access does not govern the tenant). A retired one is still returned, so
 * the caller can refuse in words (`closedToRequests`, routes/access.ts).
 */
export function entryItemOf(tenant: string, catalog: readonly AccessCatalogRow[]): AccessCatalogRow | null {
  const role = entryRoleOf(tenant);
  if (!role || !(ACCESS_TENANTS as readonly string[]).includes(tenant)) return null;
  return catalog.find((i) => i.kind === 'tenant-role' && i.tenant === tenant && i.role === role) ?? null;
}

/** Is `item` the entry role of its workspace (what anyone signed in may ask for, for themselves)? */
export const isEntryItem = (item: Pick<AccessCatalogRow, 'kind' | 'tenant' | 'role'>): boolean =>
  item.kind === 'tenant-role' && (ACCESS_TENANTS as readonly string[]).includes(item.tenant) && item.role === entryRoleOf(item.tenant);

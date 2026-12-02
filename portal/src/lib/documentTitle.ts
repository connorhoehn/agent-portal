// The browser tab's title, from one place (S-9, audit SW-1 and AS-9): "<page> · <tenant's display name>".
// Each tenant is its own product, so the tab names that product, never "Work Portal" outside Work.
// The candidate's guest pages keep their own title (pages/join/guestPath.ts).
//
// Explicit .ts extension: covered by a plain `node --test` unit test.
import { useEffect } from 'react';
import { TENANT_MANIFEST, TENANTS, type Tenant } from './tenants.generated.ts';

/** The tenant a route belongs to: the one whose portal root prefixes it, else the session's, else Work. */
export function tenantForPath(pathname: string, sessionTenant: string | null | undefined): Tenant {
  for (const t of TENANTS) {
    const root = TENANT_MANIFEST[t].portalRoot;
    if (pathname === root || pathname.startsWith(`${root}/`)) return t;
  }
  return (TENANTS as readonly string[]).includes(sessionTenant ?? '') ? sessionTenant as Tenant : 'orgiq';
}

/** "<page> · <tenant display name>", or the tenant's name alone when there is no page name. */
export function documentTitle(page: string | null | undefined, tenant: string): string {
  const name = TENANT_MANIFEST[tenant as Tenant]?.displayName ?? TENANT_MANIFEST.orgiq.displayName;
  const p = page?.trim();
  return p ? `${p} · ${name}` : name;
}

/** Sets the tab title while the calling page is mounted. */
export function useDocumentTitle(page: string | null | undefined, tenant: string): void {
  const title = documentTitle(page, tenant);
  useEffect(() => { document.title = title; }, [title]);
}

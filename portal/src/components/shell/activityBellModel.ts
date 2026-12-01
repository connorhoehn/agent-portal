// What the header bell lists (S-1, CM-5, decided): the ACTIVE tenant's items
// only. The header is the tenant's own chrome; Social's items belong to the
// footer's Social bell, and another tenant's items wait in that tenant (the
// tenant switcher counts them). An item is listed only while this session
// still holds a grant in its tenant (a stale tab after a revocation).

export interface BellEntryLike { payload?: Record<string, unknown> | undefined }

export function entryTenant(entry: BellEntryLike): string | null {
  const t = entry.payload?.['tenant'];
  return typeof t === 'string' && t ? t : null;
}

/** The entries the header bell of `activeTenant` lists, in their given order. */
export function headerBellEntries<E extends BellEntryLike>(entries: readonly E[], activeTenant: string | null | undefined, granted: ReadonlySet<string>): E[] {
  return entries.filter((entry) => {
    const tenant = entryTenant(entry);
    return tenant !== null && granted.has(tenant) && (!activeTenant || tenant === activeTenant);
  });
}

// Tenant scope for one knowledge-base registry entry (audit AU-25, ledger P-16).
//
// The registry's list and create routes take the tenant from the session. Every
// route that finds an entry by id or slug goes through this helper instead of
// calling getKb/getKbBySlug itself, so an entry that belongs to another tenant
// answers exactly as one that does not exist. The cross-tenant `admin` role
// reaches every tenant's entries.

import type { Request } from 'express';
import { NotFoundError } from './async-handler.js';
import { getKb, getKbBySlug, type KbRegistryEntry } from '../providers/kb-registry.js';

/** Whether the caller may see this entry: its tenant is the caller's, or the caller is the cross-tenant admin. */
export function kbInCallerScope(req: Request, entry: Pick<KbRegistryEntry, 'tenant'>): boolean {
  const session = req.session;
  if (!session) return false;
  if (session.role === 'admin') return true;
  return Boolean(session.tenant) && entry.tenant === session.tenant;
}

/** The entry for `ref`, or null when there is none or it belongs to another tenant. */
export async function findKbForCaller(
  req: Request,
  ref: { id: string } | { slug: string },
): Promise<KbRegistryEntry | null> {
  const entry = 'id' in ref ? await getKb(ref.id) : await getKbBySlug(ref.slug);
  return entry && kbInCallerScope(req, entry) ? entry : null;
}

/** As findKbForCaller, but throws NotFoundError (404) with `message` when out of reach. */
export async function kbForCaller(
  req: Request,
  ref: { id: string } | { slug: string },
  message = 'Knowledge base not found',
): Promise<KbRegistryEntry> {
  const entry = await findKbForCaller(req, ref);
  if (!entry) throw new NotFoundError(message);
  return entry;
}

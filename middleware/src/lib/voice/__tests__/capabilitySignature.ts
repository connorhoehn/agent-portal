// V-1: what a voice session in one tenant (and role) can ask for, as a set of
// lines: each tool offered, every argument path its schema takes, and every
// enum value at each path. Descriptions are left out: they are wording, not
// capability. The fixture voice-capabilities-v1.json is this set for every
// tenant and role as the catalogue stood before V-1 split it per tenant.

import { NAVIGATE_PAGES, VOICE_TENANTS, toolsForTenant } from '../catalogue.js';

/** The roles that see a different catalogue: none given, every role a navigate page names, and admin. */
export function signatureRoles(tenant: string): Array<string | undefined> {
  const named = NAVIGATE_PAGES.filter((p) => p.tenants.includes(tenant)).flatMap((p) => p.roles ?? []);
  return [undefined, ...[...new Set(named)].sort(), 'admin'];
}

function walk(schema: Record<string, unknown>, path: string, out: string[]): void {
  out.push(path);
  const e = schema['enum'];
  if (Array.isArray(e)) for (const v of e) out.push(`${path}=${String(v)}`);
  const props = schema['properties'] as Record<string, Record<string, unknown>> | undefined;
  if (props) for (const [k, sub] of Object.entries(props)) walk(sub, `${path}.${k}`, out);
  const items = schema['items'] as Record<string, unknown> | undefined;
  if (items) walk(items, `${path}[]`, out);
}

export function capabilitySignature(tenant: string, role?: string): string[] {
  const out: string[] = [];
  for (const t of toolsForTenant(tenant, role ? { role } : {})) walk(t.parameters as unknown as Record<string, unknown>, t.name, out);
  return [...new Set(out)].sort();
}

/** Every tenant and role, keyed `tenant/role` (`-` for none). */
export function allSignatures(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const tenant of VOICE_TENANTS) for (const role of signatureRoles(tenant)) out[`${tenant}/${role ?? '-'}`] = capabilitySignature(tenant, role);
  return out;
}

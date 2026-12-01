// Which tenant an agent runtime serves. The assessment scorer and drafter
// serve assessment sessions only; the supervisor serves every tenant; the
// other specialists serve Work (orgiq). The route-layer floor for invoking an
// agent (routes/agents.ts requireAgentTenant) and the fleet a tenant is shown
// (ledger P-18, audit WB-18) both read it here.

export function agentTenant(agentId: string): 'assessment' | 'orgiq' | null {
  // The assessment scorer/drafter also gate tenant in-process
  // (agents/_shared/tenant_guard.py); this is the route-layer floor that
  // keeps an orgiq session from ever reaching them.
  const normalized = agentId.toLowerCase().replace(/_/g, '-');
  if (/(^|-)assessment-/.test(normalized)) return 'assessment';
  if (/supervisor/.test(normalized)) return null; // serves all tenants
  return 'orgiq';
}

/**
 * Whether a runtime serves this session's tenant. A listed runtime is named by
 * its id and its name (a control-plane id can be opaque), so every name it
 * goes by is read: any that marks it as another tenant's decides. The
 * cross-tenant admin sees every runtime.
 */
export function agentServesSession(names: string | Array<string | undefined>, session: { tenant: string; role: string } | null | undefined): boolean {
  const tenants = (Array.isArray(names) ? names : [names]).filter((n): n is string => !!n).map(agentTenant);
  const required = tenants.find((t) => t === 'assessment') ?? (tenants.includes(null) ? null : 'orgiq');
  if (!required) return true;
  return !!session && (session.role === 'admin' || session.tenant === required);
}

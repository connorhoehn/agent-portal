// Which tenants' records a Pipelines viewer may read and decide (ledger PL-1).
//
// Pipelines is the operations view across tenants, but it shows a viewer only
// the tenants they hold a grant in: a run, a definition, a queue entry, an
// approval, a dry-run record, a deck or a search hit whose context tenant is
// outside that set is not listed, and opening it by id answers as an unknown id
// does. The cross-tenant admin (CROSS_TENANT_ROLES) sees every tenant. Holding
// a Pipelines role alone puts no other tenant in view.
//
// The grants are the live ones: the session is reloaded through
// currentLiveSession (epoch, grants) on every read, the way the work graph's
// viewer is (lib/work-graph/authority.ts), so a revoked Work grant narrows the
// next request rather than the next cookie refresh.

import type { Request } from 'express';
import { AppError } from './async-handler.js';
import { rolesForTenant, type Session } from './session.js';
import { CROSS_TENANT_ROLES, TENANT_MANIFEST } from './tenants.generated.js';
import type { ContextTenant } from './pipeline-runs.js';

/** The tenants whose work Pipelines records. */
export const PIPELINES_CONTEXT_TENANTS: readonly ContextTenant[] = ['orgiq', 'assessment'];

export interface PipelinesScope {
  /** The cross-tenant admin: every tenant, including ones added later. */
  all: boolean;
  /** The tenants in view, in PIPELINES_CONTEXT_TENANTS order. */
  tenants: ContextTenant[];
}

export const NO_PIPELINES_SCOPE: PipelinesScope = Object.freeze({ all: false, tenants: [] }) as PipelinesScope;
export const ALL_PIPELINES_SCOPE: PipelinesScope = Object.freeze({ all: true, tenants: [...PIPELINES_CONTEXT_TENANTS] }) as PipelinesScope;

/** The scope a (live) session holds. No session, no tenants. */
export function pipelinesScopeFor(session: Pick<Session, 'sub' | 'role' | 'grants'> | null | undefined): PipelinesScope {
  if (!session?.sub) return NO_PIPELINES_SCOPE;
  if ((CROSS_TENANT_ROLES as readonly string[]).includes(session.role)) return ALL_PIPELINES_SCOPE;
  const grants = session.grants ?? {};
  return { all: false, tenants: PIPELINES_CONTEXT_TENANTS.filter((t) => rolesForTenant(grants, t).length > 0) };
}

/** May this scope see a record of `tenant`? A record with no tenant is the admin's alone. */
export function inPipelinesScope(scope: PipelinesScope, tenant: string | null | undefined): boolean {
  if (scope.all) return true;
  return !!tenant && (scope.tenants as readonly string[]).includes(tenant);
}

/** The request's live session, reloaded; 401 without one. */
export async function livePipelinesSession(req: Request): Promise<Session> {
  if (!req.session?.sub) throw new AppError(401, 'Unauthenticated');
  // Loaded lazily: providers import this module for the pure checks, and
  // live-principal pulls in the channel and document layers.
  const { currentLiveSession } = await import('./live-principal.js');
  return currentLiveSession(req.session);
}

/** The request's scope from its live grants. Memoised per request. */
export async function pipelinesScope(req: Request): Promise<PipelinesScope> {
  const held = (req as Request & { pipelinesScope?: PipelinesScope }).pipelinesScope;
  if (held) return held;
  const scope = pipelinesScopeFor(await livePipelinesSession(req));
  (req as Request & { pipelinesScope?: PipelinesScope }).pipelinesScope = scope;
  return scope;
}

/** "Work and Assessment": the tenants in view by their display names. */
export function pipelinesScopeNames(scope: PipelinesScope): string[] {
  return scope.tenants.map((t) => TENANT_MANIFEST[t].displayName);
}

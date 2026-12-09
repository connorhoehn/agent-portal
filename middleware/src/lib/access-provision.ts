// Provisioning and revocation for the access tenant
//
// The last approval calls `provisionAccess`; expiry (lib/access-expiry.ts) and
// any later revocation call `revokeAccess`. Both write ONLY the stores the rest
// of the app already reads:
//
//   tenant-role             ONE row in the beneficiary's grants, written by
//                           providers/identity.ts `grantRole` / `revokeRole`
//                           (user_tenant_roles) — never a `setGrants` of the
//                           merged set, whose read-modify-write lost a
//                           concurrent grant (2026-10-14)
//   capability              the same single-row write — a grant entry that is
//                           not a role (lib/session.ts CAPABILITY_GRANTS), e.g.
//                           orgiq `budgets-reader` for budget visibility
//   initiative-membership   a project_contributions row, through
//                           providers/projects.ts `addContribution`
//   sprint-envelope         a budget_grants row (2026-10-28), through
//                           lib/grant-envelope.ts — the SAME path
//                           POST /api/grants takes: initiative, the active
//                           sprint if one exists (else a standing grant),
//                           grantee = the beneficiary's person,
//                           allocated_usd = the requested amount,
//                           granted_by = the final approver, note = request id.
//                           Revocation deletes that row (providers/grants.ts
//                           `revokeGrant`), found by its note.
//
// then an `access_events` row and the request's own status. There is no
// second table of "effective access".
//
// The session epoch (decision A3, as decided 2026-10-13):
//   provision  does NOT bump. The granted role reaches the beneficiary's open
//              cookie at its next request (lib/session.ts reads the directory
//              on every request) without signing them out.
//   revoke     DOES bump (`bumpSessionEpoch`), so every cookie the beneficiary
//              holds is retired at its next read: removal never waits on a
//              refresh window and never survives in a copied cookie.
//
// Order and once-only:
//   provision  claim approved → provisioned (a compare-and-set; the loser does
//              nothing), write the grant (idempotent), then
//              provisioned → active with the `provisioned` event. A crash after
//              the claim leaves `provisioned`, which a retry resumes.
//   revoke     remove the grant (idempotent), bump, then claim
//              active|provisioned → expired|revoked with its event. Removing
//              first means a failed write never leaves a row that says
//              "revoked" over a grant that is still held.
// In-process calls on one request are serialized; across replicas the expiry
// sweeper holds the fleet lock, and the compare-and-set decides any race left.
//
// Separation of duties at provisioning (decision A7, lane A2): the submit
// pre-check read the beneficiary's grants as they stood then; a grant added
// since (another request, an admin edit) can create a conflict the approvers
// never saw. So provisionAccess re-evaluates the policies against the
// beneficiary's CURRENT grants before it writes anything. A `block` refuses:
// the request stays `approved`, a `sod-blocked` event is recorded and the
// requester, the beneficiary and the access admins hear about it (once per
// block, not per retry) — unless an access admin has recorded an override
// (POST /api/access/requests/:id/sod-override), which re-runs this.
//
// Mock mode: every write lands in a registered fixture (identity.grant-writes,
// initiatives, access.requests, access.events), so `POST /api/__mock/reset`
// undoes a provisioning. Outside the mock providers/access.ts answers 503
// until schema/access_schema.sql is applied (lane E).

import { AppError } from './async-handler.js';
import { bumpSessionEpoch, getUser, grantRole, listUsers, revokeRole } from '../providers/identity.js';
import { canGrant } from './grant-rule.js';
import { addContribution, removeContribution } from '../providers/projects.js';
import { missingEntry } from './access/items.js';
import { accessNow, casRequest, findRequest, listCatalog, listPolicies, listSteps, type AccessCatalogRow, type AccessRequestRow } from '../providers/access.js';
import { listGrants } from '../providers/budgets.js';
import { revokeGrant } from '../providers/grants.js';
import { listSprints } from '../providers/sprints.js';
import { grantEnvelope } from './grant-envelope.js';
import { requestItem } from './access/items.js';
import { sodConflicts, sodVerdict } from './access/sod.js';
import { notifyAccessRequest } from './social-notify.js';
import type { AccessDuration, SodConflict } from './access/types.js';

/** An audit reason is read by people: a calendar date (UTC, the store's zone), never an ISO stamp. */
export function expiryLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

const HOUR = 3_600_000;
/** How long each duration lasts once provisioned; `standing` has no end. */
export const DURATION_MS: Readonly<Record<AccessDuration, number | null>> = {
  '1h': HOUR, '4h': 4 * HOUR, '8h': 8 * HOUR, '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, '14d': 14 * 24 * HOUR, '30d': 30 * 24 * HOUR, '90d': 90 * 24 * HOUR, standing: null,
};

/** When access provisioned at `from` for `duration` ends, or null for standing. */
export function expiresAtFor(duration: AccessDuration, from: string): string | null {
  const ms = DURATION_MS[duration];
  return ms === null ? null : new Date(Date.parse(from) + ms).toISOString();
}

export class ProvisionError extends AppError {
  constructor(message: string) { super(409, message); }
}

/** Provisioning refused because a blocking SoD policy now applies and no override is recorded. */
export class SodBlockedError extends ProvisionError {
  constructor(message: string, public readonly conflicts: SodConflict[]) { super(message); }
}

export interface ProvisionOutcome {
  /** The stored request after the call. */
  request: AccessRequestRow;
  /** False when another caller already did it (idempotent re-provision / re-revoke). */
  changed: boolean;
}

// ── in-process serialization per request ────────────────────────────────────
const inFlight = new Map<string, Promise<unknown>>();
async function serialized<T>(requestId: string, fn: () => Promise<T>): Promise<T> {
  const prior = inFlight.get(requestId) ?? Promise.resolve();
  const run = prior.catch(() => undefined).then(fn);
  inFlight.set(requestId, run);
  try { return await run; } finally { if (inFlight.get(requestId) === run) inFlight.delete(requestId); }
}

function itemFor(request: AccessRequestRow): AccessCatalogRow {
  const item = requestItem(request, listCatalog());
  if (!item) throw new ProvisionError(`${request.itemId} is no longer in the catalog; ${request.id} cannot be provisioned or revoked`);
  return item;
}

async function beneficiaryOf(request: AccessRequestRow) {
  const user = await getUser(request.beneficiaryId, { authoritative: true });
  if (!user) throw new ProvisionError(`${request.beneficiaryId} is no longer in the directory`);
  return user;
}

/**
 * Write (or remove) the item for the beneficiary in the existing grant store. Idempotent.
 *
 * A role or capability is one row (`grantRole` / `revokeRole`: an idempotent
 * insert or a targeted delete), so two requests provisioning the same person
 * at once (SME and budget visibility, say), a provisioning racing a
 * revocation, or one racing an admin edit in /admin/identity/users each write
 * only their own row and never lose the other's — on the cluster and in the
 * mock alike, with no per-beneficiary lock. The native PostgreSQL contract
 * (lib/access/__tests__/access-postgres.test.ts) runs the same statements
 * under those races.
 */
async function applyGrant(request: AccessRequestRow, item: AccessCatalogRow, present: boolean): Promise<void> {
  // A system resource (lane access): Access's own grant row is the record; the connector that sets the
  // database role or bucket policy is not built, so there is nothing outside Access to write.
  if (item.kind === 'resource') { await beneficiaryOf(request); return; }
  // A capability (orgiq `budgets-reader`) is a grant entry like a role: same store, same write.
  if (item.kind === 'tenant-role' || item.kind === 'capability') {
    if (!item.role) throw new ProvisionError(`${item.id} names no ${item.kind === 'capability' ? 'capability' : 'role'}`);
    // The beneficiary must still be in the directory; the write itself needs no read of their grants.
    await beneficiaryOf(request);
    await (present ? grantRole : revokeRole)(request.beneficiaryId, item.tenant, item.role);
    return;
  }
  const user = await beneficiaryOf(request);
  if (!item.projectId) throw new ProvisionError(`${item.id} names no initiative`);
  if (item.kind === 'sprint-envelope') {
    if (!user.personId) throw new ProvisionError(`${user.displayName} has no linked person; a sprint envelope is granted to a person`);
    if (present) await grantEnvelopeFor(request, item.projectId, user.personId);
    else await revokeEnvelopeFor(request, item.projectId);
    return;
  }
  if (!user.personId) throw new ProvisionError(`${user.displayName} has no linked person; an initiative membership needs one`);
  if (present) await addContribution(item.projectId, user.personId);
  else await removeContribution(item.projectId, user.personId);
}

/** The grant row this request provisioned, found by its note (the request id), or null. */
async function envelopeGrantOf(request: Pick<AccessRequestRow, 'id'>, projectId: string) {
  return (await listGrants(projectId)).find((g) => g.note === request.id) ?? null;
}

/**
 * Provision a sprint envelope: ONE budget_grants row on the initiative, scoped
 * to its active sprint when there is one (the newest, as listSprints orders
 * them) and standing otherwise, for the requested amount, authorized by the
 * final approver (the last approved step's decider), noted with the request id
 * so the row and the request can find each other. Idempotent: a row already
 * noted with this request is the row.
 */
async function grantEnvelopeFor(request: AccessRequestRow, projectId: string, personId: string): Promise<void> {
  if (await envelopeGrantOf(request, projectId)) return;
  if (request.requestedUsd == null || !(request.requestedUsd > 0)) throw new ProvisionError(`${request.id} asks for no amount; a sprint envelope needs one`);
  const approved = listSteps(request.id).filter((s) => s.status === 'approved' && s.decidedBy)
    .sort((a, b) => (b.decidedAt ?? '').localeCompare(a.decidedAt ?? '') || b.step - a.step);
  const grantedBy = approved[0]?.decidedBy ?? null;
  const active = await listSprints({ orgProjectId: projectId, status: 'active', limit: 1 });
  await grantEnvelope({
    orgProjectId: projectId, sprintId: active[0]?.id ?? null, granteePersonId: personId,
    amountUsd: request.requestedUsd, grantedBy, note: request.id,
  });
}

/** The inverse: delete the grant row this request provisioned. Nothing to delete is already revoked. */
async function revokeEnvelopeFor(request: AccessRequestRow, projectId: string): Promise<void> {
  const grant = await envelopeGrantOf(request, projectId);
  if (grant) await revokeGrant(grant.id);
}

async function names(request: AccessRequestRow, actorId: string | null) {
  const [beneficiary, actor] = await Promise.all([
    getUser(request.beneficiaryId).catch(() => null),
    actorId ? getUser(actorId).catch(() => null) : Promise.resolve(null),
  ]);
  return { beneficiaryName: beneficiary?.displayName ?? request.beneficiaryId, actorName: actor?.displayName ?? actorId };
}

/**
 * Provision an approved request: write the grant (no epoch bump — it reaches
 * open cookies at the grants refresh), record `provisioned`, set provisionedAt / expiresAt and move it to
 * `active`. Calling it again on an active request changes nothing.
 */
export async function provisionAccess(request: Pick<AccessRequestRow, 'id'>): Promise<ProvisionOutcome> {
  return serialized(request.id, async () => {
    const current = findRequest(request.id);
    if (!current) throw new AppError(404, `No request ${request.id}`);
    if (current.status === 'active') return { request: current, changed: false };
    if (current.status !== 'approved' && current.status !== 'provisioned') {
      throw new ProvisionError(`${current.id} is ${current.status}; only an approved request is provisioned`);
    }
    if (current.kind === 'revocation') throw new ProvisionError(`${current.id} is a revocation; it is never provisioned`);
    const item = itemFor(current);
    // Refuse what can never be written BEFORE claiming the row, so a request
    // that cannot be provisioned stays `approved` and says why.
    const beneficiary = await beneficiaryOf(current);
    if ((item.kind === 'initiative-membership' || item.kind === 'sprint-envelope') && !beneficiary.personId) {
      throw new ProvisionError(`${beneficiary.displayName} has no linked person; ${item.kind === 'sprint-envelope' ? 'a sprint envelope' : 'an initiative membership'} needs one`);
    }
    // Ledger AC-2 (PA-23), checked again at grant: an item the beneficiary could not reach is never written alone.
    const entry = missingEntry(item, beneficiary.grants);
    if (entry && !current.entryRole) {
      throw new ProvisionError(`${beneficiary.displayName} holds no role in the workspace ${item.title} belongs to, so it would not let them in; file it again with the entry role added`);
    }
    if (item.kind === 'sprint-envelope' && (current.requestedUsd == null || !(current.requestedUsd > 0))) {
      throw new ProvisionError(`${current.id} asks for no amount; a sprint envelope needs one`);
    }
    // The one grant rule (lib/grant-rule.ts). Provisioning writes for an
    // approval, never as an admin session, so `admin` is refused whatever the
    // catalog says; the write is scoped to the item's own tenant.
    if ((item.kind === 'tenant-role' || item.kind === 'capability') && item.role) {
      const verdict = canGrant({ role: 'access-provisioning', tenant: item.tenant }, item.tenant, item.role);
      if (!verdict.ok) throw new ProvisionError(`${item.title} cannot be provisioned: ${verdict.reason}`);
    }
    const now = accessNow();
    // SoD against the beneficiary's grants NOW (A7), not the submit-time snapshot.
    if (current.status === 'approved' && !current.sodOverriddenBy) {
      const conflicts = sodConflicts(item, beneficiary.grants, listPolicies());
      if (sodVerdict(conflicts) === 'block') {
        const blocking = conflicts.filter((c) => c.severity === 'block');
        const why = blocking.map((c) => `${c.policyId}: ${c.reason}`).join(' ');
        // Record the block once: a retry over the same block adds no event and rings no bell.
        if (current.sodVerdict !== 'block') {
          const marked = casRequest(current.id, { from: ['approved'] }, { sodVerdict: 'block' },
            [{ kind: 'sod-blocked', before: 'approved', after: 'approved', reason: why }], null, now);
          if (marked) {
            const admins = (await listUsers({ authoritative: true }).catch(() => []))
              .filter((u) => (u.grants['access'] ?? []).includes('access-admin')).map((u) => u.id);
            await notifyAccessRequest({
              kind: 'sod-blocked', requestId: current.id, itemTitle: item.title, requesterId: current.requesterId, beneficiaryId: current.beneficiaryId,
              ...(await names(current, null)), actorId: null, approverIds: admins, comment: why,
            });
          }
        }
        throw new SodBlockedError(`Separation of duties blocks ${item.title} for ${beneficiary.displayName} now (${blocking.map((c) => c.policyId).join(', ')}); an access admin must record an override before it is provisioned`, conflicts);
      }
    }
    // A renewal (ledger AC-3) continues the grant it renews: its term starts where the old one ends, when that is still ahead.
    const renewed = current.renewsRequestId ? findRequest(current.renewsRequestId) : null;
    const continues = renewed && renewed.status === 'active' && renewed.expiresAt && renewed.expiresAt > now ? renewed : null;
    const expiresAt = expiresAtFor(current.duration, continues ? continues.expiresAt! : now);
    let claimed = current;
    if (current.status === 'approved') {
      const won = casRequest(current.id, { from: ['approved'] }, { status: 'provisioned', provisionedAt: now, expiresAt }, [], null, now);
      if (!won) return { request: findRequest(current.id) ?? current, changed: false };
      claimed = won;
    }
    try {
      // No epoch bump here (A3): the grant reaches open cookies at the grants refresh.
      // The entry role the request carries (ledger AC-2) first, so the item is usable the moment it lands.
      // It stays when the item ends: it is the workspace's least role, and a review campaign covers it.
      if (claimed.entryRole && missingEntry(item, beneficiary.grants)) await grantRole(claimed.beneficiaryId, item.tenant, claimed.entryRole);
      await applyGrant(claimed, item, true);
    } catch (err) {
      // The grant write failed: hand the claim back, so the row says `approved`
      // (decided, not in effect) rather than `provisioned` over nothing.
      if (current.status === 'approved') casRequest(claimed.id, { from: ['provisioned'] }, { status: 'approved', provisionedAt: null, expiresAt: null }, [], null, now);
      throw err;
    }
    const done = casRequest(claimed.id, { from: ['provisioned'] },
      { status: 'active', provisionedAt: claimed.provisionedAt ?? now, expiresAt: claimed.expiresAt ?? expiresAt },
      [{ kind: 'provisioned', before: 'approved', after: 'active', reason: `${claimed.expiresAt ? `Expires ${expiryLabel(claimed.expiresAt)}` : 'Standing'}${claimed.entryRole ? `; with ${claimed.entryRole} in ${item.tenant} to enter the workspace` : ''}${claimed.sodOverriddenBy ? '; granted by policy override' : ''}` }], null, now);
    if (!done) return { request: findRequest(claimed.id) ?? claimed, changed: false };
    if (continues) {
      // The old record hands its term over; the access itself never lapsed, so nothing is removed and no session ends.
      casRequest(continues.id, { from: ['active'] }, { status: 'renewed' },
        [{ kind: 'renewed', before: 'active', after: 'renewed', reason: `Renewed by ${done.id}; the access continues until ${done.expiresAt ? expiryLabel(done.expiresAt) : 'it is revoked'}` }], null, now);
    }
    await notifyAccessRequest({
      kind: 'provisioned', requestId: done.id, itemTitle: item.title, requesterId: done.requesterId, beneficiaryId: done.beneficiaryId,
      ...(await names(done, null)), actorId: null, expiresAt: done.expiresAt,
    });
    return { request: done, changed: true };
  });
}

export interface RevokeOptions {
  /** `expired` for the sweeper (the default with no actor), `revoked` for a person's or policy's decision. */
  outcome?: 'expired' | 'revoked';
}

/**
 * The inverse of provisionAccess: remove the role / contribution, bump the
 * beneficiary's epoch, record `expired` or `revoked` (actor null = the system)
 * and stamp revokedAt. A request that is no longer active changes nothing.
 */
export async function revokeAccess(request: Pick<AccessRequestRow, 'id'>, reason: string | null, actorId: string | null, options: RevokeOptions = {}): Promise<ProvisionOutcome> {
  const outcome = options.outcome ?? (actorId ? 'revoked' : 'expired');
  return serialized(request.id, async () => {
    const current = findRequest(request.id);
    if (!current) throw new AppError(404, `No request ${request.id}`);
    if (current.status !== 'active' && current.status !== 'provisioned') return { request: current, changed: false };
    const item = itemFor(current);
    await applyGrant(current, item, false);
    await bumpSessionEpoch(current.beneficiaryId);
    const now = accessNow();
    const done = casRequest(current.id, { from: ['active', 'provisioned'] }, { status: outcome, revokedAt: now },
      [{ kind: outcome, before: current.status, after: outcome, reason }], actorId, now);
    if (!done) return { request: findRequest(current.id) ?? current, changed: false };
    await notifyAccessRequest({
      kind: outcome, requestId: done.id, itemTitle: item.title, requesterId: done.requesterId, beneficiaryId: done.beneficiaryId,
      ...(await names(done, actorId)), actorId, comment: reason,
    });
    return { request: done, changed: true };
  });
}

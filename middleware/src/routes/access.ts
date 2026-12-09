// /api/access — the access tenant's API
// (wire shapes).
//
// Mounted in index.ts as `app.use('/api/access', requireTenant('access'), accessRouter)`.
// Cedar gates each route (ViewAccess / RequestAccess / DecideAccess /
// ManageAccessPolicy); the two rules Cedar cannot see run here, after it,
// with contract tests (routes/__tests__/access.test.ts):
//   * nobody decides a request they submitted or benefit from → 403;
//   * a step is decided once → 409.
// Who may decide a step is resolved live from the directory on every read and
// decision (lib/access/chain.ts), never read off the request.
//
// Lane A1: the last approval provisions
// (lib/access-provision.ts — setGrants / the contribution writer, the epoch
// bump, `provisioned` → `active`); expiry is lib/access-expiry.ts; the bell
// items go through lib/social-notify.ts `notifyAccessRequest`; the request's
// thread `access:req:<id>` is admitted by the gateway under this file's read
// rule (lib/access/thread.ts).
//
// Escalation timers and delegation (2026-10-14):
// a step past its SLA escalates
// (lib/access-escalation.ts) and every read resolves deciders at the step's
// level; an approver hands their decisions to another approver for a window
// (`/delegations`, lib/access/delegation.ts) and a delegate's decision records
// whom it was made for.
//
// Lane A2: separation of duties is evaluated
// at submit (the 409 pre-check below) and again at provisioning against the
// beneficiary's CURRENT grants (lib/access-provision.ts); a block there leaves
// the request `approved` until an access admin records an override
// (`POST /requests/:id/sod-override`, which re-runs the provisioning). An
// access admin revokes an active grant by hand (`POST /requests/:id/revoke`).
// Review campaigns (`/reviews*`) certify the standing grants of one tenant; a
// `revoke` decision is a pre-approved revocation request (kind `revocation`)
// revoked through lib/access-provision.ts `revokeAccess` with the reviewer as
// the actor.

import { applyRules, describeRule } from '../lib/access/decision-rules.js';
import { Router, type Request } from 'express';
import { AppError, asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { isAllowed, requireAction, resolveSession } from '../lib/authz.js';
import { ACCESS_DECIDER_ROLES, BUDGET_OWNER_ROLE, decidingOnBehalfOf, eligibility, eligibleDeciders, nextEscalationLevel, personFor, planChain, TENANT_STEWARD_ROLE } from '../lib/access/chain.js';
import { delegationRefusal, delegationState, MAX_DELEGATION_DAYS } from '../lib/access/delegation.js';
import { escalatesAt, escalationSlaMs } from '../lib/access-escalation.js';
import { renewalOpensAt } from '../lib/access-expiry.js';
import { sodConflicts, sodVerdict } from '../lib/access/sod.js';
import { answerInfo, decide, isOpen, ELEVATED_STATUSES, submitRows, TransitionError, withdraw, currentStep, blockRows, releaseBlocked, rejectBlocked } from '../lib/access/status.js';
import { canFlags, decideRefusal, isParty, managesBeneficiary, mayRead, type AccessActor } from '../lib/access/rules.js';
import { grantItemId, missingEntry, requestItem, roleItem, TENANT_TITLES } from '../lib/access/items.js';
import { TENANT_MANIFEST } from '../lib/tenants.generated.js';
import {
  ACCESS_KINDS, ACCESS_TENANTS, DURATIONS, REQUEST_STATUSES, requestThread,
  type AccessDelegation, type AccessDirectory, type AccessDuration, type AccessEvent, type AccessRequestPreview, type EnvelopeForecast, type Person, type AccessPolicy, type AccessRequest,
  type AccessReview, type AccessReviewItem, type AccessTenant, type EntryNeed, type CatalogItem, type Decision, type DirectoryUser,
} from '../lib/access/types.js';
import { recordUserId } from '../lib/record-owner.js';
import { getWorkItem } from '../providers/work-items.js';
import { expiresAtFor, expiryLabel, provisionAccess, revokeAccess, SodBlockedError } from '../lib/access-provision.js';
import { notifyAccessDelegation, notifyAccessRequest, type AccessNotifyKind } from '../lib/social-notify.js';
import {
  accessNow, appendAuditEvent, casRequest, casReviewItem, closeReviewEarly, closeReviewIfDecided, decideCatalogChange, insertCatalogItem, proposeCatalogChange, setCatalogRetired, endDelegation, insertDelegation, insertRequest, insertReview, isDerivedCatalogItem, listCatalog, listDelegations, listEvents,
  listPolicies, listRequests, listRules, listReviewItems, listReviews, listSteps, loadDirectory, nextRequestId, saveTransition, updateCatalogItem, updatePolicy, withDirectoryUser,
  type AccessCatalogRow, type AccessDelegationRow, type AccessPolicyRow, type AccessRequestRow, type AccessReviewItemRow, type AccessReviewRow, type AccessStepRow,
} from '../providers/access.js';
import { ACCESS_COMMIT_MAX_ROWS } from '../lib/access/store.js';

export const accessRouter = Router();

// ─── helpers ────────────────────────────────────────────────────────────────

const MIN_JUSTIFICATION = 20;
/** An SoD override's reason (decision A7): long enough to say why the conflict is acceptable. */
const MIN_OVERRIDE_REASON = 20;
const MAX_TITLE = 200;
const MAX_TEXT = 2000;

/** Refuse any body key outside `allowed` (unknown keys are 400). */
export function bodyOf(req: Request, allowed: readonly string[]): Record<string, unknown> {
  const body = req.body;
  if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body))) throw new ValidationError('Body must be a JSON object');
  const b = (body ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(b).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new ValidationError(`Unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`);
  return b;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export interface Ctx { actor: AccessActor; dir: AccessDirectory; self: DirectoryUser | null }

export async function context(req: Request): Promise<Ctx> {
  const session = resolveSession(req);
  if (!session) throw new AppError(401, 'Sign in first');
  const principal = { sub: session.sub, tenant: session.tenant, role: session.role };
  const [listed, mayDecide, mayProvision, mayManagePolicy] = await Promise.all([
    loadDirectory(), isAllowed(principal, 'DecideAccess'), isAllowed(principal, 'ProvisionAccess'), isAllowed(principal, 'ManageAccessPolicy'),
  ]);
  // A clone acts as its persona for record ownership (lib/record-owner.ts): a
  // clone of Rhea reads and writes Rhea's requests, and a clone of Omar decides
  // as Omar — the directory holds Omar once, never "Omar Haddad, Omar Haddad".
  const actorId = recordUserId(session.sub);
  const dir = await withDirectoryUser(listed, actorId);
  const self = dir.users.find((u) => u.id === actorId) ?? null;
  return { dir, self, actor: { id: actorId, personId: self?.personId ?? null, role: session.role, mayDecide, mayProvision, mayManagePolicy } };
}

/** Does `who` hold the item now (a tenant role, a contribution on the initiative, or an active sprint envelope on it)? */
function holdsItem(item: AccessCatalogRow, who: DirectoryUser | null, dir: AccessDirectory): boolean {
  if (!who) return false;
  // A system resource's grant is Access's own row: held while a grant for it is active.
  if (item.kind === 'resource') return listRequests().some((r) => r.kind === 'grant' && r.itemId === item.id && r.beneficiaryId === who.id && r.status === 'active');
  if (item.kind === 'tenant-role' || item.kind === 'capability') return !!item.role && (who.grants[item.tenant] ?? []).includes(item.role);
  if (item.kind === 'sprint-envelope') {
    // An ACTIVE budget grant on the initiative (lib/bot-runner.ts isActiveGrant): the same
    // fact the dispatch gate reads, so "already holds" and "may dispatch" agree.
    const holders = item.projectId ? dir.envelopeHolders?.(item.projectId) ?? [] : [];
    return !!who.personId && holders.includes(who.personId);
  }
  const members = item.projectId ? dir.initiative(item.projectId)?.memberPersonIds ?? [] : [];
  return !!who.personId && members.includes(who.personId);
}

function catalogItem(row: AccessCatalogRow, ctx: Ctx, policies: readonly AccessPolicyRow[]): CatalogItem {
  return {
    id: row.id, kind: row.kind, tenant: row.tenant,
    ...(row.role ? { role: row.role } : {}), ...(row.projectId ? { projectId: row.projectId } : {}),
    title: row.title, description: row.description, sensitive: row.sensitive,
    defaultDuration: row.defaultDuration, stewardRule: row.stewardRule,
    heldByActor: holdsItem(row, ctx.self, ctx.dir),
    sodConflicts: sodConflicts(row, ctx.self?.grants ?? {}, policies),
  };
}

/** A catalog item no longer in the catalog still renders the request that named it. */
function missingItem(id: string): AccessCatalogRow {
  return { id, kind: 'tenant-role', tenant: 'orgiq', role: null, projectId: null, title: id, description: 'This item is no longer in the catalog.', sensitive: false, defaultDuration: '30d', stewardRule: 'tenant-steward' };
}

export interface World { catalog: Map<string, AccessCatalogRow>; policies: AccessPolicyRow[]; steps: Map<string, AccessStepRow[]>; requests: AccessRequestRow[]; now: string }

export function world(): World {
  const steps = new Map<string, AccessStepRow[]>();
  for (const s of listSteps()) steps.set(s.requestId, [...(steps.get(s.requestId) ?? []), s]);
  for (const list of steps.values()) list.sort((a, b) => a.step - b.step);
  return { catalog: new Map(listCatalog().map((i) => [i.id, i])), policies: listPolicies(), steps, requests: listRequests(), now: accessNow() };
}

/** The item a request acts on: its catalog row, or a revocation's role descriptor (lib/access/items.ts). */
export const itemOf = (r: AccessRequestRow, w: World): AccessCatalogRow | undefined => requestItem(r, [...w.catalog.values()]);

/** The live SoD verdict for a grant request against the beneficiary's CURRENT grants (A7). */
function liveSod(r: AccessRequestRow, item: AccessCatalogRow, ctx: Ctx, w: World) {
  const beneficiary = ctx.dir.users.find((u) => u.id === r.beneficiaryId) ?? null;
  const conflicts = r.kind === 'revocation' ? [] : sodConflicts(item, beneficiary?.grants ?? {}, w.policies);
  return { conflicts, verdict: sodVerdict(conflicts) };
}

/** May the actor record an SoD override on this request now? */
const mayOverride = (r: AccessRequestRow, live: { verdict: string; conflicts?: ReadonlyArray<{ severity: string; noOverride?: true }> }, ctx: Ctx): boolean =>
  !!ctx.actor.mayManagePolicy && r.kind === 'grant' && !r.sodOverriddenBy && live.verdict === 'block'
  && !(live.conflicts ?? []).some((c) => c.severity === 'block' && c.noOverride)
  && !isParty(ctx.actor.id, r) && (isOpen(r.status) || r.status === 'approved' || r.status === 'blocked');

/** Ledger AC-2 (PA-23): an entry role as the page names it. */
function entryNeed(tenant: string, role: string): EntryNeed {
  const known = listCatalog().find((i) => i.kind === 'tenant-role' && i.tenant === tenant && i.role === role);
  return { tenant, role, title: known?.title ?? `${role.replace(/^./, (c) => c.toUpperCase())} in ${TENANT_TITLES[tenant as AccessTenant] ?? tenant}` };
}

/** Ledger AC-2: the access admins who may override or reject a blocked request — never one of its parties. */
const overriders = (r: AccessRequestRow, ctx: Ctx): string[] =>
  ctx.dir.users.filter((u) => (u.grants['access'] ?? []).includes('access-admin') && !isParty(u.id, r)).map((u) => u.id);

/** A grant that is in force now and has an end (ledger AC-3). */
const liveTimeBound = (r: AccessRequestRow): boolean => r.kind === 'grant' && r.status === 'active' && !!r.expiresAt;

/** The renewal filed for `r` that is still open or has taken over its term, if any. */
const renewalOf = (r: AccessRequestRow, w: World): AccessRequestRow | undefined =>
  w.requests.find((x) => x.renewsRequestId === r.id && (isOpen(x.status) || x.status === 'approved' || ELEVATED_STATUSES.has(x.status)));

/**
 * Why `ctx` may not renew `r` now, or null when they may (ledger AC-3): a
 * party to the grant or an access admin, on a live time-bound grant (not a
 * sprint envelope, whose amount is asked for afresh), inside its warning
 * window, with no renewal already filed.
 */
function renewRefusal(r: AccessRequestRow, ctx: Ctx, w: World): { status: 403 | 409; error: string } | null {
  if (!isParty(ctx.actor.id, r) && !ctx.actor.mayProvision) return { status: 403, error: 'Only the requester, the beneficiary or an access admin renews a grant' };
  if (!liveTimeBound(r)) return { status: 409, error: `${r.id} is not a time-bound grant in force; there is nothing to renew` };
  const item = itemOf(r, w);
  if (!item || item.kind === 'sprint-envelope') return { status: 409, error: 'A sprint envelope is not renewed; ask for a new amount instead' };
  const opens = renewalOpensAt(r)!;
  if (w.now < opens) return { status: 409, error: `Renewal opens ${expiryLabel(opens)}, when the grant enters its warning window` };
  const open = renewalOf(r, w);
  if (open) return { status: 409, error: `${open.id} already renews ${r.id}` };
  return null;
}

/** Where a request is, in one sentence: who it waits on now and since when, or how it ended. */
export function whereItIs(r: AccessRequestRow, steps: ReadonlyArray<{ kind: string; status: string; eligible: ReadonlyArray<{ displayName: string }>; currentSince: string | null }>, now: string): string {
  const ago = (iso: string | null): string => {
    if (!iso) return '';
    const h = Math.max(0, Math.round((Date.parse(now) - Date.parse(iso)) / 3_600_000));
    return h < 1 ? ' for under an hour' : h < 48 ? ` for ${h} hour${h === 1 ? '' : 's'}` : ` for ${Math.round(h / 24)} days`;
  };
  const day = (iso: string | null | undefined) => (iso ? expiryLabel(iso) : '');
  const stepWord: Record<string, string> = { manager: 'manager', steward: 'owner', 'access-admin': 'access admin' };
  if (r.status === 'blocked') return 'Stopped by a separation-of-duties policy; waiting on an access admin to allow an exception or reject it.';
  if (isOpen(r.status)) {
    const s = steps.find((x) => x.status === 'current' || x.status === 'info-requested');
    if (!s) return 'Submitted; no step is waiting on anyone yet.';
    if (s.status === 'info-requested') return `Waiting on the requester to answer a question from the ${stepWord[s.kind] ?? s.kind}${ago(s.currentSince)}.`;
    const names = s.eligible.map((p) => p.displayName);
    const who = names.length === 0 ? 'nobody yet (it escalates to the access admins)' : names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`;
    const left = steps.filter((x) => x.status === 'waiting').length;
    return `Waiting on ${who} (the ${stepWord[s.kind] ?? s.kind} step)${ago(s.currentSince)}${left ? `; ${left} more step${left === 1 ? '' : 's'} after this` : ''}.`;
  }
  if (r.status === 'active') {
    const base = r.expiresAt ? `Active until ${day(r.expiresAt)}` : 'Active with no end date';
    if (r.breakGlass && !r.breakGlass.outcome) return `${base}. Break-glass access: waiting on an approver to review it.`;
    return `${base}.`;
  }
  if (r.status === 'approved') return 'Approved; the grant is being made.';
  if (r.status === 'expired') return `Ended on ${day(r.expiresAt)} when its time ran out.`;
  if (r.status === 'revoked') return `Revoked on ${day(r.revokedAt)}.`;
  if (r.status === 'renewed') return 'Carried on by a renewal.';
  if (r.status === 'rejected') return `Rejected on ${day(r.decidedAt)}.`;
  if (r.status === 'withdrawn') return 'Withdrawn by the requester.';
  return r.status;
}

export function present(r: AccessRequestRow, ctx: Ctx, w: World): AccessRequest {
  const out = presentRow(r, ctx, w);
  return { ...out, whereItIs: whereItIs(r, out.steps, w.now) };
}

function presentRow(r: AccessRequestRow, ctx: Ctx, w: World): AccessRequest {
  const steps = w.steps.get(r.id) ?? [];
  const row = itemOf(r, w);
  const item = row ?? missingItem(r.itemId);
  const live = liveSod(r, item, ctx, w);
  const conflicts = live.conflicts;
  return {
    id: r.id,
    kind: r.kind,
    reviewId: r.reviewId,
    requester: personFor(ctx.dir, r.requesterId)!,
    beneficiary: personFor(ctx.dir, r.beneficiaryId)!,
    item: catalogItem(item, ctx, w.policies),
    justification: r.justification,
    duration: r.duration,
    requestedUsd: r.requestedUsd,
    forecast: r.forecast,
    status: r.status,
    steps: steps.map((s) => {
      const live = row && isOpen(r.status) && (s.status === 'current' || s.status === 'waiting' || s.status === 'info-requested')
        ? eligibility(s.kind, row, r, ctx.dir, s.escalationLevel) : null;
      return {
        step: s.step, kind: s.kind, status: s.status,
        decidedBy: personFor(ctx.dir, s.decidedBy), decidedAt: s.decidedAt, comment: s.comment,
        question: s.question ?? null, askedBy: personFor(ctx.dir, s.askedBy ?? null), answer: s.answer ?? null,
        answeredBy: personFor(ctx.dir, s.answeredBy ?? null), answeredAt: s.answeredAt ?? null,
        eligible: live?.people ?? [], escalated: live?.escalated ?? null,
        currentSince: s.currentSince, escalationLevel: s.escalationLevel, escalatedAt: s.escalatedAt,
        // A timer that would add nobody new (the access admins already decide this step) is no escalation to announce.
        escalatesAt: isOpen(r.status) && r.kind === 'grant' && (!row || nextEscalationLevel(s.kind, row, r, ctx.dir, s.escalationLevel) !== null) ? escalatesAt(s) : null,
        decidedOnBehalfOf: personFor(ctx.dir, s.delegatedFrom),
      };
    }),
    submittedAt: r.submittedAt,
    decidedAt: r.decidedAt, provisionedAt: r.provisionedAt, expiresAt: r.expiresAt, revokedAt: r.revokedAt,
    expiresInMs: liveTimeBound(r) ? Date.parse(r.expiresAt!) - Date.parse(w.now) : null,
    renewsRequestId: r.renewsRequestId ?? null,
    entryRole: r.entryRole && row ? entryNeed(row.tenant, r.entryRole) : null,
    asOf: w.now,
    // A renewed record keeps the link to the renewal that carries its access on.
    renewal: liveTimeBound(r) || (r.status === 'renewed' && r.expiresAt) ? { opensAt: renewalOpensAt(r)!, requestId: renewalOf(r, w)?.id ?? null } : null,
    sod: {
      verdict: r.sodOverriddenBy ? r.sodVerdict : sodVerdict(conflicts), conflicts,
      overriddenBy: personFor(ctx.dir, r.sodOverriddenBy), overrideReason: r.sodOverrideReason,
    },
    can: {
      ...canFlags(ctx.actor, r, steps, row, ctx.dir),
      revoke: ctx.actor.mayProvision && r.kind === 'grant' && r.status === 'active',
      overrideSod: mayOverride(r, live, ctx),
      renew: renewRefusal(r, ctx, w) === null,
    },
    thread: requestThread(r.id),
    breakGlass: r.breakGlass ? { reason: r.breakGlass.reason, reviewedBy: personFor(ctx.dir, r.breakGlass.reviewedBy), reviewedAt: r.breakGlass.reviewedAt, outcome: r.breakGlass.outcome } : null,
    autoApprovedBy: r.autoApprovedBy ? { ruleId: r.autoApprovedBy, title: listRules().find((x) => x.id === r.autoApprovedBy)?.title ?? 'a decision rule' } : null,
    lastUsedAt: r.lastUsedAt ?? null,
  };
}

export const readable = (ctx: Ctx, w: World) => (r: AccessRequestRow) => mayRead(ctx.actor, r, w.steps.get(r.id) ?? [], itemOf(r, w), ctx.dir);

/** Requests whose current step the actor may decide now (never their own). */
function approvalsFor(ctx: Ctx, w: World, requests: readonly AccessRequestRow[]): AccessRequestRow[] {
  if (!ctx.actor.mayDecide) return [];
  return requests.filter((r) => {
    if (!isOpen(r.status) || isParty(ctx.actor.id, r)) return false;
    const cur = currentStep(w.steps.get(r.id) ?? []);
    const item = w.catalog.get(r.itemId);
    return !!cur && !!item && eligibleDeciders(cur.kind, item, r, ctx.dir, cur.escalationLevel).some((p) => p.id === ctx.actor.id);
  });
}

const newestFirst = (a: { submittedAt: string }, b: { submittedAt: string }) => b.submittedAt.localeCompare(a.submittedAt);

function matchesQuery(r: AccessRequest, q: string | undefined): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return [r.id, r.item.title, r.justification, r.requester.displayName, r.beneficiary.displayName]
    .some((s) => s.toLowerCase().includes(needle));
}

function presentPolicy(p: AccessPolicyRow, dir: AccessDirectory): AccessPolicy {
  return { id: p.id, title: p.title, reason: p.reason, severity: p.severity, left: p.left, right: p.right, overridable: p.overridable !== false, updatedAt: p.updatedAt, updatedBy: personFor(dir, p.updatedBy) };
}

export function loadRequest(id: string): AccessRequestRow {
  const r = listRequests().find((x) => x.id === id);
  if (!r) throw new NotFoundError(`No request ${id}`);
  return r;
}

/**
 * The bell for one transition (decision A8): the parties hear about decisions,
 * and whoever may decide the request's current step NOW hears that it waits
 * on them. Never fails the write it follows (notify() swallows its errors).
 */
async function bell(kind: AccessNotifyKind, r: AccessRequestRow, ctx: Ctx, extra: { step?: number | null; comment?: string | null } = {}): Promise<void> {
  const row = listCatalog().find((i) => i.id === r.itemId);
  const base = {
    requestId: r.id, itemTitle: row?.title ?? r.itemId, requesterId: r.requesterId, beneficiaryId: r.beneficiaryId,
    beneficiaryName: personFor(ctx.dir, r.beneficiaryId)?.displayName ?? null,
    actorId: ctx.actor.id, actorName: ctx.self?.displayName ?? null, ...extra,
  };
  await notifyAccessRequest({ kind, ...base });
}

/** Tell whoever may decide the current step now (resolved live) that it waits on them. */
async function bellApprovers(kind: 'submitted' | 'awaiting', r: AccessRequestRow, ctx: Ctx): Promise<void> {
  const row = listCatalog().find((i) => i.id === r.itemId);
  const cur = currentStep(listSteps(r.id));
  if (!row || !cur) return;
  const approverIds = eligibleDeciders(cur.kind, row, r, ctx.dir, cur.escalationLevel).map((p) => p.id);
  await notifyAccessRequest({
    kind, requestId: r.id, itemTitle: row.title, requesterId: r.requesterId, beneficiaryId: r.beneficiaryId,
    beneficiaryName: personFor(ctx.dir, r.beneficiaryId)?.displayName ?? null, actorId: ctx.actor.id, actorName: ctx.self?.displayName ?? null,
    approverIds, step: cur.step,
  });
}

// ─── reads ──────────────────────────────────────────────────────────────────

accessRouter.get('/summary', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const w = world();
  const requests = listRequests();
  const visible = requests.filter(readable(ctx, w));
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    openRequests: visible.filter((r) => isOpen(r.status)).length,
    pendingForMe: approvalsFor(ctx, w, requests).length,
    activeElevations: visible.filter((r) => r.kind === 'grant' && ELEVATED_STATUSES.has(r.status)).length,
    policies: w.policies.length,
    // Open review campaigns (lane A2), counted from the rows.
    reviews: listReviews().filter((v) => v.status === 'open').length,
  });
}));

accessRouter.get('/catalog', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const policies = listPolicies();
  const kind = str(req.query['kind']);
  const tenant = str(req.query['tenant']);
  const q = str(req.query['q'])?.toLowerCase();
  if (kind && !(ACCESS_KINDS as readonly string[]).includes(kind)) throw new ValidationError(`Unknown kind: ${kind}`);
  if (tenant && !(ACCESS_TENANTS as readonly string[]).includes(tenant)) throw new ValidationError(`Unknown tenant: ${tenant}`);
  // The derived sprint envelopes (one per initiative, lib/access/items.ts) are
  // listed only when asked for by kind (`?kind=sprint-envelope`). They are filed
  // from the dispatch drawer (POST /api/access-requests/envelope), which carries
  // the amount and forecast; the Access catalog and its request form cannot (a
  // sprint-envelope item requires `requestedUsd`, which the form never asks), so
  // listing them there offered fourteen rows the form would refuse to file.
  const items = listCatalog()
    .filter((i) => kind === 'sprint-envelope' || !isDerivedCatalogItem(i.id))
    // Ledger AC-2 (PA-9): a retired item, or an added one still waiting for a second access admin, takes no requests.
    .filter((i) => !closedToRequests(i))
    .filter((i) => (!kind || i.kind === kind) && (!tenant || i.tenant === tenant)
      && (!q || i.title.toLowerCase().includes(q) || i.description.toLowerCase().includes(q) || i.id.includes(q)))
    .map((i) => catalogItem(i, ctx, policies));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items });
}));

accessRouter.get('/requests', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const scope = str(req.query['scope']) ?? 'mine';
  if (scope !== 'mine' && scope !== 'reports' && scope !== 'all') throw new ValidationError(`Unknown scope: ${scope}`);
  const status = str(req.query['status']);
  if (status && !(REQUEST_STATUSES as readonly string[]).includes(status)) throw new ValidationError(`Unknown status: ${status}`);
  const ctx = await context(req);
  if (scope === 'all' && !ctx.actor.mayDecide) {
    res.status(403).json({ error: 'scope=all needs DecideAccess', action: 'DecideAccess' });
    return;
  }
  const w = world();
  const inScope = (r: AccessRequestRow): boolean => scope === 'mine' ? isParty(ctx.actor.id, r)
    : scope === 'reports' ? r.beneficiaryId !== ctx.actor.id && managesBeneficiary(ctx.actor, r, ctx.dir)
    : true;
  const items = listRequests()
    .filter((r) => inScope(r) && (!status || r.status === status))
    .filter(readable(ctx, w))
    .sort(newestFirst)
    .map((r) => present(r, ctx, w))
    .filter((r) => matchesQuery(r, str(req.query['q'])));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items });
}));

accessRouter.get('/requests/:id', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const w = world();
  const r = listRequests().find((x) => x.id === req.params['id']);
  // Outside the read rule a request does not exist (no existence oracle).
  if (!r || !readable(ctx, w)(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  res.setHeader('Cache-Control', 'no-store');
  res.json(present(r, ctx, w));
}));

accessRouter.get('/approvals', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const w = world();
  const items = approvalsFor(ctx, w, listRequests()).sort(newestFirst).map((r) => present(r, ctx, w));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items });
}));

accessRouter.get('/policies', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: listPolicies().map((p) => presentPolicy(p, ctx.dir)) });
}));

/** A `from` / `to` query value as an ISO instant: a day (YYYY-MM-DD) covers the whole day; anything unparseable is a 400. */
function auditBound(raw: unknown, which: 'from' | 'to'): string | undefined {
  const v = str(raw);
  if (!v) return undefined;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(v);
  const t = Date.parse(day ? `${v}T${which === 'from' ? '00:00:00.000' : '23:59:59.999'}Z` : v);
  if (!Number.isFinite(t)) throw new ValidationError(`${which} must be a date (YYYY-MM-DD) or an ISO instant`);
  return new Date(t).toISOString();
}

const csvCell = (v: string | null | undefined): string => {
  const s = v ?? '';
  // A cell that starts like a formula is quoted with a leading apostrophe, so a spreadsheet never runs it.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The trail as CSV: one header row, then one row per event, newest first. */
export function auditCsv(items: readonly AccessEvent[]): string {
  const head = ['When', 'Actor', 'Event', 'Subject', 'Before', 'After', 'Reason'];
  const rows = items.map((e) => [e.at, e.actor?.displayName ?? 'system', e.kind, e.subject ?? '', e.before ?? '', e.after ?? '', e.reason ?? ''].map(csvCell).join(','));
  return [head.join(','), ...rows].join('\r\n') + '\r\n';
}

accessRouter.get('/audit', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const requestId = str(req.query['requestId']);
  const q = str(req.query['q'])?.toLowerCase();
  // Filters (ledger AC-1): the kind of event, who acted (a user id, or "system"), and a date range (inclusive days or instants).
  const kinds = new Set((str(req.query['kind']) ?? '').split(',').map((k) => k.trim()).filter(Boolean));
  const actor = str(req.query['actor']);
  // Ledger AC-6: the person whose access an event is about (a user id).
  const person = str(req.query['person']);
  const from = auditBound(req.query['from'], 'from');
  const to = auditBound(req.query['to'], 'to');
  const format = str(req.query['format']);
  if (format !== undefined && format !== 'json' && format !== 'csv') throw new ValidationError('format must be json or csv');
  // The audit follows the request read rule (GET /requests/:id): an access
  // admin (or the cross-tenant admin) reads every event; everyone else the
  // events of requests they may read now — their own, their reports', the ones
  // they decided or may decide. An approver no longer sees a row whose request
  // would answer "not found".
  const w = world();
  const everything = ctx.actor.role === 'access-admin' || ctx.actor.role === 'admin';
  const visible = new Set(listRequests().filter((r) => everything || readable(ctx, w)(r)).map((r) => r.id));
  // Policy events (no request) are read by DecideAccess holders, who weigh SoD.
  // Delegation events are read by the delegator, the delegate and the access
  // admins (and `admin`), like the delegation itself (GET /delegations).
  const delegations = new Map(listDelegations().map((d) => [d.id, d]));
  const seen = (e: { requestId: string | null; delegationId: string | null }) => {
    if (e.delegationId !== null) {
      const d = delegations.get(e.delegationId);
      return everything || (!!d && (d.delegatorId === ctx.actor.id || d.delegateId === ctx.actor.id));
    }
    return e.requestId === null ? ctx.actor.mayDecide : visible.has(e.requestId);
  };
  // What an event is about, in words (the page never prints a request, policy or delegation id).
  const requestRows = new Map(listRequests().map((r) => [r.id, r]));
  const policyTitles = new Map(w.policies.map((p) => [p.id, p.title]));
  const catalogTitles = new Map(listCatalog().map((i) => [i.id, i.title]));
  const reviewTitles = new Map(listReviews().map((v) => [v.id, v.title]));
  const subjectOf = (e: { requestId: string | null; policyId: string | null; delegationId: string | null; catalogItemId?: string | null; reviewId?: string | null }): string | null => {
    if (e.catalogItemId) return `Catalog · ${catalogTitles.get(e.catalogItemId) ?? e.catalogItemId}`;
    if (e.reviewId) return `Review · ${reviewTitles.get(e.reviewId) ?? e.reviewId}`;
    if (e.requestId) {
      const r = requestRows.get(e.requestId);
      return r ? `${(itemOf(r, w) ?? missingItem(r.itemId)).title} · ${personFor(ctx.dir, r.beneficiaryId)?.displayName ?? r.beneficiaryId}` : null;
    }
    if (e.policyId) return policyTitles.get(e.policyId) ?? null;
    const d = e.delegationId ? delegations.get(e.delegationId) : null;
    return d ? `Delegation · ${personFor(ctx.dir, d.delegatorId)?.displayName ?? d.delegatorId} to ${personFor(ctx.dir, d.delegateId)?.displayName ?? d.delegateId}` : null;
  };
  /** Whose access an event is about: a request's beneficiary, a delegation's delegate (who gains the decisions); else nobody. */
  const personOf = (e: { requestId: string | null; delegationId: string | null }): string | null =>
    (e.requestId ? requestRows.get(e.requestId)?.beneficiaryId : e.delegationId ? delegations.get(e.delegationId)?.delegateId : null) ?? null;
  const all = listEvents().filter((e) => seen(e) && (!requestId || e.requestId === requestId)
    && (kinds.size === 0 || kinds.has(e.kind))
    && (!person || personOf(e) === person)
    && (!actor || (actor === 'system' ? e.actorId === null : e.actorId === actor))
    && (!from || e.at >= from) && (!to || e.at <= to));
  // The decision that completes a chain writes `step-approved` and `approved` at one instant; the trail shows the pair as one line.
  const collapsed = all.filter((e) => !(e.kind === 'approved' && all.some((o) => o !== e && o.kind === 'step-approved' && o.requestId === e.requestId && o.at === e.at && o.afterStatus === e.afterStatus)));
  const items: AccessEvent[] = collapsed
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    .map((e) => ({ id: e.id, at: e.at, requestId: e.requestId, policyId: e.policyId, delegationId: e.delegationId, catalogItemId: e.catalogItemId ?? null, reviewId: e.reviewId ?? null, actor: personFor(ctx.dir, e.actorId), kind: e.kind, before: e.beforeStatus, after: e.afterStatus, reason: e.reason, subject: subjectOf(e), person: personFor(ctx.dir, personOf(e)) }))
    .filter((e) => !q || [e.requestId ?? '', e.policyId ?? '', e.delegationId ?? '', e.subject ?? '', e.kind, e.reason ?? '', e.actor?.displayName ?? ''].some((s) => s.toLowerCase().includes(q)));
  res.setHeader('Cache-Control', 'no-store');
  if (format === 'csv') {
    // The export is the filtered set the reader may read, nothing more: the same rows the page shows.
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="access-audit-${accessNow().slice(0, 10)}.csv"`);
    res.send(auditCsv(items));
    return;
  }
  res.json({ items });
}));

// ─── access reviews (lane A2, decision A10) ─────────────────────────────────
//
// A campaign certifies the standing grants of one tenant: one item per
// (user, role) the directory held there when it opened. Its owner (the access
// admin who opened it) or any access admin decides each item keep / revoke;
// nobody certifies their own access (A5). Everyone with ViewAccess sees the
// campaigns; the items — who holds what — are read in full by DecideAccess and
// otherwise only one's own.

const REVIEW_DEFAULT_DAYS = 14;
const REVIEW_MAX_DAYS = 90;
const MIN_CLOSE_REASON = 10;

/** How many roles `userId` holds across every workspace now (the cross-tenant admin counts). */
const rolesHeld = (ctx: Ctx, userId: string): number =>
  Object.values(ctx.dir.users.find((u) => u.id === userId)?.grants ?? {}).reduce((n, roles) => n + roles.length, 0);

/** Owner or access admin: who decides a campaign's items. */
const reviewsFor = (ctx: Ctx, review: AccessReviewRow): boolean =>
  ctx.actor.mayDecide && (review.openedBy === ctx.actor.id || ctx.actor.role === 'access-admin' || ctx.actor.role === 'admin');

const itemVisible = (ctx: Ctx) => (i: AccessReviewItemRow): boolean => ctx.actor.mayDecide || i.userId === ctx.actor.id;

function presentReview(v: AccessReviewRow, items: readonly AccessReviewItemRow[], ctx: Ctx): AccessReview {
  return {
    id: v.id, tenant: v.tenant, title: v.title, status: v.status, owner: personFor(ctx.dir, v.openedBy),
    openedAt: v.openedAt, closesAt: v.closesAt, closedAt: v.closedAt,
    // The campaign's own totals, for every reader: a requester sees how far the review is, not "0 of 0 decided".
    // Who holds what stays behind itemVisible() on the items themselves.
    progress: {
      total: items.length,
      decided: items.filter((i) => i.decision !== null).length,
      kept: items.filter((i) => i.decision === 'keep').length,
      revoked: items.filter((i) => i.decision === 'revoke').length,
    },
    can: { decide: v.status === 'open' && reviewsFor(ctx, v) },
  };
}

function presentReviewItem(i: AccessReviewItemRow, v: AccessReviewRow, ctx: Ctx): AccessReviewItem {
  return {
    id: i.id, reviewId: i.reviewId, user: personFor(ctx.dir, i.userId)!, tenant: i.tenant, role: i.role,
    decision: i.decision, decidedBy: personFor(ctx.dir, i.decidedBy), decidedAt: i.decidedAt, comment: i.comment,
    revocationRequestId: i.revocationRequestId,
    // Ledger AC-4: revoking this would leave the person with no role anywhere, so they could no longer sign in.
    lastRole: v.status === 'open' && i.decision === null && rolesHeld(ctx, i.userId) === 1,
    can: { decide: v.status === 'open' && i.decision === null && i.userId !== ctx.actor.id && reviewsFor(ctx, v) },
  };
}

const byUserThenRole = (ctx: Ctx) => (a: AccessReviewItemRow, b: AccessReviewItemRow): number =>
  (personFor(ctx.dir, a.userId)?.displayName ?? a.userId).localeCompare(personFor(ctx.dir, b.userId)?.displayName ?? b.userId) || a.role.localeCompare(b.role);

function loadReview(id: string): AccessReviewRow {
  const v = listReviews().find((x) => x.id === id);
  if (!v) throw new NotFoundError(`No review ${id}`);
  return v;
}

accessRouter.get('/reviews', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const items = listReviewItems();
  const reviews = listReviews()
    .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
    .map((v) => presentReview(v, items.filter((i) => i.reviewId === v.id), ctx));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: reviews });
}));

accessRouter.get('/reviews/:id', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const v = loadReview(String(req.params['id']));
  const items = listReviewItems(v.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    review: presentReview(v, items, ctx),
    items: items.filter(itemVisible(ctx)).sort(byUserThenRole(ctx)).map((i) => presentReviewItem(i, v, ctx)),
  });
}));

accessRouter.post('/reviews', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['tenant', 'title', 'closesAt']);
  const tenant = str(b['tenant']);
  if (!tenant || !(ACCESS_TENANTS as readonly string[]).includes(tenant)) throw new ValidationError(`tenant must be one of ${ACCESS_TENANTS.join(', ')}`);
  const title = str(b['title']);
  if (!title || title.length < 3) throw new ValidationError('title must be at least 3 characters');
  if (title.length > MAX_TITLE) throw new ValidationError(`title must be at most ${MAX_TITLE} characters`);
  // Ledger AC-4: every campaign has a deadline — the one asked for (a day or an instant, from tomorrow to 90 days out), else two weeks.
  const opened = accessNow();
  let closesAt: string;
  if (b['closesAt'] === undefined || b['closesAt'] === null) closesAt = new Date(Date.parse(opened) + REVIEW_DEFAULT_DAYS * 86_400_000).toISOString();
  else {
    const raw = str(b['closesAt']);
    const t = raw ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw) : NaN;
    if (!Number.isFinite(t)) throw new ValidationError('closesAt must be a date (YYYY-MM-DD) or an ISO instant');
    if (t <= Date.parse(opened)) throw new ValidationError('closesAt must be after now');
    if (t - Date.parse(opened) > REVIEW_MAX_DAYS * 86_400_000) throw new ValidationError(`closesAt must be within ${REVIEW_MAX_DAYS} days`);
    closesAt = new Date(t).toISOString();
  }
  const ctx = await context(req);
  // The directory's standing grants in that tenant, now: one item per (user, role).
  // The cross-tenant `admin` is provisioned by hand (design "Not decided here"), so it is not reviewed here.
  const grants = ctx.dir.users.flatMap((u) => (u.grants[tenant] ?? []).filter((role) => role !== 'admin').map((role) => ({ userId: u.id, role })));
  if (grants.length === 0) {
    res.status(409).json({ error: `Nobody holds a standing grant in ${tenant}; there is nothing to review` });
    return;
  }
  // A campaign is stored in one transaction: the campaign, one item per grant and its trail event (D-7). Past the
  // store's row limit it is refused here, before anything changes, rather than half-written or answered 503.
  if (grants.length + 2 > ACCESS_COMMIT_MAX_ROWS) {
    res.status(409).json({ error: `${tenant} has ${grants.length} standing grants, more than the ${ACCESS_COMMIT_MAX_ROWS - 2} one campaign can hold; splitting a campaign is not built yet` });
    return;
  }
  const made = insertReview(
    { tenant: tenant as AccessTenant, title, status: 'open', openedBy: ctx.actor.id, openedAt: opened, closesAt, closedAt: null },
    grants.map((g) => ({ userId: g.userId, tenant: tenant as AccessTenant, role: g.role, decision: null, decidedBy: null, decidedAt: null, comment: null, revocationRequestId: null })),
  );
  res.status(201).json({
    review: presentReview(made.review, made.items, ctx),
    items: made.items.sort(byUserThenRole(ctx)).map((i) => presentReviewItem(i, made.review, ctx)),
  });
}));

/**
 * A review's `revoke`: a pre-approved revocation request (kind `revocation`,
 * the reviewer as requester and sole approver) for the (user, role), revoked
 * through revokeAccess with the reviewer as actor. If the grant came from an
 * active grant request, that request is revoked too, so each record says what
 * happened to it.
 */
async function revokeByReview(v: AccessReviewRow, i: AccessReviewItemRow, comment: string, ctx: Ctx): Promise<string> {
  const now = accessNow();
  const reason = `Access review ${v.id} (${v.title}): ${comment}`;
  const id = nextRequestId();
  const itemId = grantItemId(i.tenant, i.role, listCatalog());
  insertRequest({
    id, kind: 'revocation', reviewId: v.id, requesterId: ctx.actor.id, beneficiaryId: i.userId, itemId,
    justification: reason, duration: 'standing', requestedUsd: null, forecast: null, status: 'active', sodVerdict: 'clear', sodOverriddenBy: null, sodOverrideReason: null,
    submittedAt: now, decidedAt: now, provisionedAt: null, expiresAt: null, revokedAt: null, expiryWarnedAt: null,
  }, [{ requestId: id, step: 1, kind: 'access-admin', status: 'approved', decidedBy: ctx.actor.id, decidedAt: now, comment, currentSince: now, escalationLevel: 0, escalatedAt: null, delegatedFrom: null }], [
    { kind: 'submitted', before: 'draft', after: 'submitted', reason },
    { kind: 'approved', before: 'submitted', after: 'active', reason: `Pre-approved by the reviewer of ${v.id}` },
  ], ctx.actor.id);
  await revokeAccess({ id }, reason, ctx.actor.id, { outcome: 'revoked' });
  const original = listRequests().find((r) => r.kind === 'grant' && r.beneficiaryId === i.userId && r.itemId === itemId && ELEVATED_STATUSES.has(r.status));
  if (original) await revokeAccess(original, `${reason} (revocation ${id})`, ctx.actor.id, { outcome: 'revoked' });
  return id;
}

accessRouter.post('/reviews/:id/items/:itemId/decide', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['decision', 'comment', 'lastRole']);
  const decision = b['decision'];
  if (decision !== 'keep' && decision !== 'revoke') throw new ValidationError('decision must be keep or revoke');
  if (b['lastRole'] !== undefined && b['lastRole'] !== 'confirmed') throw new ValidationError("lastRole must be 'confirmed'");
  if (b['comment'] !== undefined && b['comment'] !== null && typeof b['comment'] !== 'string') throw new ValidationError('comment must be a string');
  const comment = str(b['comment']) ?? null;
  if (comment && comment.length > MAX_TEXT) throw new ValidationError(`comment must be at most ${MAX_TEXT} characters`);
  if (decision === 'revoke' && !comment) throw new ValidationError('A revoke needs a comment: it is the revocation\'s reason');

  const ctx = await context(req);
  const v = loadReview(String(req.params['id']));
  const i = listReviewItems(v.id).find((x) => x.id === req.params['itemId']);
  if (!i || !itemVisible(ctx)(i)) throw new NotFoundError(`No item ${String(req.params['itemId'])} in ${v.id}`);
  if (!reviewsFor(ctx, v)) { res.status(403).json({ error: `Only the owner of ${v.id} or an access admin decides its items` }); return; }
  if (i.userId === ctx.actor.id) { res.status(403).json({ error: 'You cannot certify your own access' }); return; }
  if (v.status !== 'open') { res.status(409).json({ error: `${v.id} is closed` }); return; }
  // Ledger AC-4: a revoke that takes a person's last role locks them out of every workspace; it is said first and confirmed.
  if (decision === 'revoke' && rolesHeld(ctx, i.userId) === 1 && b['lastRole'] !== 'confirmed') {
    const who = personFor(ctx.dir, i.userId)?.displayName ?? i.userId;
    res.status(409).json({ error: `${i.role} in ${i.tenant} is ${who}'s only role: revoking it signs them out and they can no longer sign in to any workspace until someone grants them a role again. Send lastRole: 'confirmed' to revoke it anyway.`, lastRole: true });
    return;
  }

  const now = accessNow();
  // Claim the item first, so a second reviewer's decision is the 409, not a second revocation.
  const claimed = casReviewItem(i.id, { decided: null }, { decision, decidedBy: ctx.actor.id, decidedAt: now, comment });
  if (!claimed) { res.status(409).json({ error: `${i.id} was already decided` }); return; }
  if (decision === 'revoke') {
    try {
      const revocationId = await revokeByReview(v, claimed, comment!, ctx);
      casReviewItem(i.id, { decided: 'revoke' }, { revocationRequestId: revocationId });
    } catch (err) {
      // The grant was not removed: hand the item back undecided rather than claim a revocation that did not happen.
      casReviewItem(i.id, { decided: 'revoke' }, { decision: null, decidedBy: null, decidedAt: null, comment: null });
      throw err;
    }
  }
  if (decision === 'keep') {
    // A keep certifies the grant for another cycle: it changes what the person may go on doing, so the trail holds it (ledger AC-1).
    appendAuditEvent({ reviewId: v.id, actorId: ctx.actor.id, kind: 'review-kept', before: null, after: 'keep',
      reason: `${personFor(ctx.dir, i.userId)?.displayName ?? i.userId} keeps ${i.role} in ${i.tenant}${comment ? `: ${comment}` : ''}`, at: now });
  }
  const after = closeReviewIfDecided(v.id, now, ctx.actor.id) ?? v;
  const items = listReviewItems(v.id);
  res.json({
    review: presentReview(after, items, ctx),
    item: presentReviewItem(items.find((x) => x.id === i.id)!, after, ctx),
  });
}));

// Ledger AC-4: close a campaign before every grant is decided, with a reason.
// Its owner or an access admin closes it; the undecided grants stay as they
// are (nobody's access changes by the close) and the close is in the trail.
accessRouter.post('/reviews/:id/close', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['reason']);
  if (b['reason'] !== undefined && typeof b['reason'] !== 'string') throw new ValidationError('reason must be a string');
  const reason = str(b['reason']) ?? '';
  if (reason.length < MIN_CLOSE_REASON) throw new ValidationError(`Closing a campaign early needs a reason of at least ${MIN_CLOSE_REASON} characters`);
  if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  const ctx = await context(req);
  const v = loadReview(String(req.params['id']));
  if (!reviewsFor(ctx, v)) { res.status(403).json({ error: `Only the owner of ${v.id} or an access admin closes it` }); return; }
  if (v.status !== 'open') { res.status(409).json({ error: `${v.id} is already closed` }); return; }
  const undecided = listReviewItems(v.id).filter((i) => i.decision === null).length;
  const closed = closeReviewEarly(v.id, ctx.actor.id, `${reason} (${undecided} grant${undecided === 1 ? '' : 's'} left undecided, unchanged)`, accessNow());
  if (!closed) { res.status(409).json({ error: `${v.id} is already closed` }); return; }
  const items = listReviewItems(v.id);
  res.json({ review: presentReview(closed, items, ctx), items: items.filter(itemVisible(ctx)).sort(byUserThenRole(ctx)).map((i) => presentReviewItem(i, closed, ctx)) });
}));

// ─── writes ─────────────────────────────────────────────────────────────────

/** A submission's fields, validated (unknown keys are refused by the caller's bodyOf). */
export interface Submission {
  itemId: string; justification: string; duration: AccessDuration; beneficiaryId?: string;
  /** `sprint-envelope` items only (2026-10-28): the dollars asked for, and the dispatch forecast behind them. */
  requestedUsd?: number;
  forecast?: EnvelopeForecast;
  /** Ledger AC-2 (PA-23): also grant the workspace's entry role when the beneficiary holds none there. */
  withEntry?: boolean;
}

/** The forecast an envelope request carries: every field optional, each typed when present, nothing else. */
export function parseForecast(raw: unknown): EnvelopeForecast {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('forecast must be an object');
  const f = raw as Record<string, unknown>;
  const allowed = ['workItemId', 'model', 'costUsdP25', 'costUsdP75'];
  const unknown = Object.keys(f).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new ValidationError(`Unknown forecast field${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`);
  for (const k of ['workItemId', 'model'] as const) {
    if (f[k] != null && typeof f[k] !== 'string') throw new ValidationError(`forecast.${k} must be a string`);
  }
  for (const k of ['costUsdP25', 'costUsdP75'] as const) {
    if (f[k] != null && (typeof f[k] !== 'number' || !Number.isFinite(f[k] as number) || (f[k] as number) < 0)) throw new ValidationError(`forecast.${k} must be a finite number >= 0`);
  }
  return { workItemId: str(f['workItemId']) ?? null, model: str(f['model']) ?? null, costUsdP25: (f['costUsdP25'] as number | undefined) ?? null, costUsdP75: (f['costUsdP75'] as number | undefined) ?? null };
}

/** Validate a submission body's values: 400 on a missing item, a short justification, a bad duration, a bad amount or forecast. */
export function parseSubmission(b: Record<string, unknown>): Submission {
  const itemId = str(b['itemId']);
  const justification = typeof b['justification'] === 'string' ? b['justification'].trim() : '';
  const duration = b['duration'];
  if (!itemId) throw new ValidationError('itemId is required');
  if (justification.length < MIN_JUSTIFICATION) throw new ValidationError(`justification must be at least ${MIN_JUSTIFICATION} characters`);
  if (justification.length > MAX_TEXT) throw new ValidationError(`justification must be at most ${MAX_TEXT} characters`);
  if (typeof duration !== 'string' || !(DURATIONS as readonly string[]).includes(duration)) throw new ValidationError(`duration must be one of ${DURATIONS.join(', ')}`);
  if (b['beneficiaryId'] !== undefined && typeof b['beneficiaryId'] !== 'string') throw new ValidationError('beneficiaryId must be a string');
  const beneficiaryId = str(b['beneficiaryId']);
  // Strictly a finite, positive number — never a coercible string (routes/grants.ts validAmount), and
  // never zero: an empty envelope authorizes nothing and would still answer "already holds".
  if (b['requestedUsd'] !== undefined && (typeof b['requestedUsd'] !== 'number' || !Number.isFinite(b['requestedUsd']) || b['requestedUsd'] <= 0)) {
    throw new ValidationError('requestedUsd must be a finite number > 0');
  }
  const forecast = b['forecast'] !== undefined ? parseForecast(b['forecast']) : undefined;
  if (b['withEntry'] !== undefined && typeof b['withEntry'] !== 'boolean') throw new ValidationError('withEntry must be a boolean');
  return {
    ...(b['withEntry'] === true ? { withEntry: true } : {}),
    itemId, justification, duration: duration as AccessDuration, ...(beneficiaryId ? { beneficiaryId } : {}),
    ...(b['requestedUsd'] !== undefined ? { requestedUsd: b['requestedUsd'] as number } : {}),
    ...(forecast ? { forecast } : {}),
  };
}

/** The outcome of filing: 201 with the request, or a refusal with its status and body. */
export type FileOutcome = { status: 201; body: AccessRequest } | { status: 400 | 403 | 409; body: Record<string, unknown> };

/** What filing would meet, before anything is written: the item, the beneficiary, the chain kinds, the SoD verdict and the first refusal. */
export type Assessment =
  | { refusal: { status: 400 | 403 | 409; body: Record<string, unknown> }; item?: AccessCatalogRow; beneficiary?: DirectoryUser; conflicts?: undefined; verdict?: undefined; kinds?: undefined }
  | { refusal: null; item: AccessCatalogRow; beneficiary: DirectoryUser; conflicts: ReturnType<typeof sodConflicts>; verdict: ReturnType<typeof sodVerdict>; kinds: ReturnType<typeof planChain> };

/**
 * The pre-write checks of `fileRequest`, in its order: unknown item 400,
 * unknown beneficiary 400, on-behalf 403s, already held 409, a duplicate open
 * request 409 `{ error, requestId }`, a blocking SoD conflict 409
 * `{ error, sod }`. Writes nothing; `POST /requests/preview` reads it too, so
 * the page's preview and the submit cannot disagree.
 */
export function assessSubmission(ctx: Ctx, sub: Pick<Submission, 'itemId' | 'beneficiaryId' | 'withEntry'>, renews: AccessRequestRow | null = null): Assessment {
  const item = listCatalog().find((i) => i.id === sub.itemId);
  if (!item) return { refusal: { status: 400, body: { error: `Unknown catalog item: ${sub.itemId}` } } };
  const closed = closedToRequests(item);
  if (closed) return { refusal: { status: 409, body: { error: closed } } };
  const beneficiaryId = sub.beneficiaryId ?? ctx.actor.id;
  const beneficiary = ctx.dir.users.find((u) => u.id === beneficiaryId) ?? null;
  if (!beneficiary) return { refusal: { status: 400, body: { error: `Unknown beneficiary: ${beneficiaryId}` } }, item };
  if (beneficiaryId !== ctx.actor.id) {
    if (!ctx.actor.mayDecide) return { refusal: { status: 403, body: { error: 'Requesting on behalf of someone else needs DecideAccess', action: 'DecideAccess' } }, item, beneficiary };
    // An approver files for a report; an access-admin for anyone.
    if (!ctx.actor.mayProvision && !managesBeneficiary(ctx.actor, { beneficiaryId }, ctx.dir)) {
      return { refusal: { status: 403, body: { error: `${beneficiary.displayName} is not one of your reports` } }, item, beneficiary };
    }
  }
  // A renewal (ledger AC-3) is for an item the beneficiary holds: that is the point of it.
  if (!renews && holdsItem(item, beneficiary, ctx.dir)) return { refusal: { status: 409, body: { error: `${beneficiary.displayName} already holds ${item.title}` } }, item, beneficiary };
  const duplicate = listRequests().find((r) => r.beneficiaryId === beneficiaryId && r.itemId === item.id && (isOpen(r.status) || r.status === 'blocked'));
  if (duplicate) return { refusal: { status: 409, body: { error: `${duplicate.id} already asks for ${item.title} and is still open`, requestId: duplicate.id } }, item, beneficiary };
  // Ledger AC-2 (PA-23): an item is no use to someone who cannot enter its workspace; the request adds the entry role or is refused.
  const entry = missingEntry(item, beneficiary.grants);
  if (entry && !sub.withEntry) {
    const needsEntry = entryNeed(item.tenant, entry);
    return { refusal: { status: 409, body: {
      error: `${beneficiary.displayName} holds no role in ${TENANT_TITLES[item.tenant as AccessTenant] ?? item.tenant}, so ${item.title} would not let them in. Add ${needsEntry.title} to this request and one approval gives both.`,
      needsEntry,
    } }, item, beneficiary };
  }
  const conflicts = sodConflicts(item, beneficiary.grants, listPolicies());
  const verdict = sodVerdict(conflicts);
  // Ledger AC-2 (PA-22): a block an access admin may override is filed as `blocked` (fileRequest); only a
  // policy that allows no exception refuses here, and says so.
  const final = conflicts.filter((c) => c.severity === 'block' && c.noOverride);
  if (final.length) {
    return { refusal: { status: 409, body: { error: `Separation of duties blocks ${item.title} for ${beneficiary.displayName}: ${final.map((c) => `"${c.title}" allows no exception`).join('; ')}`, sod: { verdict, conflicts } } }, item, beneficiary };
  }
  return { refusal: null, item, beneficiary, conflicts, verdict, kinds: planChain(item, beneficiary, ctx.dir) };
}

/**
 * File one request: the ONE submit path. `POST /api/access/requests` and the
 * in-tenant quick request (routes/access-requests-quick.ts) both come here, so
 * both compute the same chain (planChain), run the same SoD pre-check, refuse
 * the same duplicates and held items, write the same rows and events and ring
 * the same approvers. It submits; it never decides or provisions.
 */
export async function fileRequest(ctx: Ctx, sub: Submission, renews: AccessRequestRow | null = null): Promise<FileOutcome> {
  const a = assessSubmission(ctx, sub, renews);
  if (a.refusal) return a.refusal;
  const { item, beneficiary, verdict } = a;
  const beneficiaryId = beneficiary.id;
  // A sprint envelope (2026-10-28) is money: it needs an amount, a person to
  // grant it to, and — when the forecast names a work item — that item must be
  // on the initiative the envelope is for. Nothing else carries an amount.
  if (item.kind === 'sprint-envelope') {
    if (sub.requestedUsd == null) return { status: 400, body: { error: `${item.title} needs requestedUsd: the dollars the envelope should hold` } };
    if (!beneficiary.personId) return { status: 400, body: { error: `${beneficiary.displayName} has no linked person; a sprint envelope is granted to a person` } };
    if (sub.forecast?.workItemId) {
      const wi = await getWorkItem(sub.forecast.workItemId);
      if (!wi) return { status: 400, body: { error: `Unknown work item: ${sub.forecast.workItemId}` } };
      if (wi.projectId !== item.projectId) return { status: 400, body: { error: `${wi.key ?? wi.id} is on ${wi.projectName}, not the initiative this envelope is for` } };
    }
  } else if (sub.requestedUsd != null || sub.forecast) {
    return { status: 400, body: { error: `${item.title} carries no amount or forecast; only a sprint envelope does` } };
  }
  const now = accessNow();
  // Lane access: the decision rules shape the chain, or approve it with no person deciding.
  const effect = applyRules(listRules(), { item, beneficiary, duration: sub.duration, kinds: a.kinds }, ctx.dir);
  const auto = verdict === 'clear' && !renews ? effect.autoApprovedBy : null;
  const t = submitRows({
    id: nextRequestId(), requesterId: ctx.actor.id, beneficiaryId, itemId: item.id, justification: sub.justification,
    duration: sub.duration, requestedUsd: sub.requestedUsd ?? null, forecast: sub.forecast ?? null,
    sodVerdict: verdict, sodOverriddenBy: null, sodOverrideReason: null, submittedAt: now,
    ...(sub.withEntry && missingEntry(item, beneficiary.grants) ? { entryRole: missingEntry(item, beneficiary.grants) } : {}),
    ...(renews ? { renewsRequestId: renews.id } : {}),
    ...(effect.tightenedBy.some((x) => x.kind === 'min-approvers') ? { distinctApprovers: true } : {}),
  }, effect.kinds);
  if (effect.tightenedBy.length) t.events[0] = { ...t.events[0]!, reason: [t.events[0]!.reason, ...effect.notes.filter((n) => !auto || !n.includes(auto.title))].filter(Boolean).join(' ') };
  if (auto) {
    // Approved by the rule: every step is skipped, the trail names the rule, and the grant is made now.
    t.request = { ...t.request, status: 'approved', decidedAt: now, autoApprovedBy: auto.id };
    t.steps = t.steps.map((s) => ({ ...s, status: 'skipped' as const, comment: `Approved by the rule "${auto.title}"`, currentSince: null }));
    t.events = [...t.events, { kind: 'auto-approved', before: 'submitted', after: 'approved', reason: `${auto.title}: ${describeRule(auto)}` }];
    insertRequest(t.request, t.steps, t.events, ctx.actor.id);
    await provisionAfterDecision(t.request, ctx, null);
    return { status: 201, body: present(loadRequest(t.request.id), ctx, world()) };
  }
  if (renews) t.events[0] = { ...t.events[0]!, reason: `Renews ${renews.id}, which ends ${expiryLabel(renews.expiresAt!)}` };
  if (verdict === 'block') {
    // Ledger AC-2 (PA-22): filed, but nobody decides it until an access admin overrides or rejects it.
    const why = a.conflicts.filter((c) => c.severity === 'block').map((c) => `${c.title}: ${c.reason}`).join(' ');
    const b = blockRows(t, why);
    insertRequest(b.request, b.steps, b.events, ctx.actor.id);
    await notifyAccessRequest({
      kind: 'sod-blocked', requestId: b.request.id, itemTitle: item.title, requesterId: b.request.requesterId, beneficiaryId,
      beneficiaryName: beneficiary.displayName, actorId: ctx.actor.id, actorName: ctx.self?.displayName ?? null,
      approverIds: overriders(b.request, ctx), comment: why, atSubmit: true,
    });
    return { status: 201, body: present(b.request, ctx, world()) };
  }
  insertRequest(t.request, t.steps, t.events, ctx.actor.id);
  await bellApprovers('submitted', t.request, ctx);
  return { status: 201, body: present(t.request, ctx, world()) };
}

/** The actor's own requests (requester or beneficiary) for `itemId`, newest first — the quick request's status read. */
export function ownRequestsFor(ctx: Ctx, itemId: string): AccessRequest[] {
  const w = world();
  return listRequests()
    .filter((r) => r.itemId === itemId && isParty(ctx.actor.id, r))
    .sort(newestFirst)
    .map((r) => present(r, ctx, w));
}

// The request page's summary: the
// chain, the SoD verdict against the beneficiary and the expiry the submit
// would produce, through the submit's own checks (`assessSubmission`), with
// nothing written. Filing for someone the actor may not file for is the
// submit's 403; the other refusals ride in `refusal` so the page can show
// them inline before the person submits.
accessRouter.post('/requests/preview', requireAction('RequestAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['itemId', 'beneficiaryId', 'duration', 'withEntry']);
  if (b['withEntry'] !== undefined && typeof b['withEntry'] !== 'boolean') throw new ValidationError('withEntry must be a boolean');
  const itemId = str(b['itemId']);
  if (!itemId) throw new ValidationError('itemId is required');
  if (b['beneficiaryId'] !== undefined && typeof b['beneficiaryId'] !== 'string') throw new ValidationError('beneficiaryId must be a string');
  const duration = b['duration'];
  if (duration !== undefined && (typeof duration !== 'string' || !(DURATIONS as readonly string[]).includes(duration))) {
    throw new ValidationError(`duration must be one of ${DURATIONS.join(', ')}`);
  }
  const beneficiaryId = str(b['beneficiaryId']);
  const ctx = await context(req);
  const a = assessSubmission(ctx, { itemId, ...(beneficiaryId ? { beneficiaryId } : {}), ...(b['withEntry'] === true ? { withEntry: true } : {}) });
  if (a.refusal?.status === 400) throw new ValidationError(String(a.refusal.body['error']));
  if (a.refusal?.status === 403) { res.status(403).json(a.refusal.body); return; }
  const item = a.item!;
  const beneficiary = a.beneficiary!;
  const conflicts = a.conflicts ?? sodConflicts(item, beneficiary.grants, listPolicies());
  const chosen = (duration as AccessDuration | undefined) ?? item.defaultDuration;
  const parties = { requesterId: ctx.actor.id, beneficiaryId: beneficiary.id };
  const body: AccessRequestPreview = {
    item: catalogItem(item, ctx, listPolicies()),
    beneficiary: personFor(ctx.dir, beneficiary.id)!,
    steps: planChain(item, beneficiary, ctx.dir).map((kind, i) => {
      const e = eligibility(kind, item, parties, ctx.dir);
      return { step: i + 1, kind, eligible: e.people, escalated: e.escalated };
    }),
    sod: { verdict: sodVerdict(conflicts), conflicts },
    duration: chosen,
    expiresIfProvisionedNow: expiresAtFor(chosen, accessNow()),
    refusal: a.refusal ? {
      status: a.refusal.status, error: String(a.refusal.body['error']),
      ...(typeof a.refusal.body['requestId'] === 'string' ? { requestId: a.refusal.body['requestId'] } : {}),
      ...(a.refusal.body['needsEntry'] ? { needsEntry: a.refusal.body['needsEntry'] as EntryNeed } : {}),
    } : null,
  };
  res.json(body);
}));

// Whom the actor may file for (the request page's "Who", the library's
// PersonPicker): self first; an approver (DecideAccess) adds their direct
// reports through people.manager_id; an access admin (DecideAccess +
// ProvisionAccess) adds every person in the directory — granted or not, since
// a first grant is exactly what someone with none may need. The submit
// enforces the same rule (`assessSubmission`).
accessRouter.get('/beneficiaries', requireAction('RequestAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const self = personFor(ctx.dir, ctx.actor.id)!;
  let others: DirectoryUser[] = [];
  if (ctx.actor.mayDecide && ctx.actor.mayProvision) {
    others = [...ctx.dir.users];
  } else if (ctx.actor.mayDecide && ctx.actor.personId) {
    others = ctx.dir.users.filter((u) => !!u.personId && ctx.dir.managerOf(u.personId) === ctx.actor.personId);
  }
  const rest: Person[] = others.filter((u) => u.id !== ctx.actor.id)
    .map((u) => personFor(ctx.dir, u.id)!)
    .sort((x, y) => x.displayName.localeCompare(y.displayName));
  res.json({ items: [self, ...rest] });
}));

accessRouter.post('/requests', requireAction('RequestAccess'), asyncHandler(async (req, res) => {
  const sub = parseSubmission(bodyOf(req, ['itemId', 'justification', 'duration', 'beneficiaryId', 'requestedUsd', 'forecast', 'withEntry']));
  const out = await fileRequest(await context(req), sub);
  if (out.status === 400) throw new ValidationError(String(out.body['error']));
  res.status(out.status).json(out.body);
}));

// Ledger AC-3: renew a time-bound grant from inside its warning window. The
// renewal is a new request for the same item and person, through the same
// chain (planChain) and the same approvers; once approved its term starts
// where the old one ends and the old record reads `renewed`. Outside the
// window, or with a renewal already filed, it is the 409 that says when.
accessRouter.post('/requests/:id/renew', requireAction('RequestAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['justification', 'duration']);
  const ctx = await context(req);
  const w = world();
  const r = w.requests.find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, w)(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  const refusal = renewRefusal(r, ctx, w);
  if (refusal) { res.status(refusal.status).json({ error: refusal.error }); return; }
  const sub = parseSubmission({ itemId: r.itemId, beneficiaryId: r.beneficiaryId, justification: b['justification'], duration: b['duration'] ?? r.duration });
  if (sub.duration === 'standing') throw new ValidationError('A renewal is time-bound; ask for standing access with a new request');
  const out = await fileRequest(ctx, sub, r);
  res.status(out.status).json(out.body);
}));

accessRouter.post('/requests/:id/withdraw', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['reason']);
  const reason = b['reason'] === undefined ? null : str(b['reason']) ?? null;
  if (b['reason'] !== undefined && typeof b['reason'] !== 'string') throw new ValidationError('reason must be a string');
  const ctx = await context(req);
  const w = world();
  const r = listRequests().find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, w)(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  if (!isParty(ctx.actor.id, r)) {
    res.status(403).json({ error: 'Only the requester or the beneficiary can withdraw a request' });
    return;
  }
  try {
    const t = withdraw(r, w.steps.get(r.id) ?? [], reason);
    saveTransition(t.request, t.steps, t.events, ctx.actor.id, accessNow());
  } catch (err) {
    if (err instanceof TransitionError) { res.status(409).json({ error: err.message }); return; }
    throw err;
  }
  await bell('withdrawn', r, ctx, { comment: reason });
  res.json(present(loadRequest(r.id), ctx, world()));
}));

accessRouter.post('/requests/:id/steps/:step/decide', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['decision', 'comment']);
  const decision = b['decision'];
  if (decision !== 'approve' && decision !== 'reject' && decision !== 'info') throw new ValidationError('decision must be approve, reject or info');
  if (b['comment'] !== undefined && b['comment'] !== null && typeof b['comment'] !== 'string') throw new ValidationError('comment must be a string');
  const comment = str(b['comment']) ?? null;
  if (comment && comment.length > MAX_TEXT) throw new ValidationError(`comment must be at most ${MAX_TEXT} characters`);
  if (decision !== 'approve' && !comment) throw new ValidationError(`A ${decision === 'reject' ? 'rejection' : 'request for information'} needs a comment`);
  const stepNo = Number(req.params['step']);
  if (!Number.isInteger(stepNo) || stepNo < 1) throw new ValidationError('step must be a positive integer');

  const ctx = await context(req);
  const w = world();
  const r = listRequests().find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, w)(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  const steps = w.steps.get(r.id) ?? [];
  const item = w.catalog.get(r.itemId);
  if (!item) throw new AppError(409, `${r.itemId} is no longer in the catalog; the request cannot be decided`);
  const refusal = decideRefusal(ctx.actor, r, steps, stepNo, item, ctx.dir);
  if (refusal) { res.status(refusal.status).json({ error: refusal.error }); return; }
  // Lane access: a min-approvers rule means different people approve each step.
  const already = r.distinctApprovers && decision === 'approve' ? steps.find((s) => s.status === 'approved' && s.decidedBy === ctx.actor.id) : undefined;
  if (already) { res.status(409).json({ error: `This request needs approvals from different people, and you approved step ${already.step}. Someone else decides this one.` }); return; }
  const now = accessNow();
  // A delegate decides for their delegator: the step and the event say so.
  const decidedStep = steps.find((s) => s.step === stepNo);
  const onBehalfOf = decidedStep ? decidingOnBehalfOf(ctx.actor.id, decidedStep.kind, item, r, ctx.dir, decidedStep.escalationLevel) : null;
  let after: AccessRequestRow;
  try {
    const t = decide(r, steps, stepNo, decision as Decision, ctx.actor.id, comment, now, onBehalfOf?.id ?? null);
    const events = onBehalfOf
      ? t.events.map((e, i) => (i === 0 ? { ...e, reason: `${e.reason ? `${e.reason} — ` : ''}decided on behalf of ${onBehalfOf.displayName}` } : e))
      : t.events;
    saveTransition(t.request, t.steps, events, ctx.actor.id, now);
    after = t.request;
  } catch (err) {
    if (err instanceof TransitionError) { res.status(409).json({ error: err.message }); return; }
    throw err;
  }
  if (after.status === 'approved') {
    // The last approval provisions (A1). A failed grant write leaves the
    // request `approved` (honest: decided, not in effect) and tells the parties;
    // an SoD block found now (A2) has already said so itself.
    await provisionAfterDecision(after, ctx, stepNo);
  } else if (decision === 'approve') {
    await bell('approved-step', after, ctx, { step: stepNo, comment });
    await bellApprovers('awaiting', after, ctx);
  } else {
    await bell(decision === 'reject' ? 'rejected' : 'info-requested', after, ctx, { step: stepNo, comment });
  }
  res.json(present(loadRequest(r.id), ctx, world()));
}));

// Ledger AC-4: the requester or beneficiary answers a request for information.
// The step returns to `current` for its approvers with the question and the
// answer kept on it, the trail records `info-answered`, and the approver who
// asked is told it is back with them.
accessRouter.post('/requests/:id/steps/:step/answer', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['answer']);
  if (b['answer'] !== undefined && typeof b['answer'] !== 'string') throw new ValidationError('answer must be a string');
  const answer = str(b['answer']);
  if (!answer) throw new ValidationError('answer is required: the approver reads it before deciding');
  if (answer.length > MAX_TEXT) throw new ValidationError(`answer must be at most ${MAX_TEXT} characters`);
  const stepNo = Number(req.params['step']);
  if (!Number.isInteger(stepNo) || stepNo < 1) throw new ValidationError('step must be a positive integer');
  const ctx = await context(req);
  const w = world();
  const r = w.requests.find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, w)(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  if (!isParty(ctx.actor.id, r)) { res.status(403).json({ error: 'Only the requester or the person it is for answers a question on it' }); return; }
  const steps = w.steps.get(r.id) ?? [];
  const asked = steps.find((s) => s.step === stepNo)?.decidedBy ?? null;
  const now = accessNow();
  try {
    const t = answerInfo(r, steps, stepNo, answer, ctx.actor.id, now);
    saveTransition(t.request, t.steps, t.events, ctx.actor.id, now);
  } catch (err) {
    if (err instanceof TransitionError) { res.status(409).json({ error: err.message }); return; }
    throw err;
  }
  const row = listCatalog().find((i) => i.id === r.itemId);
  await notifyAccessRequest({
    kind: 'info-answered', requestId: r.id, itemTitle: row?.title ?? r.itemId, requesterId: r.requesterId, beneficiaryId: r.beneficiaryId,
    beneficiaryName: personFor(ctx.dir, r.beneficiaryId)?.displayName ?? null, actorId: ctx.actor.id, actorName: ctx.self?.displayName ?? null,
    approverIds: asked ? [asked] : [], step: stepNo, comment: answer,
  });
  res.json(present(loadRequest(r.id), ctx, world()));
}));

/** Provision an approved request; a failure leaves it `approved` and rings the parties (an SoD block rings itself). */
export async function provisionAfterDecision(r: AccessRequestRow, ctx: Ctx, stepNo: number | null): Promise<void> {
  try {
    await provisionAccess(r);
  } catch (err) {
    if (err instanceof SodBlockedError) return;
    console.warn(`[access] provisioning ${r.id} failed: ${(err as Error).message}`);
    await bell('provision-failed', r, ctx, { step: stepNo });
  }
}

accessRouter.post('/requests/:id/sod-override', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['reason', 'decision']);
  // Ledger AC-2 (PA-22): on a blocked request the access admin either overrides (the default) or rejects.
  const decision = b['decision'] ?? 'override';
  if (decision !== 'override' && decision !== 'reject') throw new ValidationError('decision must be override or reject');
  if (b['reason'] !== undefined && typeof b['reason'] !== 'string') throw new ValidationError('reason must be a string');
  const reason = str(b['reason']) ?? '';
  if (reason.length < MIN_OVERRIDE_REASON) throw new ValidationError(`reason must be at least ${MIN_OVERRIDE_REASON} characters`);
  if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  const ctx = await context(req);
  const w = world();
  const r = listRequests().find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, w)(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  if (isParty(ctx.actor.id, r)) { res.status(403).json({ error: 'You cannot override a policy on a request you submitted or benefit from' }); return; }
  const item = itemOf(r, w);
  if (r.kind !== 'grant' || !item) { res.status(409).json({ error: `${r.id} grants nothing; there is no policy to override` }); return; }
  if (r.sodOverriddenBy) { res.status(409).json({ error: `${r.id} already carries an override` }); return; }
  if (decision === 'reject' && r.status !== 'blocked') { res.status(409).json({ error: `${r.id} is ${r.status}; only a blocked request is rejected here` }); return; }
  if (!isOpen(r.status) && r.status !== 'approved' && r.status !== 'blocked') { res.status(409).json({ error: `${r.id} is ${r.status}; only an open, approved or blocked request takes an override` }); return; }
  const live = liveSod(r, item, ctx, w);
  if (live.verdict !== 'block' && r.status !== 'blocked') { res.status(409).json({ error: `No blocking separation-of-duties conflict applies to ${r.id} now`, sod: live }); return; }
  if (decision === 'override' && live.conflicts.some((c) => c.severity === 'block' && c.noOverride)) {
    res.status(409).json({ error: `The policy blocking ${r.id} allows no exception; it can only be rejected`, sod: live }); return;
  }
  const now = accessNow();
  if (r.status === 'blocked') {
    const steps = w.steps.get(r.id) ?? [];
    let t;
    try {
      t = decision === 'reject' ? rejectBlocked(r, steps, reason, now) : releaseBlocked(r, steps, ctx.actor.id, reason, now);
    } catch (err) {
      if (err instanceof TransitionError) { res.status(409).json({ error: err.message }); return; }
      throw err;
    }
    saveTransition(t.request, t.steps, t.events, ctx.actor.id, now);
    if (decision === 'reject') await bell('rejected', t.request, ctx, { comment: reason });
    else await bellApprovers('submitted', t.request, ctx);
    res.json(present(loadRequest(r.id), ctx, world()));
    return;
  }
  const stored = casRequest(r.id, { from: [r.status] }, { sodVerdict: 'block', sodOverriddenBy: ctx.actor.id, sodOverrideReason: reason },
    [{ kind: 'sod-override', before: r.status, after: r.status, reason }], ctx.actor.id, now);
  if (!stored) { res.status(409).json({ error: `${r.id} changed while the override was recorded; reload it` }); return; }
  // An approved request was waiting on this: provision it now.
  if (stored.status === 'approved') await provisionAfterDecision(stored, ctx, null);
  res.json(present(loadRequest(r.id), ctx, world()));
}));

accessRouter.post('/requests/:id/revoke', requireAction('ProvisionAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['reason']);
  if (b['reason'] !== undefined && typeof b['reason'] !== 'string') throw new ValidationError('reason must be a string');
  const reason = str(b['reason']);
  if (!reason) throw new ValidationError('reason is required: the beneficiary is told why their access ended');
  if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  const ctx = await context(req);
  const w = world();
  const r = listRequests().find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, w)(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  if (r.kind !== 'grant' || r.status !== 'active') { res.status(409).json({ error: `${r.id} is ${r.kind === 'grant' ? r.status : 'a revocation'}; only an active grant can be revoked` }); return; }
  const out = await revokeAccess(r, reason, ctx.actor.id, { outcome: 'revoked' });
  if (!out.changed) { res.status(409).json({ error: `${r.id} is no longer active` }); return; }
  res.json(present(loadRequest(r.id), ctx, world()));
}));

// ─── delegation (2026-10-14, lib/access/delegation.ts) ──────────────────────
//
// An approver out of office hands their decisions to another approver for a
// window. The delegate's right is resolved live with every decider
// (lib/access/chain.ts): exactly the steps the delegator may decide now, never
// a request the delegate is a party to, never an access-admin step unless the
// delegate is an access admin, never passed on. Everyone in `access` reads the
// delegations they are part of; access admins (and `admin`) read all.

const isAdminRole = (ctx: Ctx): boolean => ctx.actor.role === 'access-admin' || ctx.actor.role === 'admin';

function presentDelegation(d: AccessDelegationRow, ctx: Ctx, now: string): AccessDelegation {
  const state = delegationState(d, now);
  return {
    id: d.id, delegator: personFor(ctx.dir, d.delegatorId)!, delegate: personFor(ctx.dir, d.delegateId)!,
    startsAt: d.startsAt, endsAt: d.endsAt, reason: d.reason, createdAt: d.createdAt,
    endedAt: d.endedAt, endedBy: personFor(ctx.dir, d.endedBy), state,
    can: { end: state !== 'ended' && ctx.actor.mayDecide && (d.delegatorId === ctx.actor.id || isAdminRole(ctx)) },
  };
}

accessRouter.get('/delegations', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const now = accessNow();
  const items = listDelegations()
    .filter((d) => isAdminRole(ctx) || d.delegatorId === ctx.actor.id || d.delegateId === ctx.actor.id)
    .sort((a, b) => b.startsAt.localeCompare(a.startsAt) || b.id.localeCompare(a.id))
    .map((d) => presentDelegation(d, ctx, now));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items });
}));

// Whom the actor may delegate to (the delegation form's person picker): every
// directory user holding a deciding role in Access, except the actor.
accessRouter.get('/delegates', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const items: Person[] = ctx.dir.users
    .filter((u) => u.id !== ctx.actor.id && (u.grants['access'] ?? []).some((r) => ACCESS_DECIDER_ROLES.has(r)))
    .map((u) => personFor(ctx.dir, u.id)!)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items });
}));

accessRouter.post('/delegations', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['delegateId', 'startsAt', 'endsAt', 'reason']);
  for (const k of ['delegateId', 'startsAt', 'endsAt', 'reason'] as const) {
    if (b[k] !== undefined && typeof b[k] !== 'string') throw new ValidationError(`${k} must be a string`);
  }
  const delegateId = str(b['delegateId']);
  const endsAt = str(b['endsAt']);
  const reason = str(b['reason']) ?? '';
  if (!delegateId) throw new ValidationError('delegateId is required');
  if (!endsAt) throw new ValidationError('endsAt is required');
  if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  const ctx = await context(req);
  const now = accessNow();
  const startsAt = str(b['startsAt']) ?? now;
  const w = world();
  // Open requests whose current step waits on the delegator now (the "no delegation to the requester" rule).
  const waiting = approvalsFor(ctx, w, listRequests()).map((r) => ({ id: r.id, requesterId: r.requesterId, beneficiaryId: r.beneficiaryId }));
  const refusal = delegationRefusal(ctx.actor.id, { delegateId, startsAt, endsAt, reason }, ctx.dir, listDelegations(), waiting, now);
  if (refusal?.status === 400) throw new ValidationError(refusal.error);
  if (refusal) { res.status(refusal.status).json({ error: refusal.error }); return; }
  const norm = (iso: string) => new Date(Date.parse(iso)).toISOString();
  const delegator = personFor(ctx.dir, ctx.actor.id)!;
  const delegate = personFor(ctx.dir, delegateId)!;
  const stored = insertDelegation(
    { delegatorId: ctx.actor.id, delegateId, startsAt: norm(startsAt), endsAt: norm(endsAt), reason, createdAt: now, endedAt: null, endedBy: null },
    `${delegator.displayName} → ${delegate.displayName}: ${reason}`,
  );
  await notifyAccessDelegation({ kind: 'delegated', delegationId: stored.id, delegatorId: stored.delegatorId, delegatorName: delegator.displayName, delegateId, endsAt: stored.endsAt, actorId: ctx.actor.id });
  res.status(201).json(presentDelegation(stored, ctx, now));
}));

accessRouter.post('/delegations/:id/end', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['reason']);
  if (b['reason'] !== undefined && typeof b['reason'] !== 'string') throw new ValidationError('reason must be a string');
  const reason = str(b['reason']) ?? 'Ended early';
  if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  const ctx = await context(req);
  const d = listDelegations().find((x) => x.id === req.params['id']);
  // Outside the read rule a delegation does not exist (no existence oracle).
  if (!d || !(isAdminRole(ctx) || d.delegatorId === ctx.actor.id || d.delegateId === ctx.actor.id)) throw new NotFoundError(`No delegation ${String(req.params['id'])}`);
  if (d.delegatorId !== ctx.actor.id && !isAdminRole(ctx)) { res.status(403).json({ error: 'Only the delegator or an access admin ends a delegation' }); return; }
  const now = accessNow();
  const ended = endDelegation(d.id, ctx.actor.id, reason, now);
  if (!ended) { res.status(409).json({ error: `${d.id} has already ended` }); return; }
  const delegator = personFor(ctx.dir, ended.delegatorId)!;
  await notifyAccessDelegation({ kind: 'delegation-ended', delegationId: ended.id, delegatorId: ended.delegatorId, delegatorName: delegator.displayName, delegateId: ended.delegateId, endsAt: ended.endsAt, actorId: ctx.actor.id });
  res.json(presentDelegation(ended, ctx, now));
}));

// ─── configuration ─────────────────
//
// What /access/configuration shows: the durations a request may ask for, who
// stewards each kind of item (resolved live at decision time, lib/access/chain.ts),
// and each catalog item's default duration and sensitive flag. Only the last
// two are stored settings (access_catalog_items.default_duration / .sensitive):
// PUT edits those and refuses the rest — the durations and steward rules are
// fixed by decisions A4 / A6 in code, not configuration.

/**
 * A change loosens a sensitive item when it stops being sensitive, or when a
 * sensitive item's default becomes standing: either takes the access-admin
 * step off (or the end off) future requests, so it waits for a second access
 * admin rather than saving at once (ledger AC-1).
 */
export function loosensSensitive(row: Pick<AccessCatalogRow, 'sensitive' | 'defaultDuration'>, patch: { defaultDuration?: AccessDuration; sensitive?: boolean }): boolean {
  if (!row.sensitive) return false;
  if (patch.sensitive === false) return true;
  return patch.defaultDuration === 'standing' && row.defaultDuration !== 'standing';
}

/**
 * Ledger AC-2 (PA-9): why an item takes no new requests, in a sentence, or null when it does. A retired
 * item's grants stay until they expire or are revoked; an added item waits for its second access admin.
 */
export function closedToRequests(item: Pick<AccessCatalogRow, 'title' | 'retired' | 'pendingChange'>): string | null {
  if (item.retired) return `${item.title} is retired and takes no new requests (${item.retired.reason}). Grants already made stay until they expire or are revoked.`;
  if (item.pendingChange?.added) return `${item.title} was just added and waits for a second access admin before it can be requested.`;
  return null;
}

function presentPending(row: AccessCatalogRow, ctx: Ctx | null) {
  const p = row.pendingChange;
  if (!p) return null;
  return {
    ...(p.added ? { added: true as const } : {}),
    ...(p.defaultDuration ? { defaultDuration: p.defaultDuration } : {}), ...(p.sensitive !== undefined ? { sensitive: p.sensitive } : {}),
    proposedBy: ctx ? personFor(ctx.dir, p.proposedBy) : null, proposedAt: p.proposedAt, reason: p.reason,
    // A second access admin decides it: never the one who proposed it.
    can: { decide: !!ctx && isAdminRole(ctx) && p.proposedBy !== ctx.actor.id },
  };
}

/** Each governed workspace's roles (tenants/manifest.json) that have no catalog item yet. */
function addableRoles(): Record<string, string[]> {
  const ids = new Set(listCatalog().map((i) => i.id));
  return Object.fromEntries(ACCESS_TENANTS.map((t) => [t, manifestRoles(t).filter((r) => !ids.has(`role:${t}:${r}`))]));
}
const manifestRoles = (tenant: string): readonly string[] => (TENANT_MANIFEST as Record<string, { roles: readonly string[] }>)[tenant]?.roles ?? [];

function configurationBody(ctx: Ctx | null = null) {
  return {
    durations: { offered: [...DURATIONS], standingReasonMin: MIN_JUSTIFICATION },
    stewards: [
      ...ACCESS_TENANTS.map((tenant) => ({ scope: 'tenant-role' as const, tenant, rule: 'tenant-steward' as const, role: TENANT_STEWARD_ROLE[tenant]! })),
      { scope: 'initiative-membership' as const, tenant: null, rule: 'initiative-owner' as const, role: null },
      { scope: 'capability' as const, tenant: BUDGET_OWNER_ROLE.tenant, rule: 'budget-owner' as const, role: BUDGET_OWNER_ROLE.role },
      // Sprint envelopes (2026-10-28): the initiative's budget holder (initiative_budgets.updated_by) when they decide in Access, else the org-leaders.
      { scope: 'sprint-envelope' as const, tenant: BUDGET_OWNER_ROLE.tenant, rule: 'budget-holder' as const, role: BUDGET_OWNER_ROLE.role },
      { scope: 'sensitive' as const, tenant: 'access', rule: 'access-admin' as const, role: 'access-admin' },
    ],
    // Derived envelope items are a projection of the initiatives, not settings: they are not listed here and PUT refuses them.
    items: listCatalog().filter((i) => !isDerivedCatalogItem(i.id)).map((i) => ({
      id: i.id, title: i.title, kind: i.kind, tenant: i.tenant, defaultDuration: i.defaultDuration, stewardRule: i.stewardRule, sensitive: i.sensitive, pendingChange: presentPending(i, ctx),
      // Ledger AC-2 (PA-9): who retired it, when and why; null while live.
      retired: i.retired ? { by: ctx ? personFor(ctx.dir, i.retired.by) : null, at: i.retired.at, reason: i.retired.reason } : null,
    })),
    // Ledger AC-2 (PA-9): per governed workspace, the manifest's roles the catalog does not hold yet (what "Add item" offers).
    addable: addableRoles(),
    // Fixed by deployment (ACCESS_ESCALATION_SLA_MS) and the design, shown read-only (2026-10-14).
    escalation: { stepSlaHours: Math.round((escalationSlaMs() / 3_600_000) * 100) / 100, tiers: ['access-admins', 'platform-admins'] as const },
    delegation: { maxDays: MAX_DELEGATION_DAYS },
  };
}

accessRouter.get('/configuration', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json(configurationBody(ctx));
}));

accessRouter.put('/configuration', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['durations', 'stewards', 'items', 'escalation', 'delegation', 'reason']);
  if (b['durations'] !== undefined || b['stewards'] !== undefined || b['escalation'] !== undefined || b['delegation'] !== undefined) {
    throw new ValidationError('durations, stewards, escalation and delegation are fixed by the design and the deployment (decisions A4, A6; ACCESS_ESCALATION_SLA_MS); only items[].defaultDuration and items[].sensitive are editable');
  }
  if (!Array.isArray(b['items'])) throw new ValidationError('items must be an array of { id, defaultDuration?, sensitive? }');
  const catalog = new Map(listCatalog().map((i) => [i.id, i]));
  const patches: Array<{ id: string; defaultDuration?: AccessDuration; sensitive?: boolean }> = [];
  for (const raw of b['items'] as unknown[]) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('each item must be an object');
    const it = raw as Record<string, unknown>;
    const extra = Object.keys(it).filter((k) => !['id', 'defaultDuration', 'sensitive', 'title', 'kind', 'tenant', 'stewardRule'].includes(k));
    if (extra.length) throw new ValidationError(`Unknown item field${extra.length > 1 ? 's' : ''}: ${extra.join(', ')}`);
    const id = str(it['id']);
    if (!id || !catalog.has(id)) throw new ValidationError(`Unknown catalog item: ${String(it['id'])}`);
    if (isDerivedCatalogItem(id)) throw new ValidationError(`${id} is derived from its initiative (a sprint envelope) and is not editable here`);
    const row = catalog.get(id)!;
    // The descriptive fields may ride along (the GET shape echoed back) but never change here.
    for (const k of ['title', 'kind', 'tenant', 'stewardRule'] as const) {
      if (it[k] !== undefined && it[k] !== row[k]) throw new ValidationError(`${id}.${k} is not editable here`);
    }
    if (it['defaultDuration'] !== undefined && !(DURATIONS as readonly unknown[]).includes(it['defaultDuration'])) throw new ValidationError(`${id}.defaultDuration must be one of ${DURATIONS.join(', ')}`);
    if (it['sensitive'] !== undefined && typeof it['sensitive'] !== 'boolean') throw new ValidationError(`${id}.sensitive must be a boolean`);
    patches.push({ id, ...(it['defaultDuration'] !== undefined ? { defaultDuration: it['defaultDuration'] as AccessDuration } : {}), ...(it['sensitive'] !== undefined ? { sensitive: it['sensitive'] as boolean } : {}) });
  }
  // Only what actually changes is written (and recorded): the GET shape echoed back is not a change.
  const changes = patches.map((p) => {
    const row = catalog.get(p.id)!;
    return {
      id: p.id,
      ...(p.defaultDuration !== undefined && p.defaultDuration !== row.defaultDuration ? { defaultDuration: p.defaultDuration } : {}),
      ...(p.sensitive !== undefined && p.sensitive !== row.sensitive ? { sensitive: p.sensitive } : {}),
    };
  }).filter((c) => c.defaultDuration !== undefined || c.sensitive !== undefined);
  const held = changes.filter((c) => loosensSensitive(catalog.get(c.id)!, c));
  const reason = typeof b['reason'] === 'string' ? b['reason'].trim() : '';
  if (held.length > 0) {
    if (reason.length < MIN_OVERRIDE_REASON) {
      throw new ValidationError(`Making a sensitive item standing or not sensitive waits for a second access admin and needs a reason of at least ${MIN_OVERRIDE_REASON} characters (${held.map((c) => catalog.get(c.id)!.title).join(', ')})`);
    }
    if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
    const waiting = held.filter((c) => catalog.get(c.id)!.pendingChange);
    if (waiting.length) { res.status(409).json({ error: `A change already waits for a second access admin on ${waiting.map((c) => catalog.get(c.id)!.title).join(', ')}` }); return; }
  }
  const ctx = await context(req);
  const now = accessNow();
  for (const c of changes) {
    if (held.includes(c)) proposeCatalogChange(c.id, c, ctx.actor.id, reason, now);
    else updateCatalogItem(c.id, c, ctx.actor.id, now);
  }
  res.json({ ...configurationBody(ctx), saved: changes.filter((c) => !held.includes(c)).map((c) => c.id), proposed: held.map((c) => c.id) });
}));

// A change held for a second access admin (ledger AC-1): another access admin
// approves it (it applies) or rejects it with a reason; the proposer cannot
// decide their own. Both are recorded in the trail.
accessRouter.post('/configuration/items/:id/decide', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['decision', 'reason']);
  const decision = b['decision'];
  if (decision !== 'approve' && decision !== 'reject') throw new ValidationError('decision must be approve or reject');
  if (b['reason'] !== undefined && b['reason'] !== null && typeof b['reason'] !== 'string') throw new ValidationError('reason must be a string');
  const reason = str(b['reason']) ?? null;
  if (decision === 'reject' && !reason) throw new ValidationError('A rejection needs a reason: the proposer reads it in the trail');
  if (reason && reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  const ctx = await context(req);
  const id = String(req.params['id']);
  const row = listCatalog().find((i) => i.id === id);
  if (!row || isDerivedCatalogItem(id)) throw new NotFoundError(`No catalog item ${id}`);
  if (!row.pendingChange) { res.status(409).json({ error: `No change waits on ${row.title}` }); return; }
  if (!isAdminRole(ctx)) { res.status(403).json({ error: 'Only an access admin decides a held configuration change' }); return; }
  if (row.pendingChange.proposedBy === ctx.actor.id) { res.status(403).json({ error: 'A second access admin decides this change; you proposed it' }); return; }
  const proposer = personFor(ctx.dir, row.pendingChange.proposedBy)?.displayName ?? row.pendingChange.proposedBy;
  const done = decideCatalogChange(id, decision === 'approve', ctx.actor.id, `${decision === 'approve' ? 'approved' : 'rejected'} ${proposer}'s change${reason ? ` (${reason})` : ''}`, accessNow());
  if (!done) { res.status(409).json({ error: `No change waits on ${row.title}` }); return; }
  res.json(configurationBody(ctx));
}));

// Ledger AC-2 (audit PA-9): an access admin adds a catalog item for a role its workspace's manifest lists.
// An ordinary item is live at once (201); a sensitive or standing one waits for a second access admin (202),
// decided through POST /configuration/items/:id/decide like any held change.
accessRouter.post('/configuration/items', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['tenant', 'role', 'id', 'title', 'description', 'defaultDuration', 'sensitive', 'reason']);
  const tenant = str(b['tenant']) ?? '';
  const role = str(b['role']) ?? '';
  if (!(ACCESS_TENANTS as readonly string[]).includes(tenant)) throw new ValidationError(`Access does not govern a workspace called ${tenant || '(none)'}; it governs ${ACCESS_TENANTS.map((t) => TENANT_TITLES[t]).join(', ')}`);
  const tenantTitle = TENANT_TITLES[tenant as AccessTenant];
  const roles = manifestRoles(tenant);
  if (!roles.includes(role)) throw new ValidationError(`${tenantTitle} has no role called "${role}"; its roles are ${roles.join(', ')}`);
  const id = `role:${tenant}:${role}`;
  if (b['id'] !== undefined && b['id'] !== id) {
    throw new ValidationError(`${String(b['id'])} names another workspace or role; an item for ${role} in ${tenantTitle} is ${id}`);
  }
  if (!(DURATIONS as readonly unknown[]).includes(b['defaultDuration'])) throw new ValidationError(`defaultDuration must be one of ${DURATIONS.join(', ')}`);
  if (typeof b['sensitive'] !== 'boolean') throw new ValidationError('sensitive must be true or false');
  for (const k of ['title', 'description'] as const) {
    if (b[k] !== undefined && (typeof b[k] !== 'string' || !(b[k] as string).trim() || (b[k] as string).length > (k === 'title' ? MAX_TITLE : MAX_TEXT))) throw new ValidationError(`${k} must be a non-empty string`);
  }
  const defaultDuration = b['defaultDuration'] as AccessDuration;
  const sensitive = b['sensitive'] as boolean;
  const ctx = await context(req);
  if (!isAdminRole(ctx)) { res.status(403).json({ error: 'Only an access admin adds an item to the catalog' }); return; }
  const existing = listCatalog().find((i) => i.id === id);
  if (existing) {
    res.status(409).json({ error: existing.retired ? `${existing.title} is in the catalog but retired; restore it instead` : `${existing.title} is already in the catalog` });
    return;
  }
  const held = sensitive || defaultDuration === 'standing';
  const reason = typeof b['reason'] === 'string' ? b['reason'].trim() : '';
  if (held && reason.length < MIN_OVERRIDE_REASON) {
    throw new ValidationError(`Adding a sensitive or standing item waits for a second access admin and needs a reason of at least ${MIN_OVERRIDE_REASON} characters`);
  }
  if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  const base = roleItem(id)!;
  const row: AccessCatalogRow = {
    ...base, defaultDuration, sensitive,
    title: str(b['title']) ?? base.title,
    description: str(b['description']) ?? `The ${role.replaceAll('-', ' ')} role in ${tenantTitle}, added to the catalog by an access admin.`,
  };
  insertCatalogItem(row, ctx.actor.id, accessNow(), held ? reason : null);
  res.status(held ? 202 : 201).json({ ...configurationBody(ctx), ...(held ? { proposed: id } : { added: id }) });
}));

// Ledger AC-2 (audit PA-9): retire an item (reason required) or restore it. A retired item takes no new
// requests; grants already made from it stay until they expire or are revoked.
accessRouter.post('/configuration/items/:id/retire', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['reason']);
  const reason = typeof b['reason'] === 'string' ? b['reason'].trim() : '';
  if (!reason) throw new ValidationError('Retiring an item needs a reason: requesters and the trail read it');
  if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  await setRetired(req, res, { reason });
}));
accessRouter.post('/configuration/items/:id/restore', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  bodyOf(req, []);
  await setRetired(req, res, null);
}));

async function setRetired(req: Request, res: import('express').Response, retire: { reason: string } | null): Promise<void> {
  const ctx = await context(req);
  if (!isAdminRole(ctx)) { res.status(403).json({ error: `Only an access admin ${retire ? 'retires' : 'restores'} a catalog item` }); return; }
  const id = String(req.params['id']);
  const row = listCatalog().find((i) => i.id === id);
  if (!row || isDerivedCatalogItem(id)) throw new NotFoundError(`No catalog item ${id}`);
  if (row.pendingChange?.added) { res.status(409).json({ error: `${row.title} waits for a second access admin; reject the addition instead` }); return; }
  if (!!row.retired === !!retire) { res.status(409).json({ error: `${row.title} is ${retire ? 'already retired' : 'not retired'}` }); return; }
  setCatalogRetired(id, retire, ctx.actor.id, accessNow());
  res.json(configurationBody(ctx));
}

accessRouter.put('/policies/:id', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['severity', 'reason', 'overridable']);
  if (b['severity'] === undefined && b['reason'] === undefined && b['overridable'] === undefined) throw new ValidationError('Send severity, reason and/or overridable');
  if (b['overridable'] !== undefined && typeof b['overridable'] !== 'boolean') throw new ValidationError('overridable must be true or false');
  if (b['severity'] !== undefined && b['severity'] !== 'warn' && b['severity'] !== 'block') throw new ValidationError('severity must be warn or block');
  let reason: string | undefined;
  if (b['reason'] !== undefined) {
    reason = str(b['reason']);
    if (!reason) throw new ValidationError('reason must be a non-empty string');
    if (reason.length > MAX_TEXT) throw new ValidationError(`reason must be at most ${MAX_TEXT} characters`);
  }
  const ctx = await context(req);
  // Ledger AC-2: whether a block may be overridden is an access admin's call.
  if (b['overridable'] !== undefined && !isAdminRole(ctx)) { res.status(403).json({ error: 'Only an access admin decides whether a policy allows an override' }); return; }
  const row = updatePolicy(String(req.params['id']), { severity: b['severity'] as AccessPolicyRow['severity'] | undefined, reason, ...(b['overridable'] !== undefined ? { overridable: b['overridable'] as boolean } : {}) }, ctx.actor.id);
  if (!row) throw new NotFoundError(`No policy ${String(req.params['id'])}`);
  res.json(presentPolicy(row, ctx.dir));
}));

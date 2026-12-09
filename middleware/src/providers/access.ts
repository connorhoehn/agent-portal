// The access tenant's store and the live
// directory its decisions are resolved against (decision A4).
//
// A0 runs on the mock: under MOCK_AURORA every read and write goes to the
// registered fixtures (mock/access-*.ts), so `POST /api/__mock/reset` undoes a
// write. The Aurora half waits for schema/access_schema.sql to be applied
// (lane E, a user decision): until then every call outside the mock answers
// 503 naming the gap, rather than a SQL error or an empty tenant that looks
// healthy.
//
// Reads hand back copies; writes go through the functions below only.

import { config } from '../config.js';
import { AppError } from '../lib/async-handler.js';
import { clock } from '../mock/core/index.js';
import type { AccessCatalogRow } from '../mock/access-catalog.js';
import type { AccessPolicyRow } from '../mock/access-policies.js';
import { accessPeopleFixture } from '../mock/access-people.js';
import {
  type AccessEventRow, type AccessRequestRow, type AccessStepRow,
} from '../mock/access-requests.js';
import type { AccessReviewItemRow, AccessReviewRow } from '../mock/access-reviews.js';
import type { AccessDelegationRow } from '../mock/access-delegations.js';
import type { AccessRuleRow } from '../mock/access-rules.js';
import { accessStoreUnavailable, accessTables, noteAccessWrite } from '../lib/access/tables.js';
import type { AccessTableName } from '../lib/access/store.js';
import { delegationState } from '../lib/access/delegation.js';
import { envelopeItem, isEnvelopeItemId } from '../lib/access/items.js';
import { findInitiative, initiatives } from '../mock/initiatives.js';
import { getUser, listUsers } from './identity.js';
import { listBudgets, listGrants } from './budgets.js';
import type { AccessDirectory } from '../lib/access/types.js';
import { invalidateAll, invalidateChannel } from '../lib/gateway/authority-invalidation.js';
import { noteSearchWriteSoon } from '../lib/search-index/writes.js';
import { isOpen } from '../lib/access/status.js';

/** `access:req:<id>` (lib/access/thread.ts ACCESS_THREAD_PREFIX; not imported, that module imports this one). */
const ACCESS_THREAD = 'access:req:';

export type { AccessCatalogRow, AccessPolicyRow, AccessEventRow, AccessRequestRow, AccessStepRow, AccessReviewRow, AccessReviewItemRow, AccessDelegationRow };

/**
 * Answered (503) when the access tenant has no store: it runs only on the mock
 * plane (dev:mock) until its tables exist in a database (ledger P-23).
 */
export const ACCESS_STORE_UNAVAILABLE =
  'Access requests can\'t be made or reviewed on this server yet. Ask an administrator to grant the access you need directly.';

/**
 * The gate every read and write passes. Off the mock plane Access still
 * answers 503: its rows can live in a durable store (lib/access/tables.ts) but
 * its directory (managers, initiative members) is still the mock's (ledger P-23).
 * A durable store that is configured but unreadable answers 503 too, never the mock.
 */
function store(): void {
  if (!config.mock.aurora || accessStoreUnavailable() !== null) throw new AppError(503, ACCESS_STORE_UNAVAILABLE);
}

/**
 * Every write ends here: its search docs go stale, and on a durable store its
 * changed rows are committed (lib/access/tables.ts; the route settles them).
 */
function wrote(...refs: Parameters<typeof noteSearchWriteSoon>): void {
  noteAccessWrite();
  noteSearchWriteSoon(...refs);
}

/** One table's live rows: the fixtures on the mock, the hydrated store rows when durable. */
const tbl = <T extends AccessTableName>(table: T) => accessTables().rows(table);

const copy = <T>(rows: readonly T[]): T[] => rows.map((r) => structuredClone(r));

/**
 * How far ahead of the mock clock the Access code reads the time (ledger
 * AC-3): moved only by POST /api/__mock/access/clock on the mock plane, so a
 * walk can bring a grant into its warning window or past its end; a mock
 * reset puts it back to 0.
 */
let accessClockOffsetMs = 0;
export const ACCESS_CLOCK_MAX_OFFSET_MS = 400 * 86_400_000;
export function accessClockOffset(): number { return accessClockOffsetMs; }
export function setAccessClockOffset(ms: number): boolean {
  if (!Number.isFinite(ms) || Math.abs(ms) > ACCESS_CLOCK_MAX_OFFSET_MS) return false;
  accessClockOffsetMs = Math.trunc(ms);
  return true;
}
export function resetAccessClock(): void { accessClockOffsetMs = 0; }

/** The instant a write is stamped with (the mock clock under MOCK_AURORA, plus the Access clock's offset). */
export function accessNow(): string {
  store();
  return new Date(clock.now().getTime() + accessClockOffsetMs).toISOString();
}

/**
 * The catalog: the seeded rows plus one DERIVED `envelope:<projectId>` row per
 * initiative (lib/access/items.ts) — a sprint envelope is requestable on every
 * initiative, so the item is a projection of the projects table, not a seed.
 * The fixture (and the parity harness) stay seed-only; the cluster half is
 * LIST_CATALOG_SQL in lib/access/sql.ts. A seeded row with an envelope id wins.
 */
export function listCatalog(): AccessCatalogRow[] {
  store();
  const seeded = copy(tbl('catalog'));
  const have = new Set(seeded.map((i) => i.id));
  const derived = initiatives.rows().map((p) => envelopeItem(p.id, p.name)).filter((i) => !have.has(i.id));
  return [...seeded, ...derived];
}

/** Is this catalog item derived from an initiative (never stored, never edited through PUT /configuration)? */
export const isDerivedCatalogItem = (id: string): boolean => isEnvelopeItemId(id) && !tbl('catalog').some((i) => i.id === id);
export function listPolicies(): AccessPolicyRow[] { store(); return copy(tbl('policies')); }
export function listRequests(): AccessRequestRow[] { store(); return copy(tbl('requests')); }
export function listSteps(requestId?: string): AccessStepRow[] {
  store();
  const rows = tbl('steps');
  return copy(requestId ? rows.filter((s) => s.requestId === requestId) : rows);
}
export function listEvents(): AccessEventRow[] { store(); return copy(tbl('events')); }

// Search refs (lib/search-index/access.ts): the docs a write changes. A request's audit events change with it.
const sref = (type: string, id: string) => ({ tenant: 'access' as const, type, id });
const requestRefs = (id: string) => [sref('request', id), ...tbl('events').filter((e) => e.requestId === id).map((e) => sref('event', e.id))];
const openRequestRefs = () => tbl('requests').filter((r) => isOpen(r.status)).map((r) => sref('request', r.id));

const nextId = (prefix: string, ids: readonly string[]): string => {
  const n = ids.reduce((max, id) => {
    const m = new RegExp(`^${prefix}-(\\d+)$`).exec(id);
    return m ? Math.max(max, parseInt(m[1]!, 10)) : max;
  }, 0);
  return `${prefix}-${String(n + 1).padStart(4, '0')}`;
};

export function nextRequestId(): string { store(); return nextId('req', tbl('requests').map((r) => r.id)); }

// ── access reviews (lane A2) ────────────────────────────────────────────────

export function listReviews(): AccessReviewRow[] { store(); return copy(tbl('reviews')); }
export function listReviewItems(reviewId?: string): AccessReviewItemRow[] {
  store();
  const rows = tbl('reviewItems');
  return copy(reviewId ? rows.filter((i) => i.reviewId === reviewId) : rows);
}

/** Insert a new campaign and its items (ids are assigned here), in one go. */
export function insertReview(
  review: Omit<AccessReviewRow, 'id'>,
  items: ReadonlyArray<Omit<AccessReviewItemRow, 'id' | 'reviewId'>>,
): { review: AccessReviewRow; items: AccessReviewItemRow[] } {
  store();
  const id = nextId('rev', tbl('reviews').map((r) => r.id));
  const stored: AccessReviewRow = { ...structuredClone(review), id };
  tbl('reviews').push(stored);
  const all = tbl('reviewItems');
  const out: AccessReviewItemRow[] = [];
  for (const i of items) {
    const row: AccessReviewItemRow = { ...structuredClone(i), id: nextId('ri', all.map((r) => r.id)), reviewId: id };
    all.push(row);
    out.push(structuredClone(row));
  }
  // The trail (ledger AC-1): who opened which campaign, over how many grants.
  appendAuditEvent({ reviewId: id, actorId: stored.openedBy, kind: 'review-opened', before: null, after: 'open', reason: `${stored.title}: ${out.length} grant${out.length === 1 ? '' : 's'} in ${stored.tenant} to certify`, at: stored.openedAt });
  wrote(sref('review', id), ...out.map((i) => sref('review-item', i.id)));
  return { review: structuredClone(stored), items: out };
}

/**
 * Compare-and-set one review item: apply `patch` only while the stored item is
 * still undecided (or, with `decided`, still carries that decision — the
 * roll-back of a revocation that failed). Returns the stored row, or null when
 * someone decided it first. On the cluster: `UPDATE access_review_items … WHERE
 * id = :id AND decision IS NULL RETURNING *` (lane E).
 */
export function casReviewItem(id: string, when: { decided: AccessReviewItemRow['decision'] }, patch: Partial<Omit<AccessReviewItemRow, 'id' | 'reviewId'>>): AccessReviewItemRow | null {
  store();
  const row = tbl('reviewItems').find((i) => i.id === id);
  if (!row || row.decision !== when.decided) return null;
  Object.assign(row, structuredClone(patch));
  wrote(sref('review-item', row.id), sref('review', row.reviewId));
  return structuredClone(row);
}

/** Close an open campaign before every item is decided (ledger AC-4), recorded `review-closed` with the reason; null when not open. */
export function closeReviewEarly(id: string, actorId: string, reason: string, at: string): AccessReviewRow | null {
  store();
  const row = tbl('reviews').find((r) => r.id === id);
  if (!row || row.status !== 'open') return null;
  row.status = 'closed';
  row.closedAt = at;
  appendAuditEvent({ reviewId: id, actorId, kind: 'review-closed', before: 'open', after: 'closed', reason: `${row.title}: closed early — ${reason}`, at });
  wrote(sref('review', id));
  return structuredClone(row);
}

/** Close an open campaign once every item carries a decision (recorded `review-closed`, the last decider as actor); returns the stored row. */
export function closeReviewIfDecided(id: string, at: string, actorId: string | null = null): AccessReviewRow | null {
  store();
  const row = tbl('reviews').find((r) => r.id === id);
  if (!row) return null;
  const items = tbl('reviewItems').filter((i) => i.reviewId === id);
  if (row.status === 'open' && items.every((i) => i.decision !== null)) {
    row.status = 'closed';
    row.closedAt = at;
    appendAuditEvent({ reviewId: id, actorId, kind: 'review-closed', before: 'open', after: 'closed', reason: `${row.title}: every grant decided`, at });
  }
  wrote(sref('review', id));
  return structuredClone(row);
}

type EventDraft = { kind: AccessEventRow['kind']; before: string | null; after: string | null; reason: string | null };

function appendEvents(requestId: string, actorId: string | null, events: readonly EventDraft[], at: string): void {
  const rows = tbl('events');
  for (const e of events) {
    rows.push({ id: nextId('evt', rows.map((r) => r.id)), requestId, policyId: null, delegationId: null, at, actorId, kind: e.kind, beforeStatus: e.before, afterStatus: e.after, reason: e.reason });
  }
}

/**
 * Compare-and-set one step row: apply `patch` only while the stored step is
 * still in one of `when.status` at `when.escalationLevel`, and append `events`
 * to its request in the same step. Returns the stored row, or null when the
 * condition no longer holds (decided meanwhile, or another sweep escalated it
 * first). The escalation timer's claim (lib/access-escalation.ts); on the
 * cluster `ESCALATE_STEP_SQL` in lib/access/sql.ts.
 */
export function casStep(
  requestId: string, step: number,
  when: { status: readonly AccessStepRow['status'][]; escalationLevel: number },
  patch: Partial<Pick<AccessStepRow, 'escalationLevel' | 'escalatedAt'>>,
  events: readonly EventDraft[], actorId: string | null, at: string,
): AccessStepRow | null {
  store();
  const row = tbl('steps').find((s) => s.requestId === requestId && s.step === step);
  if (!row || !when.status.includes(row.status) || row.escalationLevel !== when.escalationLevel) return null;
  const request = tbl('requests').find((r) => r.id === requestId);
  if (!request || !['draft', 'submitted', 'pending'].includes(request.status)) return null;
  Object.assign(row, structuredClone(patch));
  appendEvents(requestId, actorId, events, at);
  // An escalation changes who may decide the step, i.e. who reads the thread.
  invalidateChannel(`${ACCESS_THREAD}${requestId}`, 'access-step');
  wrote(...requestRefs(requestId));
  return structuredClone(row);
}

// ── delegations (2026-10-14) ────────────────────────────────────────────────

export function listDelegations(): AccessDelegationRow[] { store(); return copy(tbl('delegations')); }

function appendDelegationEvent(delegationId: string, actorId: string, kind: 'delegated' | 'delegation-ended', reason: string, at: string): void {
  const rows = tbl('events');
  rows.push({ id: nextId('evt', rows.map((r) => r.id)), requestId: null, policyId: null, delegationId, at, actorId, kind, beforeStatus: null, afterStatus: null, reason });
}

/** Insert a delegation (its id assigned here) and its `delegated` event, in one go. */
export function insertDelegation(row: Omit<AccessDelegationRow, 'id'>, reason: string): AccessDelegationRow {
  store();
  const rows = tbl('delegations');
  const stored: AccessDelegationRow = { ...structuredClone(row), id: nextId('dlg', rows.map((r) => r.id)) };
  rows.push(stored);
  appendDelegationEvent(stored.id, stored.delegatorId, 'delegated', reason, stored.createdAt);
  // A delegation moves eligibility across every open request it touches.
  invalidateAll('access-delegation');
  wrote(sref('delegation', stored.id), ...tbl('events').filter((e) => e.delegationId === stored.id).map((e) => sref('event', e.id)), ...openRequestRefs());
  return structuredClone(stored);
}

/** End a delegation early: only while it has not ended (endedAt null and the window still open). Returns the stored row or null. */
export function endDelegation(id: string, actorId: string, reason: string, at: string): AccessDelegationRow | null {
  store();
  const row = tbl('delegations').find((d) => d.id === id);
  if (!row || delegationState(row, at) === 'ended') return null;
  row.endedAt = at;
  row.endedBy = actorId;
  appendDelegationEvent(row.id, actorId, 'delegation-ended', reason, at);
  invalidateAll('access-delegation');
  wrote(sref('delegation', row.id), ...tbl('events').filter((e) => e.delegationId === row.id).map((e) => sref('event', e.id)), ...openRequestRefs());
  return structuredClone(row);
}

/** Insert a submitted request with its steps and events, in one go. */
export function insertRequest(request: AccessRequestRow, steps: readonly AccessStepRow[], events: readonly EventDraft[], actorId: string): void {
  store();
  tbl('requests').push(structuredClone(request));
  tbl('steps').push(...steps.map((s) => structuredClone(s)));
  appendEvents(request.id, actorId, events, request.submittedAt);
  invalidateChannel(`${ACCESS_THREAD}${request.id}`, 'access-request');
  wrote(...requestRefs(request.id));
}

/** Replace a request and its steps with a transition's result, and append its events. */
export function saveTransition(request: AccessRequestRow, steps: readonly AccessStepRow[], events: readonly EventDraft[], actorId: string | null, at: string): void {
  store();
  const requests = tbl('requests');
  const i = requests.findIndex((r) => r.id === request.id);
  if (i < 0) throw new AppError(404, `No request ${request.id}`);
  requests[i] = structuredClone(request);
  const all = tbl('steps');
  for (const s of steps) {
    const j = all.findIndex((x) => x.requestId === s.requestId && x.step === s.step);
    if (j >= 0) all[j] = structuredClone(s);
  }
  appendEvents(request.id, actorId, events, at);
  // A decision, withdrawal or close can end someone's read of the thread.
  invalidateChannel(`${ACCESS_THREAD}${request.id}`, 'access-request');
  wrote(...requestRefs(request.id));
}

/** One request row by id (a copy), or null. */
export function findRequest(id: string): AccessRequestRow | null {
  store();
  const row = tbl('requests').find((r) => r.id === id);
  return row ? structuredClone(row) : null;
}

/**
 * Compare-and-set one request row: apply `patch` only while the stored row is
 * in one of `from` (and, with `warnedAtNull`, has not been warned yet), and
 * append `events` in the same step. Returns the stored row, or null when the
 * condition no longer holds — someone else moved it first. This is the claim
 * provisioning, revocation and the expiry warning each take, so a second
 * caller (another replica's sweep, a racing decision) does nothing twice.
 * On the cluster it is one `UPDATE … WHERE id = :id AND status = ANY(:from)
 * [AND expiry_warned_at IS NULL] RETURNING *` plus the event INSERTs in one
 * transaction (lane E); offline the check and the write share one tick.
 */
export function casRequest(
  id: string,
  when: { from: readonly AccessRequestRow['status'][]; warnedAtNull?: boolean },
  patch: Partial<Omit<AccessRequestRow, 'id'>>,
  events: readonly EventDraft[],
  actorId: string | null,
  at: string,
): AccessRequestRow | null {
  store();
  const row = tbl('requests').find((r) => r.id === id);
  if (!row || !when.from.includes(row.status)) return null;
  if (when.warnedAtNull && row.expiryWarnedAt !== null) return null;
  Object.assign(row, structuredClone(patch));
  appendEvents(id, actorId, events, at);
  invalidateChannel(`${ACCESS_THREAD}${id}`, 'access-request');
  wrote(...requestRefs(id));
  return structuredClone(row);
}

/** How a catalog item's two settings read in the trail: "7 days, sensitive". */
export function catalogSettingsLabel(row: Pick<AccessCatalogRow, 'defaultDuration' | 'sensitive'>): string {
  return `${row.defaultDuration === 'standing' ? 'standing' : row.defaultDuration}, ${row.sensitive ? 'sensitive' : 'not sensitive'}`;
}

type CatalogPatch = { defaultDuration?: AccessCatalogRow['defaultDuration']; sensitive?: boolean };

/**
 * One audit row that belongs to no request (ledger AC-1): a catalog item's
 * change or a review campaign's act. The cluster half is an INSERT into
 * access_events naming catalog_item_id or review_id (lane E).
 */
export function appendAuditEvent(e: { catalogItemId?: string | null; reviewId?: string | null; actorId: string | null; kind: AccessEventRow['kind']; before: string | null; after: string | null; reason: string | null; at: string }): AccessEventRow {
  store();
  const rows = tbl('events');
  const row: AccessEventRow = {
    id: nextId('evt', rows.map((r) => r.id)), requestId: null, policyId: null, delegationId: null,
    catalogItemId: e.catalogItemId ?? null, reviewId: e.reviewId ?? null,
    at: e.at, actorId: e.actorId, kind: e.kind, beforeStatus: e.before, afterStatus: e.after, reason: e.reason,
  };
  rows.push(row);
  wrote(sref('event', row.id));
  return structuredClone(row);
}

function applyCatalogPatch(row: AccessCatalogRow, patch: CatalogPatch): void {
  if (patch.defaultDuration) row.defaultDuration = patch.defaultDuration;
  if (patch.sensitive !== undefined) row.sensitive = patch.sensitive;
  // The item's sensitivity shapes every open request's decider chain.
  invalidateAll('access-catalog');
  wrote(sref('catalog', row.id), ...openRequestRefs());
}

/**
 * Update one catalog item's default duration / sensitive flag (PUT
 * /configuration) and record `catalog-updated` with the settings before and
 * after (ledger AC-1). Returns the stored row, or null when unknown.
 */
export function updateCatalogItem(id: string, patch: CatalogPatch, actorId: string, at: string = clock.nowIso()): AccessCatalogRow | null {
  store();
  const row = tbl('catalog').find((i) => i.id === id);
  if (!row) return null;
  const before = catalogSettingsLabel(row);
  applyCatalogPatch(row, patch);
  appendAuditEvent({ catalogItemId: id, actorId, kind: 'catalog-updated', before, after: catalogSettingsLabel(row), reason: `${row.title}: ${before} → ${catalogSettingsLabel(row)}`, at });
  return structuredClone(row);
}

/**
 * Hold a change that loosens a sensitive item for a second access admin
 * (ledger AC-1): stored on the item, recorded `catalog-change-proposed`.
 * Null when the item is unknown or a change already waits on it.
 */
export function proposeCatalogChange(id: string, patch: CatalogPatch, actorId: string, reason: string, at: string): AccessCatalogRow | null {
  store();
  const row = tbl('catalog').find((i) => i.id === id);
  if (!row || row.pendingChange) return null;
  row.pendingChange = { ...patch, proposedBy: actorId, proposedAt: at, reason };
  const after = catalogSettingsLabel({ defaultDuration: patch.defaultDuration ?? row.defaultDuration, sensitive: patch.sensitive ?? row.sensitive });
  appendAuditEvent({ catalogItemId: id, actorId, kind: 'catalog-change-proposed', before: catalogSettingsLabel(row), after, reason: `${row.title}: ${reason}`, at });
  wrote(sref('catalog', row.id));
  return structuredClone(row);
}

/**
 * A second access admin approves (the change applies) or rejects the change
 * waiting on an item; either clears it and is recorded, `reason` in the
 * route's words. Null when nothing waits.
 */
export function decideCatalogChange(id: string, approve: boolean, actorId: string, reason: string | null, at: string): AccessCatalogRow | null {
  store();
  const row = tbl('catalog').find((i) => i.id === id);
  const pending = row?.pendingChange;
  if (!row || !pending) return null;
  if (pending.added) {
    // Ledger AC-2 (PA-9): a held add. Approved, the item goes live; rejected, it leaves the catalog.
    const rows = tbl('catalog');
    if (approve) row.pendingChange = null;
    else rows.splice(rows.indexOf(row), 1);
    invalidateAll('access-catalog');
    wrote(sref('catalog', row.id));
    appendAuditEvent({
      catalogItemId: id, actorId, kind: approve ? 'catalog-change-approved' : 'catalog-change-rejected', before: 'proposed', after: approve ? catalogSettingsLabel(row) : 'not added',
      reason: `${row.title}: ${reason ?? (approve ? 'approved' : 'rejected')}`, at,
    });
    return structuredClone(row);
  }
  const before = catalogSettingsLabel(row);
  row.pendingChange = null;
  if (approve) applyCatalogPatch(row, { ...(pending.defaultDuration ? { defaultDuration: pending.defaultDuration } : {}), ...(pending.sensitive !== undefined ? { sensitive: pending.sensitive } : {}) });
  else wrote(sref('catalog', row.id));
  appendAuditEvent({
    catalogItemId: id, actorId, kind: approve ? 'catalog-change-approved' : 'catalog-change-rejected', before, after: catalogSettingsLabel(row),
    reason: `${row.title}: ${reason ?? (approve ? 'approved' : 'rejected')}`, at,
  });
  return structuredClone(row);
}

/**
 * Ledger AC-2 (PA-9): add an item to the catalog. `pendingReason` holds it for a
 * second access admin (a sensitive or standing add): it is stored with
 * `pendingChange.added` and takes no requests until decided. Recorded
 * `catalog-added` or `catalog-change-proposed`. Null when the id exists.
 */
export function insertCatalogItem(item: AccessCatalogRow, actorId: string, at: string, pendingReason: string | null): AccessCatalogRow | null {
  store();
  const rows = tbl('catalog');
  if (rows.some((i) => i.id === item.id)) return null;
  const stored: AccessCatalogRow = { ...structuredClone(item), retired: null, pendingChange: pendingReason ? { added: true, proposedBy: actorId, proposedAt: at, reason: pendingReason } : null };
  rows.push(stored);
  // A new requestable item changes what the catalog and the request form offer.
  invalidateAll('access-catalog');
  wrote(sref('catalog', stored.id));
  appendAuditEvent({
    catalogItemId: stored.id, actorId, kind: pendingReason ? 'catalog-change-proposed' : 'catalog-added', before: null, after: catalogSettingsLabel(stored),
    reason: pendingReason ? `${stored.title}: added, waiting for a second access admin (${pendingReason})` : `${stored.title}: added`, at,
  });
  return structuredClone(stored);
}

/**
 * Ledger AC-2 (PA-9): retire an item (it takes no new requests; its grants stay)
 * or restore it. Recorded `catalog-retired` / `catalog-restored`. Null when the
 * item is unknown or already in that state.
 */
export function setCatalogRetired(id: string, retire: { reason: string } | null, actorId: string, at: string): AccessCatalogRow | null {
  store();
  const row = tbl('catalog').find((i) => i.id === id);
  if (!row || !!row.retired === !!retire) return null;
  const was = row.retired ?? null;
  row.retired = retire ? { by: actorId, at, reason: retire.reason } : null;
  // Whether an item takes requests shapes the catalog, the form and the entry ask.
  invalidateAll('access-catalog');
  wrote(sref('catalog', row.id));
  appendAuditEvent({
    catalogItemId: id, actorId, kind: retire ? 'catalog-retired' : 'catalog-restored', before: retire ? 'live' : 'retired', after: retire ? 'retired' : 'live',
    reason: retire ? `${row.title}: ${retire.reason}` : `${row.title}: restored (retired because ${was?.reason ?? 'no reason given'})`, at,
  });
  return structuredClone(row);
}

/** Update a policy's severity / reason; returns the stored row or null when unknown. */
export function updatePolicy(id: string, patch: { severity?: AccessPolicyRow['severity']; reason?: string; overridable?: boolean }, actorId: string): AccessPolicyRow | null {
  store();
  const row = tbl('policies').find((p) => p.id === id);
  if (!row) return null;
  const before = { severity: row.severity, reason: row.reason, overridable: row.overridable !== false };
  if (patch.severity) row.severity = patch.severity;
  if (patch.reason !== undefined) row.reason = patch.reason;
  if (patch.overridable !== undefined) row.overridable = patch.overridable;
  row.updatedAt = clock.nowIso();
  row.updatedBy = actorId;
  // The audit trail (lane A2): one `policy-updated` event per save, with the
  // severity before / after and the reason as it now reads (or what it replaced).
  const events = tbl('events');
  const reasonChanged = before.reason !== row.reason;
  events.push({
    id: nextId('evt', events.map((e) => e.id)), requestId: null, policyId: row.id, delegationId: null, at: row.updatedAt, actorId, kind: 'policy-updated',
    beforeStatus: before.severity, afterStatus: row.severity,
    reason: [
      reasonChanged ? `${row.title}: reason now “${row.reason}” (was “${before.reason}”)` : `${row.title}: reason unchanged`,
      // Ledger AC-2: whether an access admin may override a block it causes.
      ...(before.overridable !== (row.overridable !== false) ? [row.overridable === false ? 'now no override: a request it stops is refused outright' : 'an access admin may override it again'] : []),
    ].join('; '),
  });
  // A policy's verdict shapes every open request's SoD check and its decider's view.
  invalidateAll('access-policy');
  wrote(sref('policy', row.id), ...events.filter((e) => e.policyId === row.id).map((e) => sref('event', e.id)));
  return structuredClone(row);
}

/**
 * The live directory: current users and grants (authoritative — an identity
 * outage refuses rather than deciding against a stale fallback),
 * people.manager_id, and initiative owners / contributors.
 */
export async function loadDirectory(): Promise<AccessDirectory> {
  store();
  const [listed, grants, budgets] = await Promise.all([
    listUsers({ authoritative: true }),
    // Sprint envelopes (2026-10-28): who holds an active grant where, and who
    // set each allocation — the "already holds" rule and the budget-holder
    // steward. Read through providers/budgets.ts, the same rows POST /api/grants
    // writes and lib/bot-runner.ts dispatches on; an unreadable store means no
    // holders and no holder, never a guess.
    listGrants().catch((err: unknown) => { console.warn('[access] grants unavailable for the directory:', (err as Error).message); return []; }),
    listBudgets().catch((err: unknown) => { console.warn('[access] budgets unavailable for the directory:', (err as Error).message); return []; }),
  ]);
  const users = listed.map((u) => ({
    id: u.id, displayName: u.displayName, personId: u.personId ?? null, grants: structuredClone(u.grants),
  }));
  const managers = new Map(accessPeopleFixture.rows().map((p) => [p.id, p.managerId]));
  const teams = new Map(accessPeopleFixture.rows().map((p) => [p.id, p.team ?? null]));
  // Active = the grant's sprint is `active`, or it has no sprint (standing) — lib/bot-runner.ts isActiveGrant.
  const holders = new Map<string, string[]>();
  for (const g of grants) {
    if (g.sprintStatus === 'active' || g.sprintId == null) holders.set(g.orgProjectId, [...(holders.get(g.orgProjectId) ?? []), g.granteePersonId]);
  }
  const budgetHolders = new Map(budgets.filter((b) => b.updatedBy).map((b) => [b.orgProjectId, b.updatedBy!]));
  const now = clock.nowIso();
  return {
    users,
    envelopeHolders: (projectId) => holders.get(projectId) ?? [],
    budgetHolderOf: (projectId) => budgetHolders.get(projectId) ?? null,
    // Delegations in force now (lib/access/chain.ts adds their delegates live).
    activeDelegations: tbl('delegations').filter((d) => delegationState(d, now) === 'active')
      .map((d) => ({ id: d.id, delegatorId: d.delegatorId, delegateId: d.delegateId })),
    managerOf: (personId) => (personId ? managers.get(personId) ?? null : null),
    teamOf: (personId) => (personId ? teams.get(personId) ?? null : null),
    initiative: (projectId) => {
      const p = findInitiative(projectId);
      return p ? { ownerPersonId: p.owner, memberPersonIds: [p.owner, ...p.smes] } : null;
    },
  };
}

/**
 * The directory with `userId` in it. The listing leaves out the mock's
 * ephemeral identity clones (providers/identity.ts: a clone resolves by id but
 * is never listed), so a session signed in as a clone of Rhea was "unknown" to
 * every access rule — its own request preview answered 400 and its record's
 * thread 403. A clone stands in the directory as itself (its own id, its
 * persona's person and grants); nobody else's listing changes.
 */
export async function withDirectoryUser(dir: AccessDirectory, userId: string): Promise<AccessDirectory> {
  if (dir.users.some((u) => u.id === userId)) return dir;
  const u = await getUser(userId, { authoritative: true });
  if (!u) return dir;
  return { ...dir, users: [...dir.users, { id: u.id, displayName: u.displayName, personId: u.personId ?? null, grants: structuredClone(u.grants) }] };
}

// ── decision rules (lane access, 8 December) ────────────────────────────────

export function listRules(): AccessRuleRow[] { store(); return copy(tbl('rules')); }

function appendRuleEvent(ruleId: string, actorId: string, kind: 'rule-added' | 'rule-updated', before: string | null, after: string | null, reason: string, at: string): void {
  const rows = tbl('events');
  const row: AccessEventRow = { id: nextId('evt', rows.map((r) => r.id)), requestId: null, policyId: ruleId, delegationId: null, at, actorId, kind, beforeStatus: before, afterStatus: after, reason };
  rows.push(row);
  wrote(sref('event', row.id));
}

/** Add a decision rule (off until turned on) and its `rule-added` event. */
export function insertRule(row: Omit<AccessRuleRow, 'id'>, at: string): AccessRuleRow {
  store();
  const rows = tbl('rules');
  const stored: AccessRuleRow = { ...structuredClone(row), id: nextId('rule', rows.map((r) => r.id)) };
  rows.push(stored);
  appendRuleEvent(stored.id, stored.createdBy, 'rule-added', null, stored.enabled ? 'on' : 'off',
    `${stored.title}${stored.lastTrial ? ` — tried first: ${stored.lastTrial.summary}` : ''}`, at);
  invalidateAll('access-rules');
  return structuredClone(stored);
}

/** Turn a rule on or off, or record a fresh trial; `rule-updated` names what changed. */
export function updateRule(id: string, patch: { enabled?: boolean; lastTrial?: AccessRuleRow['lastTrial'] }, actorId: string, reason: string, at: string): AccessRuleRow | null {
  store();
  const row = tbl('rules').find((r) => r.id === id);
  if (!row) return null;
  const before = row.enabled ? 'on' : 'off';
  if (patch.enabled !== undefined) row.enabled = patch.enabled;
  if (patch.lastTrial !== undefined) row.lastTrial = patch.lastTrial;
  row.updatedAt = at; row.updatedBy = actorId;
  appendRuleEvent(id, actorId, 'rule-updated', before, row.enabled ? 'on' : 'off', `${row.title}: ${reason}`, at);
  invalidateAll('access-rules');
  return structuredClone(row);
}

/** Patch a request row's lane-access fields (break-glass review, last use) with no status change, and append an event. */
export function patchRequestFields(id: string, patch: Partial<Pick<AccessRequestRow, 'breakGlass' | 'lastUsedAt'>>, event: EventDraft | null, actorId: string | null, at: string): AccessRequestRow | null {
  store();
  const row = tbl('requests').find((r) => r.id === id);
  if (!row) return null;
  Object.assign(row, structuredClone(patch));
  if (event) appendEvents(id, actorId, [event], at);
  invalidateChannel(`${ACCESS_THREAD}${id}`, 'access-request');
  wrote(...requestRefs(id));
  return structuredClone(row);
}

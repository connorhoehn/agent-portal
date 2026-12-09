// The access tenant's vocabulary and wire shapes — is
// the contract both halves are built against; this file is its middleware copy.

import { TENANTS_GOVERNED_BY_ACCESS } from '../tenants.generated.js';

/** The tenants whose roles this product requests and provisions: manifest `governedByAccess`. */
export const ACCESS_TENANTS = TENANTS_GOVERNED_BY_ACCESS;
export type AccessTenant = typeof ACCESS_TENANTS[number];

/**
 * `capability`: a grant entry that is not a role (lib/session.ts CAPABILITY_GRANTS), e.g. orgiq budget visibility.
 * `sprint-envelope` (2026-10-28): a spend envelope on one initiative — provisioned as a `budget_grants`
 * row through the same path POST /api/grants writes, never a grants-table entry. One derived catalog
 * item per initiative (`envelope:<projectId>`, lib/access/items.ts); the request carries the amount.
 */
export type AccessKind = 'tenant-role' | 'initiative-membership' | 'capability' | 'sprint-envelope' | 'resource';
export const ACCESS_KINDS: readonly AccessKind[] = ['tenant-role', 'initiative-membership', 'capability', 'sprint-envelope', 'resource'];
/**
 * Where a catalog item lives: a governed tenant, or `systems` — the company's own resources (databases,
 * buckets, clusters, consoles) whose grants Access keeps itself (kind `resource`).
 */
export type CatalogScope = AccessTenant | 'systems';
/** `1h`/`4h`: break-glass windows. `14d`/`90d`: the asks people actually make ("two weeks", "a quarter"). */
export const DURATIONS = ['1h', '4h', '8h', '24h', '7d', '14d', '30d', '90d', 'standing'] as const;
/** A system resource's facts: what it is, how deep the access goes, where, and whose it is. */
export interface ResourceFacts {
  system: string;
  level: 'read' | 'write' | 'admin';
  environment: 'production' | 'staging';
  owningTeam: string;
}
export type AccessDuration = typeof DURATIONS[number];
export const REQUEST_STATUSES = ['draft', 'submitted', 'pending', 'approved', 'provisioned', 'active',
  'expired', 'revoked', 'rejected', 'withdrawn',
  // Ledger AC-3: an active grant whose term a renewal took over; the access stays, the renewal carries the new end.
  'renewed',
  // Ledger AC-2 (PA-22): a blocking policy stopped it at submit; an access admin overrides (it goes on to its approvers) or rejects it.
  'blocked'] as const;
export type RequestStatus = typeof REQUEST_STATUSES[number];
export type StepKind = 'manager' | 'steward' | 'access-admin';
export type StepStatus = 'waiting' | 'current' | 'approved' | 'rejected' | 'info-requested' | 'skipped';
/**
 * `budget-owner`: the orgiq budget owner — `org-leader`, the holder of ManageBudgets (budget visibility, 2026-10-13).
 * `budget-holder` (2026-10-28): the initiative's budget holder — whoever last set its allocation
 * (`initiative_budgets.updated_by`) when they can decide in Access, else the org-leaders (lib/access/chain.ts).
 */
export type StewardRule = 'tenant-steward' | 'initiative-owner' | 'budget-owner' | 'budget-holder' | 'resource-owner';
export type AccessSeverity = 'warn' | 'block';
export type SodVerdict = 'clear' | 'warn' | 'block';
export type Decision = 'approve' | 'reject' | 'info';
export type AccessEventKind = 'submitted' | 'step-approved' | 'step-rejected' | 'info-requested' | 'withdrawn'
  | 'approved' | 'provisioned' | 'expired' | 'revoked' | 'sod-override' | 'sod-blocked' | 'policy-updated'
  // Escalation timers and delegation (2026-10-14).
  | 'escalated' | 'delegated' | 'delegation-ended'
  // Configuration and review acts (ledger AC-1): every act that changes what someone may do leaves a row.
  | 'catalog-updated' | 'catalog-change-proposed' | 'catalog-change-approved' | 'catalog-change-rejected'
  | 'review-opened' | 'review-kept' | 'review-closed'
  // Ledger AC-3: the grant's term was handed to an approved renewal.
  | 'renewed'
  // Ledger AC-4: the requester answered a request for information; the step went back to its approver.
  | 'info-answered'
  // Ledger AC-2 (PA-9): an access admin added an item to the catalog, retired one or restored it.
  | 'catalog-added' | 'catalog-retired' | 'catalog-restored'
  // Break-glass access, decision rules and review campaigns at scale (lane access, 8 December).
  | 'break-glass' | 'break-glass-reviewed' | 'auto-approved' | 'rule-added' | 'rule-updated' | 'review-delegated';
/** A request asks for access (`grant`) or, from an access review, takes it away (`revocation`, lane A2). */
export type RequestKind = 'grant' | 'revocation';
export type ReviewStatus = 'open' | 'closed';
export type ReviewDecision = 'keep' | 'revoke';

/** `title` is the policy's own name, so a page prints "Write and approve a pipeline", never `sod-002`. */
/** `noOverride` (ledger AC-2): the policy allows no exception, so a request it blocks is refused at submit, never filed as blocked. */
export interface SodConflict { policyId: string; title: string; reason: string; severity: AccessSeverity; noOverride?: true }

export interface CatalogItem {
  id: string;
  kind: AccessKind;
  tenant: CatalogScope;
  role?: string;
  projectId?: string;
  /** `resource` items only: the system, level, environment and owning team, and the owner who stewards it. */
  resource?: ResourceFacts & { owner: Person | null };
  title: string;
  description: string;
  sensitive: boolean;
  defaultDuration: AccessDuration;
  stewardRule: StewardRule;
  heldByActor: boolean;
  sodConflicts: SodConflict[];
}

export interface Person { id: string; displayName: string; personId?: string | null }

/**
 * The forecast a sprint-envelope request was filed against (2026-10-28): the
 * work item the SME was about to dispatch, the model, and the p25/p75 cost the
 * dispatch drawer showed. Stored whole on the request (`access_requests.forecast`)
 * so the approver sees what the requester saw; null on every other kind.
 */
export interface EnvelopeForecast {
  workItemId: string | null;
  model: string | null;
  costUsdP25: number | null;
  costUsdP75: number | null;
}

/** A person who may decide a step now; `onBehalfOf` when only a delegation makes them eligible (2026-10-14). */
export interface EligiblePerson extends Person { onBehalfOf?: Person | null }

/** How far a step has escalated: 0 its own deciders, 1 + the next tier, 2 + the tier after (lib/access/chain.ts). */
export type EscalationLevel = 0 | 1 | 2;

export interface RequestStep {
  step: number;
  kind: StepKind;
  status: StepStatus;
  decidedBy?: Person | null;
  decidedAt?: string | null;
  comment?: string | null;
  /** Ledger AC-4: the last question asked on this step (request for information) and its answer, once given. */
  question?: string | null; askedBy?: Person | null;
  answer?: string | null; answeredBy?: Person | null; answeredAt?: string | null;
  /** Who may decide it NOW, resolved live (never stored): shown, not trusted. */
  eligible: EligiblePerson[];
  /** Why `eligible` is not the step's own candidates (an escalation), else null. Open requests only. */
  escalated: string | null;
  /** When it became the step awaiting a decision (the escalation clock), else null. */
  currentSince: string | null;
  /** Timer escalations so far (lib/access-escalation.ts) and when the last one happened. */
  escalationLevel: EscalationLevel;
  escalatedAt: string | null;
  /** When it escalates next if still undecided (current steps below the top tier), else null. */
  escalatesAt: string | null;
  /** The approver a delegate decided it for, else null. */
  decidedOnBehalfOf: Person | null;
}

export interface AccessRequest {
  id: string;
  /** `revocation`: a pre-approved request an access review created to take a standing grant away (A10). */
  kind: RequestKind;
  /** The review campaign a revocation came from, else null. */
  reviewId: string | null;
  requester: Person;
  beneficiary: Person;
  item: CatalogItem;
  justification: string;
  duration: AccessDuration;
  /** `sprint-envelope` only: the dollars asked for (becomes `budget_grants.allocated_usd` when provisioned); null otherwise. */
  requestedUsd: number | null;
  /** `sprint-envelope` only: the dispatch forecast the request was filed against; null otherwise. */
  forecast: EnvelopeForecast | null;
  status: RequestStatus;
  steps: RequestStep[];
  submittedAt: string;
  decidedAt?: string | null;
  provisionedAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  /**
   * Ledger AC-3. `expiresInMs`: how long a live time-bound grant has left by the
   * server's clock (the mock's Access clock may run ahead), else null.
   * `renewsRequestId`: the grant this request renews. `renewal`: for a live
   * time-bound grant, when its renewal window opens and the renewal that is
   * open or done, if any.
   */
  expiresInMs?: number | null;
  /** The server's clock when this was read, so a page can say how long ago something happened by the same clock. */
  asOf?: string;
  renewsRequestId?: string | null;
  /** Ledger AC-2 (PA-23): the entry role this request also grants, so the beneficiary can enter the item's workspace. */
  entryRole?: { tenant: string; role: string; title: string } | null;
  renewal?: { opensAt: string; requestId: string | null } | null;
  sod: { verdict: SodVerdict; conflicts: SodConflict[]; overriddenBy?: Person | null; overrideReason?: string | null };
  /** Break-glass access (lane access): granted at once for a short window, reviewed by an approver afterwards. */
  breakGlass?: { reason: string; reviewedBy: Person | null; reviewedAt: string | null; outcome: 'upheld' | 'revoked' | null } | null;
  /** The decision rule that approved it without a person, else null. */
  autoApprovedBy?: { ruleId: string; title: string } | null;
  /** When the grant was last used (the system's own access log; seeded on the mock), else null. */
  lastUsedAt?: string | null;
  /** Where it is, in one plain sentence: who it waits on now and since when, or how it ended. */
  whereItIs?: string;
  can: {
    decide: boolean; withdraw: boolean; viewAudit: boolean;
    /** ProvisionAccess on an active grant request (lane A2 manual revoke). */
    revoke: boolean;
    /** ManageAccessPolicy on a request whose live SoD verdict is block and not yet overridden (A7). */
    overrideSod: boolean;
    /** A party (or an access admin) on a live time-bound grant inside its renewal window with no renewal open (ledger AC-3). */
    renew?: boolean;
  };
  thread: string;
}

/** An access review campaign. */
export interface AccessReview {
  id: string;
  tenant: AccessTenant;
  title: string;
  status: ReviewStatus;
  owner: Person | null;
  openedAt: string;
  /** The campaign's deadline, else null. */
  closesAt: string | null;
  closedAt: string | null;
  /** Counted from the campaign's item rows at request time: the totals are the campaign's, whoever reads them. */
  progress: { total: number; decided: number; kept: number; revoked: number };
  can: { decide: boolean };
}

/** One standing grant under review: a (user, role) pair in the campaign's tenant. */
export interface AccessReviewItem {
  id: string;
  reviewId: string;
  user: Person;
  tenant: AccessTenant;
  role: string;
  decision: ReviewDecision | null;
  decidedBy: Person | null;
  decidedAt: string | null;
  comment: string | null;
  /** The pre-approved revocation request a `revoke` created. */
  revocationRequestId: string | null;
  /** Ledger AC-4: revoking it would leave the person no role anywhere (they could not sign in). */
  lastRole?: boolean;
  can: { decide: boolean };
}

export interface AccessPolicy {
  id: string; title: string; reason: string; severity: AccessSeverity;
  left: { tenant: string; role: string }; right: { tenant: string; role: string };
  /** Ledger AC-2: false when a request this policy blocks is refused outright and no admin can override it. */
  overridable: boolean;
  updatedAt: string; updatedBy?: Person | null;
}

export interface AccessEvent {
  /** requestId is null for an event about a policy (`policy-updated`, which names `policyId`) or a delegation (`delegationId`). */
  id: string; at: string; requestId: string | null; policyId: string | null; delegationId: string | null; actor: Person | null;
  /** The catalog item a `catalog-*` event changed, and the campaign a `review-*` event is about (ledger AC-1), else null. */
  catalogItemId?: string | null; reviewId?: string | null;
  kind: AccessEventKind;
  before?: string | null; after?: string | null; reason?: string | null;
  /** What the event is about, in words: the item and its beneficiary, the policy's title, or the delegation's parties. */
  subject?: string | null;
  /** Whose access the event is about (ledger AC-6): a request's beneficiary, a delegation's delegate; null for a policy, catalog or campaign event. */
  person?: Person | null;
}

/** A directory user as the resolver needs it: current grants and the org-graph link. */
export interface DirectoryUser {
  id: string;
  displayName: string;
  personId: string | null;
  grants: Record<string, string[]>;
}

/**
 * The live directory a decision is resolved against (decision A4): the app
 * users with their CURRENT grants, `people.manager_id`, and each initiative's
 * owner and contributors (`projects.owner_id` / `project_contributions`).
 * Built fresh per request by providers/access.ts; never cached on a request.
 */
export interface AccessDirectory {
  users: readonly DirectoryUser[];
  /** people.manager_id of `personId`, or null. */
  managerOf(personId: string | null | undefined): string | null;
  /** The team a person works in (Access's people rows), or null. Absent = unknown. */
  teamOf?(personId: string | null | undefined): string | null;
  /** The initiative's owner person and every contributing person, or null when unknown. */
  initiative(projectId: string): { ownerPersonId: string | null; memberPersonIds: readonly string[] } | null;
  /** Delegations in force now (window open, not ended), resolved when the directory is built. Absent = none. */
  activeDelegations?: ReadonlyArray<{ id: string; delegatorId: string; delegateId: string }>;
  /**
   * Sprint envelopes (2026-10-28): the people holding an ACTIVE budget grant on the
   * initiative (its sprint `active`, or sprint-less), the same rule lib/bot-runner.ts
   * dispatches on — "already holds" for a `sprint-envelope` item. Absent = nobody.
   */
  envelopeHolders?(projectId: string): readonly string[];
  /**
   * The app user who last set the initiative's allocation (`initiative_budgets.updated_by`),
   * the `budget-holder` steward's first candidate. Absent or null = unknown.
   */
  budgetHolderOf?(projectId: string): string | null;
}

/** A delegation of one approver's decisions to another for a window (2026-10-14). */
export interface AccessDelegation {
  id: string;                        // 'dlg-0001'
  delegator: Person;
  delegate: Person;
  startsAt: string;
  endsAt: string;
  reason: string;
  createdAt: string;
  endedAt: string | null;
  endedBy: Person | null;
  /** 'scheduled' (starts later), 'active' (in force now), 'ended' (window passed or ended early). */
  state: 'scheduled' | 'active' | 'ended';
  can: { end: boolean };
}

/** The thread every request carries (decision A8; A1 admits it on the gateway). */
export const requestThread = (id: string): string => `access:req:${id}`;

/**
 * `POST /api/access/requests/preview` (the request page's summary): what
 * filing would produce, computed by the same checks as the submit and written
 * nowhere. `item` carries the ACTOR's `heldByActor`/`sodConflicts` (the
 * catalog's view); `sod` is evaluated against the BENEFICIARY's current grants.
 */
export interface AccessRequestPreview {
  item: CatalogItem;
  beneficiary: Person;
  /** The chain planChain would write, each step's eligible deciders resolved live now. */
  steps: Array<{ step: number; kind: StepKind; eligible: EligiblePerson[]; escalated: string | null }>;
  sod: { verdict: SodVerdict; conflicts: SodConflict[] };
  /** The body's duration, else the item's default. */
  duration: AccessDuration;
  /** When the grant would end were it provisioned now; null for standing. */
  expiresIfProvisionedNow: string | null;
  /** The refusal the submit would answer now (already held, a duplicate open request, an SoD block), else null. */
  refusal: null | { status: 400 | 403 | 409; error: string; requestId?: string; needsEntry?: EntryNeed };
}

/** Ledger AC-2 (PA-23): the entry role a request must add before its item is usable. */
export interface EntryNeed { tenant: string; role: string; title: string }

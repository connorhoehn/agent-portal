// Verified Permissions enforcement middleware. One IsAuthorized call per
// (user, tenant, role, action, resource attributes) is cached for 60 seconds — Cedar policies aren't
// expected to change per-request, and AVP charges per evaluation.
//
// The principal sent to Cedar is the *user* (entityId = session.sub) carrying
// role + tenant as attributes. Policies may also name a specific principal,
// so decisions must never be shared between users who happen to hold a role.

import type { Request, Response, NextFunction } from 'express';
import {
  VerifiedPermissionsClient,
  IsAuthorizedCommand,
  type AttributeValue,
  type EntityItem,
} from '@aws-sdk/client-verifiedpermissions';
import { config } from '../config.js';
import { alertAdminCrossTenant, eventFromSession, logAuthz } from './audit.js';
import {
  demoSession, demoFallbackAllowed, ssoAvailable, ADMIN_ROLE, DEFAULT_ROLE,
  type Tenant, type Role, type Session,
} from './session.js';
import { invalidateAll } from './gateway/authority-invalidation.js';
import { insecureDevMode } from './insecure-dev-mode.js';
import { strictLocalMode } from './strict-local.js';

const NAMESPACE = 'OrgIQ';
const RESOURCE_ID = 'app';

/**
 * Every Cedar action the UI gates on — the union of all requireAction() /
 * readForRolesElseAction() / isAllowed() action ids across the middleware
 * routes. GET /api/session/capabilities evaluates each of these for the
 * current session so the portal can hide/disable controls the server would
 * 403 anyway. Keep in sync when adding a new requireAction() guard.
 */
export const CAPABILITY_ACTIONS = [
  'Search',              // agents.ts — agent invoke
  'ViewOrgChart',        // index.ts — /api/graph
  'ViewLeaderboard',     // index.ts — /api/scores
  'ViewObservability',   // index.ts — observability surfaces
  'ViewIdentityAdmin',   // identity.ts — admin identity read
  'ManageUsers',         // identity.ts — tenants/users/grants
  'EditPolicy',          // identity.ts — Cedar policy CRUD
  'EditSchema',          // identity.ts — Cedar schema
  'EditGuardrail',       // capabilities.ts — guardrail config
  'ManageDevbox',        // box lifecycle, codebases, work queue, capabilities, session bundles (index.ts, work.ts, bots.ts, capabilities.ts)
  // The lab's drive, split out of ManageDevbox the way DE-42 split the agent-code
  // authorities: start, rename, stop and remove a computer (devbox.ts POST /sessions,
  // POST + PATCH + DELETE /boxes, DELETE /:sid; the /api/devbox mount asks it through
  // devboxWriteAction). Held by sme, hr-admin and org-leader: a leader who dispatches
  // runs can drive a lab computer by hand without the lab's configuration authority
  // (codebases, capability writes and session bundles stay ManageDevbox).
  'OperateDevbox',
  'InviteMeetingAssistant', // meeting-assistant/routes.ts POST /api/calls/:callId/assistant/invite (every orgiq and social role that may join a call, and the interviews interviewer, whom the interview's Milo policy narrows to the lead; admin overrides)
  'CreateInitiative',    // projects.ts POST /api/graph/projects — start an initiative by hand (org-leader and program-owner; admin overrides)
  // The agent-code authorities split out of ManageDevbox (DE-42). Conditioned
  // on `onInitiative` / `ownsBox` for sme, so session.ts probes them with a
  // representative resource (CAPABILITY_PROBE_ATTRS).
  'OpenDevboxShell',     // devbox.ts — POST /:sid/command, /:sid/shell-url
  'RunDevboxTask',       // devbox.ts /:sid/task, agent-projects /:id/runs, sdlc /address + /rereview, devbox agent invoke
  'DecideAgentChange',   // sdlc.ts — POST /changes/:id/decide (author refused, DE-43)
  'DeliverAgentChange',  // sdlc.ts — POST /changes/:id/deliver
  'ManageSdlcPolicies',  // sdlc.ts — policy writes, policy sets, loosening approvals (org-leader + admin, §9 item 8b)
  'ManageBots',          // bots.ts — create/edit standing missions (sme, program-owner, leaders)
  'DispatchAgentRun',    // projects.ts, bots.ts
  'ManageIngest',        // index.ts — ingest + connections
  'ManageKB',            // index.ts kb-registry, knowledge-base.ts
  'ManageCanary',        // canary.ts, canary-library.ts, evaluations.ts, prompt-history.ts
  'LabelFeedback',       // quality.ts
  'ApproveTransaction',  // approvals.ts
  'Masquerade',          // session.ts
  'ManageBudgets',       // budgets.ts — initiative allocations (program management; program-owner only on initiatives they own)
  'ViewWorkItems',       // work-items.ts — comment on a work item of an initiative you are on (§9 item 8d)
  'ManageSprints',       // sprints.ts — create sprints, move work between them (org-leader + sme)
  'EnterEnvironment',    // environments.ts — reach a deployed environment from a devbox
  'ManageEnvironments',  // environments.ts — describe/edit/remove an environment
  'ConnectLocalCompute', // local-compute.ts — pair/manage your own machine as a fleet node
  'ReviewRunbook',       // runbooks.ts — decide runbook proposals (route scopes to owner / initiative SME; org-leader + admin override)
  'DecideDecision',      // decisions.ts — resolve / reject a waiting decision (route scopes to the decider or the initiative's owner; org-leader + admin override), G54
  'RaiseDecision',       // decisions.ts POST / — raise a waiting decision on an initiative you are on (the owner decides it); recording one already decided also needs DecideDecision
  'ViewSessionBrief',    // session-briefs.ts — read the brief a run was given, preview a work item's brief
  'VoiceNavigate',       // voice.ts — mint a voice navigator session (orgiq + social roles, docs/voice-navigator-spec.md §6)
  // Assessment tenant — routes/assessment.ts. Missing from this list, every
  // assessment control hid for every role: the portal's can() read undefined
  // for actions the server never evaluated.
  'ViewAssessment',         // reads: teams, dimensions, runs, knowledge, rollup
  'ScoreAssessment',        // intake, scores apply, feedback resolve/dismiss
  'ApproveException',       // N/A exception approve/deny — lead-assessor and up
  'PublishReport',          // publish a team/program report — lead-assessor and up
  'ManageTeamLifecycle',    // archive/restore a team, reset its assessment — lead-assessor and up (AT-3)
  'ManageSubmissions',      // Forms envelope parse/commit/clear
  'RunAssessmentAgent',     // POST /runs — launch/stop the scorer and drafter
  'ManageKnowledge',        // knowledge doc PUT/restore
  'ManageAssessmentConfig', // motions + target level — program-lead only
  // Social tenant — routes/social.ts, seeds/roles/social/*.cedar.
  'ViewSocial',             // reads: every /api/social surface
  'PostMessage',            // post in a channel or DM
  'StartCall',              // start or join a call / room
  'ManageChannels',         // create, archive, moderate channels — moderator and up
  'ManageTeams',            // curate teams — moderator and up
  'ManageRecordings',       // share, retain, delete recordings — moderator and up
  'ManageSocialConfig',     // tenant configuration — community-admin only
  // Pipelines tenant — routes/pipelines.ts, seeds/roles/pipelines/*.cedar.
  'ViewPipelines',          // reads: runs, steps, artifacts, definitions
  'AuthorDefinition',       // write / version a definition — author only
  'RunPipeline',            // start a run (an author's dry-run included)
  'ApproveStep',            // decide a step waiting on a person — operator and up
  'CancelRun',              // cancel a run — operator and up
  'ManagePipelineConfig',   // tenant configuration — pipeline-admin only
  // Access tenant — routes/access.ts, seeds/roles/access/*.cedar.
  'ViewAccess',             // reads: catalog, requests, policies, audit
  'RequestAccess',          // submit a request (for self; on behalf needs DecideAccess)
  'DecideAccess',           // approve / reject a step — approver and up
  'ManageAccessCatalog',    // edit what can be requested — access-admin only
  'ManageAccessPolicy',     // SoD policies — access-admin only
  'ProvisionAccess',        // manual revoke, SoD override — access-admin only
  // Interviews tenant — routes/interviews.ts, seeds/roles/interviews/*.cedar
  // (docs/interviews-tenant-plan.md, decision 2). Which rows each role reads is
  // a route rule (lib/interviews/scope.ts), not Cedar.
  'ViewInterviews',         // reads: each role within its own scope
  'ManageCandidates',       // openings, candidates, applications — recruiter only
  'AssignInterviews',       // assign and schedule a round — recruiter only
  'ConductInterview',       // accept, prepare, run, score an assigned round — interviewer only
  'DecideCandidate',        // a candidate's next stage — hiring manager only
] as const;

export type CapabilityAction = (typeof CAPABILITY_ACTIONS)[number];

const client = new VerifiedPermissionsClient({ region: config.region });

const cache = new Map<string, { decision: 'ALLOW' | 'DENY'; expiresAt: number }>();
const TTL_MS = 60_000;

/** The slice of a session that authorization decisions depend on. */
export interface PrincipalRef {
  sub: string;
  role: string;
  tenant: string;
  /** Every role the person holds, by tenant (the session's). Read only for seat actions (`SEAT_ACTIONS`). */
  grants?: Readonly<Record<string, readonly string[]>>;
  /** The round this request is about, set only when the person holds a seat on it (lib/interviews/seat.ts). */
  seatedOn?: string;
}

/**
 * Seat actions (ledger row C-7): an action that follows a seat the person holds, not the role they are working
 * in. A hiring manager or recruiter who also holds `interviewer` in the tenant conducts the rounds they are seated
 * on without switching role: when the session's own role is refused, the decision is asked again as the held
 * seat role, the same Cedar policy an interviewer passes. Only this action, only in that tenant, only for a grant
 * the person actually holds, and only on a request about a round they sit on (`seatedOn`, set by
 * lib/interviews/seat.ts): never the other rounds a hiring manager or recruiter reads. Every other action is
 * decided on the session's single role as before.
 */
const SEAT_ACTIONS: Readonly<Record<string, { tenant: string; role: string }>> = {
  ConductInterview: { tenant: 'interviews', role: 'interviewer' },
  // Inviting Milo into the round they lead (lib/interviews/seat.ts markCallLead sets `seatedOn` only for the lead).
  InviteMeetingAssistant: { tenant: 'interviews', role: 'interviewer' },
};

/** The role a seat action is asked again as, or null: the person holds the seat role in the session's tenant and works in another. */
export function seatRoleFor(principal: PrincipalRef, action: string): string | null {
  const seat = SEAT_ACTIONS[action];
  if (!seat || !principal.seatedOn || principal.tenant !== seat.tenant || principal.role === seat.role) return null;
  return (principal.grants?.[seat.tenant] ?? []).includes(seat.role) ? seat.role : null;
}

/** `evaluate`, with a refused seat action asked again as the seat role the person holds (`SEAT_ACTIONS`). */
async function decide(principal: PrincipalRef, action: string, resourceAttrs?: ResourceAttrs): Promise<'ALLOW' | 'DENY'> {
  const first = await evaluate(principal, action, resourceAttrs);
  if (first === 'ALLOW') return first;
  const seatRole = seatRoleFor(principal, action);
  return seatRole ? evaluate({ sub: principal.sub, tenant: principal.tenant, role: seatRole }, action, resourceAttrs) : first;
}

/** Optional resource attributes — used by Cedar `when { resource.amount > N }` policies. */
export interface ResourceAttrs {
  amount?: number;
  /** Environment tier ordering: dev(0) → staging(10) → prod(30). */
  envRank?: number;
  envName?: string;
  envKind?: string;
  envStatus?: string;
  [k: string]: unknown;
}

/**
 * "May this principal reach THIS environment?" — the environments domain's
 * central authorization question, and a design decision worth stating.
 *
 * Cedar here authorizes a SINGLETON: every decision targets
 * OrgIQ::Application::"app", and the principal carries only role + tenant. The
 * two honest ways to express a per-environment answer were:
 *
 *   (a) a real, non-singleton OrgIQ::Environment entity type, one Cedar entity
 *       per row, with policies naming environments (or groups of them); or
 *   (b) the attribute escape hatch already proven by ApproveTransaction, which
 *       conditions on `resource.amount > 10000` — pass the environment's
 *       *properties* on the singleton resource and let policies condition on
 *       them.
 *
 * (b), because the real rule is about environment PROPERTIES, not identities:
 * an SME may reach environments; a member may reach none; nobody reaches a
 * retired one. None of those sentences names an environment. Modelling one
 * entity per row would let Cedar express what no policy actually says, and
 * would mean the entity store has to be kept in sync with a table that humans
 * edit — a second source of truth, and a stale one is a security bug.
 *
 * THE TRADEOFF, stated plainly: this cannot express a per-environment ACL.
 * "Priya may reach the auth prod cluster but not the LLM one" is unsayable
 * here — the grain of the decision is (role, tier, kind, status), not (person,
 * environment). The day that grain is genuinely needed, (a) is the move:
 * declare OrgIQ::Environment in seeds/schema.json, project each row into the
 * entity list, and change `evaluate()` to send the environment as the resource
 * instead of the singleton. Until then (a) buys nothing and costs a sync loop.
 *
 * A second, quieter reason (b) fits: the AVP decision cache keys on
 * user|tenant|role|action|attrs. These attributes are low-cardinality (a handful of
 * tiers and kinds), so caching still works. Passing the environment ID would
 * make every row its own cache entry and every check a fresh billed
 * evaluation — which is also the honest signal that per-ID rules belong in (a),
 * not smuggled through here.
 *
 * Note this decides REACHABILITY only. Actually getting in still requires
 * assuming `access_role_arn`, and IAM decides what that role may do. Two
 * independent gates; neither is sufficient alone.
 */
export function environmentAttrs(env: {
  name: string; kind: string; rank: number; status: string;
}): ResourceAttrs {
  return { envName: env.name, envKind: env.kind, envRank: env.rank, envStatus: env.status };
}

function attrsToAvp(attrs: ResourceAttrs): Record<string, AttributeValue> {
  const out: Record<string, AttributeValue> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = { long: Math.trunc(v) } as AttributeValue;
    } else if (typeof v === 'string') {
      out[k] = { string: v } as AttributeValue;
    } else if (typeof v === 'boolean') {
      out[k] = { boolean: v } as AttributeValue;
    }
  }
  return out;
}

/**
 * The local, no-policy-store decision: does this role hold this action in the
 * seed Cedar policies?
 *
 * Loaded LAZILY and cached. role-registry.ts reads `import.meta.url` at module
 * scope, which ts-jest's CommonJS transform cannot handle — every existing test
 * that touches it mocks it out. A static import here would drag that breakage
 * into every test that imports authz.ts, so the import happens only on the
 * branch that needs it, which no AVP-configured run and no production run
 * reaches.
 *
 * FIDELITY LIMIT, stated rather than hidden: this is a flat role -> action
 * matrix, so Cedar's ATTRIBUTE CONDITIONS are not applied. `ApproveTransaction`
 * gated on `resource.amount > 10000`, or a grant-scoped `DispatchAgentRun`,
 * resolve here on the role grant alone. So local dev can still be more
 * permissive than production for conditioned actions — but only for those,
 * instead of for everything.
 *
 * If the seeds cannot be read we return false (deny) rather than falling back
 * to allow: a dev environment that silently reverts to "everyone is an admin"
 * is exactly the state this replaced, and a visible denial is easier to
 * diagnose than an invisible grant.
 */
let seedMatrix: Map<string, ReadonlySet<string>> | null = null;
let seedMatrixFailed = false;

async function seedPolicyDecision(role: string, action: string): Promise<boolean> {
  if (!seedMatrix && !seedMatrixFailed) {
    try {
      const { roleRegistry } = await import('./role-registry.js');
      seedMatrix = new Map(roleRegistry().map((r) => [r.id, new Set(r.capabilities)]));
    } catch (err) {
      seedMatrixFailed = true;
      // Named explicitly — a bare "failed" with no cause is how the platform's
      // tracing shutdown bug hid itself for weeks.
      console.error(
        '[authz] no policy store AND the Cedar seeds could not be read; denying every action.',
        err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      );
    }
  }
  const granted = seedMatrix?.get(role);
  // `*` is how role-registry records an UNCONSTRAINED permit (admin.cedar has
  // no `action in [...]` list). A plain `has(action)` never matched it, so in
  // open mode admin was denied on every plain requireAction gate while
  // passing the read gates that special-case the role by name — an
  // inconsistency the assessment tenant exposed, since all of its gates are
  // plain. The wildcard means what it says.
  return granted != null && (granted.has(action) || granted.has('*'));
}

async function evaluate(principal: PrincipalRef, action: string, resourceAttrs?: ResourceAttrs): Promise<'ALLOW' | 'DENY'> {
  if (!config.auth.policyStoreId) {
    // No policy store wired up. Anywhere but INSECURE_DEV_MODE that is a
    // misconfiguration (start-up refuses it, lib/runtime-profile.ts), and
    // silently disabling every tenant/role boundary is the worst failure mode.
    if (!insecureDevMode() && !strictLocalMode()) return 'DENY';
    // Under the dev flag, or the strict local profile (lib/strict-local.ts,
    // which has no demo identity), fall back to the SEED POLICIES rather than
    // blanket ALLOW.
    //
    // Blanket ALLOW made every role look like an admin: GET
    // /api/session/capabilities returned all 24 actions true for `member`, the
    // portal rendered every control for everyone, and /api/identity/users
    // answered 200 to a rank-and-file member. Nothing was insecure — production
    // denies — but it made every permission-dependent journey IMPOSSIBLE to
    // exercise or demo locally, and it made the masquerade menu meaningless
    // because every role rendered the same UI.
    //
    // role-registry.ts derives the role -> action matrix from the same .cedar
    // seed files AVP is loaded from, so this is the real policy rather than a
    // second hand-maintained list that could drift from it.
    return (await seedPolicyDecision(principal.role, action)) ? 'ALLOW' : 'DENY';
  }
  // Attribute-bearing checks (e.g. ApproveTransaction when amount > N) cache
  // under a key that includes the attributes (sorted, so ordering can't split
  // entries) — a plain key would collide across different resources, but
  // skipping the cache entirely made every capabilities probe re-hit AVP.
  const hasAttrs = !!resourceAttrs && Object.keys(resourceAttrs).length > 0;
  const key = JSON.stringify([
    principal.sub, principal.tenant, principal.role, action,
    hasAttrs ? Object.fromEntries(Object.entries(resourceAttrs).sort(([a], [b]) => a.localeCompare(b))) : null,
  ]);
  {
    const cached = cache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.decision;
  }

  const entityList: EntityItem[] = [{
    identifier: { entityType: `${NAMESPACE}::User`, entityId: principal.sub },
    attributes: {
      role: { string: principal.role } as AttributeValue,
      tenant: { string: principal.tenant } as AttributeValue,
    },
    parents: [],
  }];
  if (hasAttrs) {
    entityList.push({
      identifier: { entityType: `${NAMESPACE}::Application`, entityId: RESOURCE_ID },
      attributes: attrsToAvp(resourceAttrs!),
      parents: [],
    });
  }

  const out = await client.send(new IsAuthorizedCommand({
    policyStoreId: config.auth.policyStoreId,
    principal: { entityType: `${NAMESPACE}::User`, entityId: principal.sub },
    action: { actionType: `${NAMESPACE}::Action`, actionId: action },
    resource: { entityType: `${NAMESPACE}::Application`, entityId: RESOURCE_ID },
    entities: { entityList },
  }));
  const decision = out.decision === 'ALLOW' ? 'ALLOW' : 'DENY';
  cache.set(key, { decision, expiresAt: Date.now() + TTL_MS });
  return decision;
}

/** The caller's session, or the demo fallback while it's still allowed (no
 * real IdP configured + demo mode). Null means the request is anonymous and a
 * real login exists — guards must 401 with ssoRequired so the client routes
 * through Cognito instead of silently demoting to demo-user. */
export function resolveSession(req: Request): Session | null {
  if (req.sessionInvalid) return null;
  return req.session ?? (demoFallbackAllowed() ? demoSession() : null);
}

/**
 * 401 for a caller the guards cannot name: SESSION_INVALID, which the portal reads as its session gone (signed out, expired,
 * rejected) and recovers from by refreshing it. The one exception is the development mode's demo identity outside its tenant
 * (requireTenant), answered SIGN_IN_REQUIRED, since a refresh only hands back the same demo identity. The audit row names the
 * caller as anonymous, with why.
 */
function denyUnauthenticated(req: Request, res: Response, action: string,
  { code = 'SESSION_INVALID', why }: { code?: 'SESSION_INVALID' | 'SIGN_IN_REQUIRED'; why?: string } = {}): void {
  logAuthz({
    decision: 'DENY', action, sub: 'anonymous', role: '-',
    path: req.path, reason: why ?? (req.sessionInvalid ? 'rejected credential' : 'no session'),
  });
  // ssoRequired only when an IdP actually exists — pointing a client at a
  // sign-in flow that isn't wired up is worse than a plain 401.
  res.status(401).json({ error: 'Unauthenticated', code, ssoRequired: ssoAvailable() });
}

/**
 * Requires a SESSION, not a capability — the floor beneath every Cedar gate.
 *
 * Some surfaces are deliberately readable by every role (the work queue's
 * overview, the agent fleet, session history). "Every role" was implemented as
 * no guard at all, which is not the same thing: with no guard the handler never
 * inspects the session, so an anonymous caller reads it too. In dev the demo
 * fallback disguises that; in production, with SSO on and the fallback off,
 * those routes served real data — conversation transcripts among them — to a
 * request carrying no cookie.
 *
 * Use this wherever the intent is "any signed-in user may look". Use
 * requireAction where a specific authority is needed.
 */
export function requireSession(label = 'Read') {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!resolveSession(req)) { denyUnauthenticated(req, res, label); return; }
    next();
  };
}

/**
 * Returns a middleware that requires Cedar permission for `action`.
 * Action ids match the Cedar schema (Search, ViewSalary, EditGuardrail, ...).
 */
/**
 * Pass when the session holds ANY of the actions. For a router whose
 * routes are owned by different capabilities — identity.ts serves both the
 * hr-admin read surface (ViewIdentityAdmin) and the tenant-scoped user
 * admin that program-lead holds via ManageUsers — a single router-wide
 * `requireAction` silently locks the second group out (review finding 2).
 * The audit line names the action that passed.
 */
export function requireAnyAction(actions: string[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const session = resolveSession(req);
    if (!session) { denyUnauthenticated(req, res, actions[0] ?? 'unknown'); return; }
    try {
      for (const action of actions) {
        if ((await decide(session, action)) === 'ALLOW') {
          logAuthz(eventFromSession(session, action, 'ALLOW', { path: req.path }));
          next();
          return;
        }
      }
      logAuthz(eventFromSession(session, actions.join('|'), 'DENY', { path: req.path }));
      res.status(403).json({ error: 'Forbidden', action: actions.join('|'), role: session.role, tenant: session.tenant });
    } catch (err) {
      logAuthz(eventFromSession(session, actions.join('|'), 'DENY', { path: req.path, reason: `authz-error: ${(err as Error).message}` }));
      res.status(503).json({ error: 'authorization unavailable', action: actions.join('|') });
    }
  };
}

export function requireAction(action: string) {
  return requireActionOr(action, (req, res) => {
    const session = resolveSession(req);
    res.status(403).json({ error: 'Forbidden', action, role: session?.role, tenant: session?.tenant });
  });
}

/**
 * requireAction with the policy DENY answered by `denied` instead of the 403: a tenant whose rule is "not found,
 * never forbidden" (routes/interviews, lib/interviews/gate.ts) passes a not-found. No session, the audit line and
 * the 503 on an authorization failure are requireAction's own.
 */
export function requireActionOr(action: string, denied: (req: Request, res: Response, next: NextFunction) => void) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const session = resolveSession(req);
    if (!session) { denyUnauthenticated(req, res, action); return; }
    try {
      const decision = await decide(session, action);
      logAuthz(eventFromSession(session, action, decision, { path: req.path }));
      if (decision === 'ALLOW') {
        next();
        return;
      }
      denied(req, res, next);
    } catch (err) {
      // Authorization *infrastructure* failure (AVP unreachable, throttled,
      // IAM broken) — not a policy DENY. 503 keeps it distinguishable from
      // both a real 403 and an application 500, and tells clients to retry.
      logAuthz(eventFromSession(session, action, 'DENY', {
        path: req.path,
        reason: `authz-error: ${(err as Error).message}`,
      }));
      res.status(503).json({ error: 'authorization unavailable', action });
    }
  };
}

/**
 * Returns a middleware that requires the session's active tenant to be
 * `tenant`. This is the data-boundary guard: routes serving one tenant's
 * tables reject sessions parked in another tenant. The tenant comes from the
 * signed cookie only — never from a header or query param. The cross-tenant
 * `admin` role passes any tenant guard, and each crossing raises an audit
 * alert (lib/audit.ts alertAdminCrossTenant).
 */
export function requireTenant(tenant: Tenant) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const session = resolveSession(req);
    if (!session) { denyUnauthenticated(req, res, 'TenantScope'); return; }
    if (session.tenant === tenant) {
      next();
      return;
    }
    if (session.role === ADMIN_ROLE) {
      // Break-glass (seeds/roles/admin.cedar): allowed, never silent.
      alertAdminCrossTenant(session, tenant, req.path);
      next();
      return;
    }
    // The development mode's demo identity stands in for "no session". When it does not cover this tenant, the
    // caller is answered as the product answers a caller with no session (401), not as a signed-in member of
    // another tenant (403), so both worlds give a candidate's browser on a staff route the same answer.
    if (req.sessionSource === 'demo') {
      denyUnauthenticated(req, res, 'TenantScope', { code: 'SIGN_IN_REQUIRED', why: `no session (the demo identity does not cover tenant=${tenant})` });
      return;
    }
    logAuthz(eventFromSession(session, 'TenantScope', 'DENY', {
      path: req.path,
      reason: `route requires tenant=${tenant}`,
    }));
    res.status(403).json({ error: 'Forbidden', requiredTenant: tenant, tenant: session.tenant });
  };
}

/** Evaluate a Cedar decision outside middleware (approvals, masquerade, ...). */
export async function isAllowed(principal: PrincipalRef, action: string, resourceAttrs?: ResourceAttrs): Promise<boolean> {
  return (await decide(principal, action, resourceAttrs)) === 'ALLOW';
}

/**
 * Whether the caller's role is granted `action` at all, read from the role
 * seeds with attribute conditions ignored. For a route whose real check needs
 * a resource attribute it can only learn by a lookup (ApproveTransaction needs
 * the approval's amount): refuse a role that can never hold the action before
 * the lookup, then run the attribute-bearing `isAllowed` after it.
 */
export async function roleMayHoldAction(role: string, action: string): Promise<boolean> {
  return seedPolicyDecision(role, action);
}

/**
 * Read-wide, write-narrow gating for a router.
 *
 * A GET is treated as operational visibility and allowed for any of `readRoles`
 * (plus `admin`); every mutating method falls through to `requireAction(action)`.
 * Use where a surface should be *viewable* more broadly than it is *writable* —
 * e.g. the knowledge-base registry, which org-leaders read but only hr-admins
 * change. `admin` always passes, matching requireAction's future bypass.
 *
 * `action` may also be a function of the request, for a router whose writes do
 * not all carry one authority (routes/devbox.ts devboxWriteAction): it names the
 * action to ask for this write, or returns null for a route that carries its
 * own Cedar gate (one that needs the resource's attributes, which a mount-level
 * ask cannot supply). The function is the router's own, so the table of what
 * gates what sits next to the routes it describes, and its test walks them.
 */
export type WriteAction = (req: Request) => string | null;

export function readForRolesElseAction(readRoles: Role[], action: string | WriteAction) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const session = resolveSession(req);
    const role = (session?.role ?? DEFAULT_ROLE) as Role;
    // No session → skip the read fast-path; requireAction below 401s it.
    if (req.method === 'GET' && session && (role === 'admin' || readRoles.includes(role))) {
      next();
      return;
    }
    const asked = typeof action === 'function' ? action(req) : action;
    if (asked === null) {
      // The route gates itself; an unauthenticated caller still meets its gate.
      next();
      return;
    }
    void requireAction(asked)(req, res, next);
  };
}

/**
 * Drop every cached Cedar decision. Call this from mutating routes
 * (CreatePolicy / UpdatePolicy / DeletePolicy / PutSchema) so the next
 * IsAuthorized check reflects the new state.
 */
export function clearAuthzCache(): void {
  cache.clear();
  // A policy edit can flip any decision: the gateway's verdicts go too, here
  // and on every peer (lib/gateway/authority-invalidation.ts).
  invalidateAll('cedar-policy');
}

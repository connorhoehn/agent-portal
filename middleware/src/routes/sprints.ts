// Sprints — /api/sprints
//
// The SME's own surface: "my sprint — my work, my money, my dates". Mounted
// tenant-scoped + session-gated in index.ts; the two scopes are gated here.
//
//   GET /api/sprints?scope=mine   any signed-in orgiq session. Returns only
//                                 sprints the caller stewards, holds a budget
//                                 grant on, or has work assigned in.
//   GET /api/sprints/envelopes    the caller's OWN sprint envelopes and what is
//                                 left of each. Self-scoped, so it takes the
//                                 same tier as scope=mine — see the note above
//                                 the handler for why it is not gated on an
//                                 action.
//   GET /api/sprints?scope=all    the whole org's board. Every row carries the
//                                 sprint's envelope and the initiative's spend
//                                 inside it, which is the same money
//                                 /api/budgets gates — so the wide scope takes
//                                 the same read tier (org-leader / hr-admin,
//                                 else ManageBudgets). An SME asking for it
//                                 gets 403, not a quietly narrowed answer.
//
// `scope` defaults to whichever the caller can have: leaders land on the org
// board, everyone else on their own sprints.

import { Router } from 'express';
import { refuseIfClosed } from '../lib/initiative-manage.js';
import { asyncHandler, ValidationError, NotFoundError } from '../lib/async-handler.js';
import { resolveSession, isAllowed, requireAction } from '../lib/authz.js';
import { type Session } from '../lib/session.js';
import {
  listSprints, SPRINT_STATUSES, createSprint, getSprint, personExists, updateSprint,
  type SprintStatus, type SprintPatch,
} from '../providers/sprints.js';
import { initiativeExists } from '../providers/budgets.js';
import { getWorkItem, updateWorkItem } from '../providers/work-items.js';
import { getUser } from '../providers/identity.js';
import { mineViewer } from '../lib/mine.js';
import { stewardsInitiative } from '../lib/initiative-scope.js';
import { spendLedgerMode } from '../providers/spend-ledger.js';
import { callerPersonId } from '../lib/work-item-edit.js';

/**
 * The SAME resolution the envelope brake uses (decideEnvelope's input), so what
 * this read reports and what a dispatch is refused by cannot be two numbers.
 *
 * Loaded lazily, for the reason written out in lib/initiative-scope.ts: a
 * module-scope import of bot-runner.ts drags config.ts into this router's graph,
 * and config.ts uses `import.meta`, which ts-jest refuses to compile under the
 * CommonJS test config — it turned this router's whole suite into "test suite
 * failed to run". Node caches the module, so the await is a map lookup after
 * the first call.
 */
async function envelopeReader(): Promise<typeof import('../lib/bot-runner.js')['listActiveEnvelopes']> {
  return (await import('../lib/bot-runner.js')).listActiveEnvelopes;
}

export const sprintsRouter: Router = Router();

/** Sprint mutation (create, move work in/out) is a program-execution action —
 *  the release manager or an SME steering a sprint. `ManageSprints` is held by
 *  `sme` and the org-wide roles in Cedar; this gate only names the action, and
 *  `requireInitiativeSteward` below scopes an SME's write to their own
 *  initiatives (the scoping the sme.cedar comment promises). */
const manageSprints = requireAction('ManageSprints');

/** 403 an SME writing to an initiative they neither own nor contribute to. The
 *  message names the rule the sme.cedar comment now enforces at the route. */
async function requireInitiativeSteward(
  session: Session | null,
  initiativeId: string,
  res: { status: (n: number) => { json: (b: unknown) => void } },
): Promise<boolean> {
  if (await stewardsInitiative(session, initiativeId)) return true;
  res.status(403).json({
    error: 'you can only manage sprints on initiatives you own or contribute to',
    initiativeId,
    ...(session?.role ? { role: session.role } : {}),
  });
  return false;
}

/** A calendar date the schema stores as DATE — 'YYYY-MM-DD', nothing looser. */
function isIsoDate(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
}

/** The roles that read the money-bearing org-wide board directly (mirrors the
 *  readForRolesElseAction list on /api/budgets); anyone else needs the Cedar
 *  action. `admin` is cross-tenant and passes every gate. */
const WIDE_READ_ROLES = ['org-leader', 'hr-admin', 'program-owner', 'admin'];

async function canReadWide(role: string | undefined, principal: ReturnType<typeof resolveSession>): Promise<boolean> {
  if (role && WIDE_READ_ROLES.includes(role)) return true;
  if (!principal) return false;
  return isAllowed(principal, 'ManageBudgets');
}

sprintsRouter.get('/', asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  // requireSession on the mount already rejected the anonymous case; this keeps
  // the handler honest if it is ever mounted differently.
  if (!session) { res.status(401).json({ error: 'Unauthenticated' }); return; }

  const status = String(req.query['status'] ?? '').trim();
  if (status && !SPRINT_STATUSES.includes(status as never)) {
    throw new ValidationError(`status must be one of: ${SPRINT_STATUSES.join(', ')}`);
  }
  const orgProjectId = String(req.query['initiative'] ?? '').trim();
  const rawLimit = parseInt(String(req.query['limit'] ?? '100'), 10);
  const limit = Number.isNaN(rawLimit) ? 100 : rawLimit;

  const wide = await canReadWide(session.role, session);
  const requested = String(req.query['scope'] ?? '').trim();
  if (requested && requested !== 'mine' && requested !== 'all') {
    throw new ValidationError("scope must be 'mine' or 'all'");
  }
  const scope = requested || (wide ? 'all' : 'mine');
  if (scope === 'all' && !wide) {
    res.status(403).json({ error: 'Forbidden', action: 'ManageBudgets', scope: 'all', role: session.role });
    return;
  }

  // The org graph keys work and stewardship on people.id, the session on
  // app_users.id — "my sprints" only exists for an account linked to a person.
  // An unlinked account (the platform operator, the HR admin) gets an explicit
  // null rather than an empty list that reads as "you have no sprints".
  const { personId } = await mineViewer(session);

  const sprints = await listSprints({
    personId,
    mineOnly: scope === 'mine',
    ...(status ? { status } : {}),
    ...(orgProjectId ? { orgProjectId } : {}),
    limit,
  });

  // manage (ledger W-4, WP-7): whether this caller may edit, start and complete
  // each sprint — the same two gates PATCH /:id applies, so the page shows
  // exactly the controls the server will take. One steward check per initiative.
  const mayManage = await isAllowed(session, 'ManageSprints');
  const stewardOf = new Map<string, boolean>();
  for (const row of sprints) {
    if (!mayManage || stewardOf.has(row.orgProjectId)) continue;
    stewardOf.set(row.orgProjectId, await stewardsInitiative(session, row.orgProjectId));
  }
  res.json({
    scope, personId, canSeeAll: wide,
    sprints: sprints.map((row) => ({ ...row, manage: { edit: mayManage && stewardOf.get(row.orgProjectId) === true } })),
  });
}));

// ─── My sprint envelopes ─────────────────────────────────────────────────────
//
//   GET /api/sprints/envelopes
//   → 200 { personId, attributionAvailable, envelopes: [...] }
//
// The read behind the third dispatch brake. `decideEnvelope` (lib/bot-runner.ts)
// can 409 an SME for overrunning a sprint envelope, and until now there was
// nowhere to look up that envelope first: the grants table lives on
// /admin/budgets behind ManageBudgets — the roles that ALLOCATE money — and
// what it reports is `initiativeSpendInWindowUsd`, the INITIATIVE's spend in
// the window, which is deliberately not anyone's burn. The number the brake
// judges you on is a different one (the runs recorded against your own
// subject), so reading the grants table would have told you the wrong thing
// even if you could reach it.
//
// ── Gating ───────────────────────────────────────────────────────────────────
// No Cedar action. This is strictly self-scoped: it resolves the caller's
// session subject to a person and returns only grants naming that person, so
// there is nothing here the caller is not already entitled to know about their
// own money. That puts it in the same tier as `GET /api/sprints?scope=mine`,
// which the mount's `requireSession('ViewSprints')` floor already covers.
// `requireInitiativeSteward` is the WRITE scoping on this router and does not
// apply: it answers "may you steer this initiative", not "how much is left of
// your own envelope". Inventing an action would also have had to be added to
// CAPABILITY_ACTIONS in lib/authz.ts or every role's portal `can()` would read
// `undefined` and hide the control — a cost with no authorization benefit,
// since a self-scoped read has no wider variant to gate.
//
// ── Unknown burn stays unknown ───────────────────────────────────────────────
// `bot_runs.dispatched_by` (schema/agent_run_attribution_schema.sql) is what a
// burn is summed from. On a cluster that predates that migration the sum is
// meaningless, so `spentUsd`/`remainingUsd` are NULL and `attributionAvailable`
// is false — never 0, which a client would read as a full envelope. Same
// posture decideEnvelope takes when it refuses to judge a burn it cannot see.

interface EnvelopeReadRow {
  grantId: string;
  orgProjectId: string;
  orgProjectName: string | null;
  sprintId: string | null;
  sprintName: string | null;
  sprintStatus: string | null;
  startsOn: string | null;
  endsOn: string | null;
  allocatedUsd: number;
  /** Runs recorded as dispatched by THIS caller in the envelope's window.
   *  Null when attribution is unavailable — unknown, not zero. */
  spentUsd: number | null;
  remainingUsd: number | null;
  attributionAvailable: boolean;
}

/** Said wherever a burn appears, so a small number is never read as "this SME
 *  has hardly spent". Mirrors ATTRIBUTION_NOTE in lib/bot-runner.ts. */
const ATTRIBUTED_NOTE = 'counts only runs recorded as dispatched by you';
/** The ledger reader's version (the default since P-13): box tasks and chats
 *  booked to you count too. */
const LEDGER_ATTRIBUTED_NOTE = 'counts only spend recorded as yours on the initiative, box tasks and chats included';
const UNKNOWN_NOTE =
  'this cluster does not record who dispatched a run, so the burn against this envelope is unknown, not zero';

sprintsRouter.get('/envelopes', asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  if (!session) { res.status(401).json({ error: 'Unauthenticated' }); return; }

  const listActiveEnvelopes = await envelopeReader();
  const envelopes = await listActiveEnvelopes(session.sub);
  // Null = the caller could not be resolved to an SME (no linked person, or the
  // grants read failed). That is not "you have no envelopes" — say so rather
  // than render an empty list that reads as $0 of everything.
  if (envelopes === null) {
    const { personId } = await mineViewer(session);
    res.json({
      personId,
      resolved: false,
      reason: personId
        ? 'your sprint envelopes could not be read just now'
        : 'this account is not linked to a person in the org graph, so it holds no sprint envelopes',
      attributionAvailable: null,
      envelopes: [],
    });
    return;
  }

  const rows: EnvelopeReadRow[] = envelopes.map((e) => ({
    grantId: e.grantId,
    orgProjectId: e.orgProjectId,
    orgProjectName: e.orgProjectName,
    sprintId: e.sprintId,
    sprintName: e.sprintName ?? null,
    sprintStatus: e.sprintStatus,
    startsOn: e.startsOn,
    endsOn: e.endsOn,
    allocatedUsd: e.allocatedUsd,
    spentUsd: e.attributionAvailable ? e.attributedSpentUsd : null,
    // Floored at zero the same way decideEnvelope reads it: an overrun envelope
    // has nothing left, not negative money.
    remainingUsd: e.attributionAvailable
      ? Math.round(Math.max(0, e.allocatedUsd - e.attributedSpentUsd) * 100) / 100
      : null,
    attributionAvailable: e.attributionAvailable,
  }));

  // One envelope with no attribution poisons the whole answer's burn, so report
  // the weakest row rather than a per-page true that some rows contradict.
  const attributionAvailable = rows.every((r) => r.attributionAvailable);
  res.json({
    personId: envelopes[0]?.granteePersonId ?? (await mineViewer(session)).personId,
    resolved: true,
    attributionAvailable,
    note: attributionAvailable ? (spendLedgerMode() === 'ledger' ? LEDGER_ATTRIBUTED_NOTE : ATTRIBUTED_NOTE) : UNKNOWN_NOTE,
    envelopes: rows,
  });
}));

// ─── Create a sprint ──────────────────────────────────────────────────────────
//
//   POST /api/sprints
//     { initiativeId, name, startsOn, endsOn, stewardPersonId?, goal?, status? }
//   → 201 { sprint }   (the full board row shape, rollups zeroed)
//
// ManageSprints. The release manager or a steering SME opens a new iteration on
// an initiative. Dates are DATE-typed in the schema (ends_on > starts_on), so we
// reject anything but ordered ISO dates before the write.

sprintsRouter.post('/', manageSprints, asyncHandler(async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const initiativeId = String(body['initiativeId'] ?? '').trim();
  const name = String(body['name'] ?? '').trim();
  const startsOn = body['startsOn'];
  const endsOn = body['endsOn'];
  const stewardPersonId = body['stewardPersonId'] != null ? String(body['stewardPersonId']).trim() : null;
  const goal = body['goal'] != null ? String(body['goal']) : null;

  if (!initiativeId) throw new ValidationError('initiativeId is required');
  if (!name) throw new ValidationError('name is required');
  if (!isIsoDate(startsOn) || !isIsoDate(endsOn)) {
    throw new ValidationError('startsOn and endsOn must be calendar dates (YYYY-MM-DD)');
  }
  if (Date.parse(endsOn) <= Date.parse(startsOn)) {
    throw new ValidationError('endsOn must be after startsOn');
  }
  let status: SprintStatus | undefined;
  if (body['status'] != null) {
    const raw = String(body['status']);
    if (!SPRINT_STATUSES.includes(raw as SprintStatus)) {
      throw new ValidationError(`status must be one of: ${SPRINT_STATUSES.join(', ')}`);
    }
    status = raw as SprintStatus;
  }

  if (!await initiativeExists(initiativeId)) throw new NotFoundError('No such initiative');

  // Scope the write: an SME opens sprints only on initiatives they own or
  // contribute to. Org-wide roles bypass. After existence (so a bad id is a 404,
  // not a 403), before the steward lookup and the write.
  if (!await requireInitiativeSteward(resolveSession(req), initiativeId, res)) return;
  if (!await refuseIfClosed(res, initiativeId)) return;

  if (stewardPersonId && !await personExists(stewardPersonId)) {
    throw new NotFoundError('No such steward');
  }

  const sprint = await createSprint({
    orgProjectId: initiativeId,
    name,
    startsOn,
    endsOn,
    stewardPersonId,
    goal,
    ...(status ? { status } : {}),
  });
  // Content-free live hint for the activity graph (lib/work-graph/live.ts); lazy so this router's tests do not load the bots provider.
  void import('../lib/work-graph/live.js').then(m => m.notifyWorkGraphChanged(initiativeId, 'sprint')).catch(() => undefined);
  res.status(201).json({ sprint });
}));

// ─── Move a work item into / out of a sprint ──────────────────────────────────
//
//   PATCH  /api/sprints/:sprintId/items          { workItemId }   → adds
//   DELETE /api/sprints/:sprintId/items/:itemId                   → removes
//
// ManageSprints. A sprint scopes work for one initiative, so an item can only be
// pulled into a sprint on the SAME initiative — moving p-auth work into a
// p-observability sprint would put it under the wrong envelope and steward.

sprintsRouter.patch('/:sprintId/items', manageSprints, asyncHandler(async (req, res) => {
  const sprintId = String(req.params['sprintId'] ?? '').trim();
  const workItemId = String((req.body as { workItemId?: unknown })?.workItemId ?? '').trim();
  if (!workItemId) throw new ValidationError('workItemId is required');

  const sprint = await getSprint(sprintId);
  if (!sprint) throw new NotFoundError('No such sprint');
  // The target initiative is the sprint's own — scope the move to an SME who
  // owns or contributes to it (org-wide roles bypass).
  if (!await requireInitiativeSteward(resolveSession(req), sprint.orgProjectId, res)) return;
  // A sprint that has ended takes no more work: its burn-down and review are closed.
  if (sprint.status === 'done') {
    res.status(409).json({ error: `Sprint "${sprint.name}" has ended; put the item in the active sprint or a planned one.` });
    return;
  }
  const item = await getWorkItem(workItemId);
  if (!item) throw new NotFoundError('No such work item');
  if (item.projectId !== sprint.orgProjectId) {
    throw new ValidationError(
      'a work item can only join a sprint on its own initiative — ' +
      `item is on ${item.projectId}, sprint is on ${sprint.orgProjectId}`,
    );
  }

  const updated = await updateWorkItem(workItemId, { sprintId });
  if (!updated) throw new NotFoundError('No such work item');
  // Content-free live hint for the activity graph (lib/work-graph/live.ts); lazy so this router's tests do not load the bots provider.
  void import('../lib/work-graph/live.js').then(m => m.notifyWorkGraphChanged(sprint.orgProjectId, 'sprint')).catch(() => undefined);
  res.json({ workItem: updated });
}));

sprintsRouter.delete('/:sprintId/items/:itemId', manageSprints, asyncHandler(async (req, res) => {
  const sprintId = String(req.params['sprintId'] ?? '').trim();
  const workItemId = String(req.params['itemId'] ?? '').trim();

  const sprint = await getSprint(sprintId);
  if (!sprint) throw new NotFoundError('No such sprint');
  // Scope the removal to the sprint's own initiative (org-wide roles bypass).
  if (!await requireInitiativeSteward(resolveSession(req), sprint.orgProjectId, res)) return;
  const item = await getWorkItem(workItemId);
  if (!item) throw new NotFoundError('No such work item');
  // Removing an item that isn't in this sprint is a 404 on the membership, not a
  // silent success — the caller's model of the board is wrong.
  if (item.sprintId !== sprintId) throw new NotFoundError('work item is not in this sprint');

  const updated = await updateWorkItem(workItemId, { sprintId: null });
  if (!updated) throw new NotFoundError('No such work item');
  // Content-free live hint for the activity graph (lib/work-graph/live.ts); lazy so this router's tests do not load the bots provider.
  void import('../lib/work-graph/live.js').then(m => m.notifyWorkGraphChanged(sprint.orgProjectId, 'sprint')).catch(() => undefined);
  res.json({ workItem: updated });
}));

// ─── Manage a sprint (ledger W-4, audit WP-7) ─────────────────────────────────
//
//   PATCH /api/sprints/:id
//     { name?, goal?, startsOn?, endsOn?, status?: 'active' | 'completed' }
//   → 200 { sprint, movedToBacklog?, message }
//
// The create route's gate: ManageSprints plus the initiative's own people.
// Starting needs the initiative open and no other active sprint on it;
// completing moves the unfinished items back to the backlog and says how many.
// The provider records each change in the initiative's history.

const SPRINT_NAME_MAX = 200;
const SPRINT_GOAL_MAX = 2000;

sprintsRouter.patch('/:id', manageSprints, asyncHandler(async (req, res) => {
  const id = String(req.params['id'] ?? '').trim();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: SprintPatch = {};
  if ('name' in body) {
    if (typeof body['name'] !== 'string' || !body['name'].trim()) throw new ValidationError('name must be a non-empty string');
    if (body['name'].trim().length > SPRINT_NAME_MAX) throw new ValidationError(`name is at most ${SPRINT_NAME_MAX} characters`);
    patch.name = body['name'].trim();
  }
  if ('goal' in body) {
    const goal = body['goal'];
    if (goal !== null && typeof goal !== 'string') throw new ValidationError('goal must be a string, or null to clear');
    const g = goal === null ? null : goal.trim() || null;
    if (g && g.length > SPRINT_GOAL_MAX) throw new ValidationError(`goal is at most ${SPRINT_GOAL_MAX} characters`);
    patch.goal = g;
  }
  for (const key of ['startsOn', 'endsOn'] as const) {
    if (!(key in body)) continue;
    if (!isIsoDate(body[key])) throw new ValidationError(`${key} must be a calendar date (YYYY-MM-DD)`);
    patch[key] = body[key] as string;
  }
  if ('status' in body) {
    const raw = body['status'];
    if (raw === 'active') patch.status = 'active';
    else if (raw === 'completed' || raw === 'done') patch.status = 'done';
    else throw new ValidationError("status must be 'active' (start it) or 'completed'");
  }
  if (Object.keys(patch).length === 0) throw new ValidationError('nothing to change: send name, goal, startsOn, endsOn or status');

  const sprint = await getSprint(id);
  if (!sprint) throw new NotFoundError('No such sprint');
  const session = resolveSession(req);
  if (!await requireInitiativeSteward(session, sprint.orgProjectId, res)) return;
  if (patch.status === 'active' && !await refuseIfClosed(res, sprint.orgProjectId)) return;

  const personId = await callerPersonId(session);
  const actor = { id: personId ?? session?.sub ?? null, name: session?.name?.trim() || session?.sub || 'someone' };
  const result = await updateSprint(id, patch, actor);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
    return;
  }
  void import('../lib/work-graph/live.js').then(m => m.notifyWorkGraphChanged(sprint.orgProjectId, 'sprint')).catch(() => undefined);
  const moved = result.movedToBacklog;
  const message = patch.status === 'done'
    ? `Sprint completed. ${moved === 0 ? 'Every item was finished.' : `${moved === 1 ? '1 unfinished item' : `${moved} unfinished items`} moved to the backlog.`}`
    : patch.status === 'active' ? 'Sprint started.' : 'Sprint saved.';
  res.json({ sprint: result.sprint, ...(moved !== undefined ? { movedToBacklog: moved } : {}), message });
}));

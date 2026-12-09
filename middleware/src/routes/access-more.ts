// /api/access — lane access (8 December): decision rules, break-glass access and
// answers about who can reach what. Mounted beside routes/access.ts behind
// requireTenant('access'); every write goes through providers/access.ts, so a
// durable store commits it like any other Access write.
//
//   GET  /rules                         the decision rules, each in a plain line
//   POST /rules/trial                   { instruction } or { ruleId } → what it would have done to the last 30 days' requests
//   POST /rules                         { instruction } → the rule, tried first and stored OFF (ManageAccessPolicy)
//   POST /rules/:id/turn-on|turn-off    { reason? } (ManageAccessPolicy)
//   POST /requests/break-glass          { itemId, reason, duration: 1h|4h } → active now, reviewed afterwards
//   GET  /break-glass                   break-glass grants waiting on a review (deciders)
//   POST /requests/:id/break-glass-review { outcome: upheld|revoked, comment }
//   GET  /systems                       every system resource with its holders, owner and open asks
//   GET  /systems/:itemId/access        who can reach the item's system and why
//   GET  /people/:userId/access         one person's access, and what they hold that their team does not
//   GET  /requests/:id/impact           what would break if this grant were revoked
//   GET  /typical-wait?itemId=          how long requests like this usually take

import { Router } from 'express';
import { AppError, asyncHandler, NotFoundError, ValidationError } from '../lib/async-handler.js';
import { requireAction } from '../lib/authz.js';
import { describeRule, parseRuleInstruction, ruleMatches, simulateRule } from '../lib/access/decision-rules.js';
import { personFor } from '../lib/access/chain.js';
import { isOpen } from '../lib/access/status.js';
import { TENANT_TITLES } from '../lib/access/items.js';
import { expiresAtFor, expiryLabel, revokeAccess } from '../lib/access-provision.js';
import { notifyAccessRequest } from '../lib/social-notify.js';
import type { AccessCatalogRow } from '../mock/access-catalog.js';
import type { AccessRequestRow } from '../mock/access-requests.js';
import type { AccessRuleRow } from '../mock/access-rules.js';
import type { AccessTenant, DirectoryUser } from '../lib/access/types.js';
import {
  accessNow, insertRequest, insertRule, listCatalog, listEvents, listRequests, listRules, listSteps, nextRequestId, patchRequestFields, updateRule,
} from '../providers/access.js';
import { bodyOf, context, loadRequest, present, readable, world, type Ctx } from './access.js';

export const accessMoreRouter = Router();

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const HOUR = 3_600_000;
const nameOf = (ctx: Ctx) => (id: string | null | undefined): string => personFor(ctx.dir, id)?.displayName ?? 'someone';
const systemsOf = (): string[] => [...new Set(listCatalog().flatMap((i) => (i.resource ? [i.resource.system] : [])))];

// ─── decision rules ─────────────────────────────────────────────────────────

const presentRule = (r: AccessRuleRow, ctx: Ctx) => ({
  id: r.id, title: r.title, kind: r.kind, enabled: r.enabled, description: describeRule(r), instruction: r.instruction,
  lastTrial: r.lastTrial ?? null, createdBy: personFor(ctx.dir, r.createdBy), createdAt: r.createdAt,
  updatedBy: personFor(ctx.dir, r.updatedBy), updatedAt: r.updatedAt,
  // How many requests it has decided or tightened since it was written.
  applied: r.kind === 'auto-approve' ? listRequests().filter((x) => x.autoApprovedBy === r.id).length : null,
  can: { change: !!ctx.actor.mayManagePolicy },
});

accessMoreRouter.get('/rules', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  res.json({ items: listRules().map((r) => presentRule(r, ctx)), canWrite: !!ctx.actor.mayManagePolicy });
}));

/** A rule's trial against the last 30 days of requests on the Access clock. */
function trialOf(rule: Pick<AccessRuleRow, 'kind' | 'match' | 'minApprovers' | 'title'>, ctx: Ctx) {
  return simulateRule(rule, listRequests(), listCatalog(), ctx.dir, accessNow(), nameOf(ctx));
}

accessMoreRouter.post('/rules/trial', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['instruction', 'ruleId']);
  const ctx = await context(req);
  if (str(b['ruleId'])) {
    const rule = listRules().find((r) => r.id === b['ruleId']);
    if (!rule) throw new NotFoundError(`No rule ${String(b['ruleId'])}`);
    res.json({ rule: presentRule(rule, ctx), trial: trialOf(rule, ctx) });
    return;
  }
  const instruction = str(b['instruction']);
  if (!instruction || instruction.length > 400) throw new ValidationError('instruction must be 1–400 characters');
  const parsed = parseRuleInstruction(instruction, systemsOf());
  if ('missing' in parsed) { res.status(400).json({ error: parsed.missing }); return; }
  res.json({ rule: { ...parsed.rule, description: describeRule(parsed.rule) }, trial: trialOf(parsed.rule, ctx) });
}));

accessMoreRouter.post('/rules', requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['instruction']);
  const ctx = await context(req);
  const instruction = str(b['instruction']);
  if (!instruction || instruction.length > 400) throw new ValidationError('instruction must be 1–400 characters');
  const parsed = parseRuleInstruction(instruction, systemsOf());
  if ('missing' in parsed) { res.status(400).json({ error: parsed.missing }); return; }
  const now = accessNow();
  const trial = trialOf(parsed.rule, ctx);
  // Stored off: the author reads the trial and turns it on.
  const stored = insertRule({ ...parsed.rule, enabled: false, lastTrial: { at: now, summary: trial.summary }, createdBy: ctx.actor.id, createdAt: now, updatedAt: now, updatedBy: ctx.actor.id }, now);
  res.status(201).json({ rule: presentRule(stored, ctx), trial });
}));

for (const [path, on] of [['turn-on', true], ['turn-off', false]] as const) {
  accessMoreRouter.post(`/rules/:id/${path}`, requireAction('ManageAccessPolicy'), asyncHandler(async (req, res) => {
    const b = bodyOf(req, ['reason']);
    const ctx = await context(req);
    const rule = listRules().find((r) => r.id === req.params['id']);
    if (!rule) throw new NotFoundError(`No rule ${String(req.params['id'])}`);
    if (rule.enabled === on) { res.status(409).json({ error: `${rule.title} is already ${on ? 'on' : 'off'}` }); return; }
    if (on && !rule.lastTrial) { res.status(409).json({ error: 'Try the rule against past requests before turning it on' }); return; }
    const reason = str(b['reason']) ?? (on ? `turned on after its trial: ${rule.lastTrial!.summary}` : 'turned off');
    const stored = updateRule(rule.id, { enabled: on }, ctx.actor.id, reason, accessNow());
    res.json({ rule: presentRule(stored!, ctx) });
  }));
}

// ─── break-glass ────────────────────────────────────────────────────────────

const BREAK_GLASS_DURATIONS = ['1h', '4h'] as const;
const MIN_BREAK_GLASS_REASON = 20;

accessMoreRouter.post('/requests/break-glass', requireAction('RequestAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['itemId', 'reason', 'duration']);
  const ctx = await context(req);
  const item = listCatalog().find((i) => i.id === b['itemId']);
  if (!item) throw new ValidationError(`Unknown catalog item: ${String(b['itemId'])}`);
  if (item.kind !== 'resource') { res.status(409).json({ error: `${item.title} is not a system resource; break-glass is for production systems in an incident` }); return; }
  const reason = str(b['reason']) ?? '';
  if (reason.length < MIN_BREAK_GLASS_REASON) throw new ValidationError(`Say what is broken and why you need it now (at least ${MIN_BREAK_GLASS_REASON} characters)`);
  const duration = (b['duration'] ?? '1h') as string;
  if (!(BREAK_GLASS_DURATIONS as readonly string[]).includes(duration)) throw new ValidationError('Break-glass lasts 1h or 4h');
  if (!ctx.self) throw new AppError(403, 'You are not in the directory');
  const held = listRequests().find((r) => r.beneficiaryId === ctx.actor.id && r.itemId === item.id && r.status === 'active');
  if (held) { res.status(409).json({ error: `You already hold ${item.title} until ${held.expiresAt ? expiryLabel(held.expiresAt) : 'further notice'}`, requestId: held.id }); return; }
  const now = accessNow();
  const row: AccessRequestRow = {
    id: nextRequestId(), kind: 'grant', reviewId: null, requesterId: ctx.actor.id, beneficiaryId: ctx.actor.id, itemId: item.id,
    justification: reason, duration: duration as '1h' | '4h', requestedUsd: null, forecast: null, status: 'active',
    sodVerdict: 'clear', sodOverriddenBy: null, sodOverrideReason: null, submittedAt: now, decidedAt: now, provisionedAt: now,
    expiresAt: expiresAtFor(duration as '1h', now), revokedAt: null, expiryWarnedAt: null,
    breakGlass: { reason, reviewedBy: null, reviewedAt: null, outcome: null },
  };
  insertRequest(row, [], [
    { kind: 'break-glass', before: 'draft', after: 'active', reason: `Break-glass for ${duration}: ${reason}` },
    { kind: 'provisioned', before: 'active', after: 'active', reason: `Granted at once; ends ${expiryLabel(row.expiresAt!)} and an approver reviews it` },
  ], ctx.actor.id);
  const reviewers = reviewersOf(item, ctx).filter((u) => u.id !== ctx.actor.id).map((u) => u.id);
  await notifyAccessRequest({
    kind: 'submitted', requestId: row.id, itemTitle: `${item.title} (break-glass, already granted)`, requesterId: row.requesterId, beneficiaryId: row.beneficiaryId,
    beneficiaryName: ctx.self.displayName, actorId: ctx.actor.id, actorName: ctx.self.displayName, approverIds: reviewers, comment: reason,
  });
  res.status(201).json(present(loadRequest(row.id), ctx, world()));
}));

/** Who reviews a break-glass grant afterwards: the resource's owner and every access admin. */
function reviewersOf(item: AccessCatalogRow, ctx: Ctx): DirectoryUser[] {
  return ctx.dir.users.filter((u) => u.id === item.resource?.ownerId || (u.grants['access'] ?? []).includes('access-admin'));
}

const mayReviewBreakGlass = (r: AccessRequestRow, ctx: Ctx): boolean => {
  const item = listCatalog().find((i) => i.id === r.itemId);
  return !!item && r.beneficiaryId !== ctx.actor.id && (ctx.actor.mayProvision || item.resource?.ownerId === ctx.actor.id);
};

accessMoreRouter.get('/break-glass', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const w = world();
  const rows = listRequests().filter((r) => r.breakGlass && (req.query['all'] === 'true' || !r.breakGlass.outcome) && mayReviewBreakGlass(r, ctx));
  res.json({ items: rows.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)).map((r) => present(r, ctx, w)) });
}));

accessMoreRouter.post('/requests/:id/break-glass-review', requireAction('DecideAccess'), asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['outcome', 'comment']);
  const ctx = await context(req);
  const r = listRequests().find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, world())(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  if (!r.breakGlass) { res.status(409).json({ error: 'This is not break-glass access' }); return; }
  if (r.breakGlass.outcome) { res.status(409).json({ error: `Already reviewed by ${nameOf(ctx)(r.breakGlass.reviewedBy)}` }); return; }
  if (!mayReviewBreakGlass(r, ctx)) { res.status(403).json({ error: 'Only the resource\'s owner or an access admin reviews break-glass access, and never their own' }); return; }
  const outcome = b['outcome'];
  if (outcome !== 'upheld' && outcome !== 'revoked') throw new ValidationError('outcome must be upheld or revoked');
  const comment = str(b['comment']) ?? '';
  if (comment.length < 5) throw new ValidationError('Say what you found');
  const now = accessNow();
  if (outcome === 'revoked' && r.status === 'active') await revokeAccess(r, `Break-glass review: ${comment}`, ctx.actor.id, { outcome: 'revoked' });
  patchRequestFields(r.id, { breakGlass: { ...r.breakGlass, reviewedBy: ctx.actor.id, reviewedAt: now, outcome } },
    { kind: 'break-glass-reviewed', before: null, after: outcome, reason: comment }, ctx.actor.id, now);
  res.json(present(loadRequest(r.id), ctx, world()));
}));

// ─── how long it usually takes ──────────────────────────────────────────────

const DECIDED = new Set(['active', 'expired', 'revoked', 'renewed', 'approved', 'provisioned']);

/** The median hours from submit to decision for requests like this one: the same item, else the same owner rule, else all. */
export function typicalWait(item: AccessCatalogRow): { hours: number | null; basis: string; sample: number } {
  const done = listRequests().filter((r) => r.kind === 'grant' && !r.breakGlass && !r.autoApprovedBy && r.decidedAt && DECIDED.has(r.status));
  const catalog = listCatalog();
  const tiers: Array<[string, AccessRequestRow[]]> = [
    [`past requests for ${item.title}`, done.filter((r) => r.itemId === item.id)],
    [item.resource ? `past requests for ${item.resource.system}` : 'past requests in the same workspace',
      done.filter((r) => { const i = catalog.find((x) => x.id === r.itemId); return !!i && (item.resource ? i.resource?.system === item.resource.system : i.tenant === item.tenant); })],
    ['all past requests', done],
  ];
  for (const [basis, rows] of tiers) {
    if (rows.length < 2 && basis !== 'all past requests') continue;
    const hours = rows.map((r) => (Date.parse(r.decidedAt!) - Date.parse(r.submittedAt)) / HOUR).sort((a, b) => a - b);
    if (!hours.length) return { hours: null, basis, sample: 0 };
    return { hours: Math.round(hours[Math.floor(hours.length / 2)]! * 10) / 10, basis, sample: hours.length };
  }
  return { hours: null, basis: 'no past requests', sample: 0 };
}

export const waitWords = (h: number | null): string =>
  h === null ? 'no history yet' : h < 1 ? 'under an hour' : h < 36 ? `about ${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}` : `about ${Math.round(h / 24)} days`;

accessMoreRouter.get('/typical-wait', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const item = listCatalog().find((i) => i.id === req.query['itemId']);
  if (!item) throw new NotFoundError(`No catalog item ${String(req.query['itemId'])}`);
  const t = typicalWait(item);
  res.json({ ...t, words: waitWords(t.hours) });
}));

// ─── answers ────────────────────────────────────────────────────────────────

/** Why one active grant exists, in words: the reason given, who approved it (or the rule, or break-glass), and its end. */
function grantWhy(r: AccessRequestRow, ctx: Ctx): { reason: string; approvedBy: string; until: string } {
  const approvers = listSteps(r.id).filter((s) => s.status === 'approved' && s.decidedBy).map((s) => nameOf(ctx)(s.decidedBy));
  const rule = r.autoApprovedBy ? listRules().find((x) => x.id === r.autoApprovedBy) : null;
  const approvedBy = r.breakGlass ? `break-glass${r.breakGlass.outcome ? `, ${r.breakGlass.outcome} by ${nameOf(ctx)(r.breakGlass.reviewedBy)}` : ', not yet reviewed'}`
    : rule ? `the rule "${rule.title}"` : approvers.length ? [...new Set(approvers)].join(' and ') : 'the access review that kept it';
  return { reason: r.justification, approvedBy, until: r.expiresAt ? expiryLabel(r.expiresAt) : 'no end date' };
}

const activeGrantsOf = (pred: (r: AccessRequestRow) => boolean) => listRequests().filter((r) => r.kind === 'grant' && r.status === 'active' && pred(r));

function holdersOf(system: string, ctx: Ctx) {
  const items = listCatalog().filter((i) => i.resource?.system === system);
  const ids = new Set(items.map((i) => i.id));
  return activeGrantsOf((r) => ids.has(r.itemId)).map((r) => {
    const item = items.find((i) => i.id === r.itemId)!;
    return {
      requestId: r.id, person: personFor(ctx.dir, r.beneficiaryId), team: ctx.dir.teamOf?.(personFor(ctx.dir, r.beneficiaryId)?.personId) ?? null,
      item: { id: item.id, title: item.title, level: item.resource!.level, environment: item.resource!.environment },
      since: r.provisionedAt, lastUsedAt: r.lastUsedAt ?? null, ...grantWhy(r, ctx),
    };
  });
}

accessMoreRouter.get('/systems', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const catalog = listCatalog().filter((i) => i.resource && !i.retired);
  const systems = [...new Set(catalog.map((i) => i.resource!.system))].map((system) => {
    const items = catalog.filter((i) => i.resource!.system === system);
    const first = items[0]!.resource!;
    const holders = holdersOf(system, ctx);
    return {
      system, owningTeam: first.owningTeam, owner: personFor(ctx.dir, first.ownerId), firstItemId: items[0]!.id,
      items: items.map((i) => ({ id: i.id, title: i.title, level: i.resource!.level, environment: i.resource!.environment, sensitive: i.sensitive, defaultDuration: i.defaultDuration })),
      holders: holders.length, people: new Set(holders.map((h) => h.person?.id)).size,
      outsideTeam: holders.filter((h) => h.team !== first.owningTeam).length,
      openRequests: listRequests().filter((r) => isOpen(r.status) && items.some((i) => i.id === r.itemId)).length,
      breakGlassOpen: listRequests().filter((r) => r.breakGlass && !r.breakGlass.outcome && items.some((i) => i.id === r.itemId)).length,
    };
  });
  res.json({ items: systems });
}));

/** Who can reach a system and why: every live grant, the open asks, the rules that apply and the recent trail. */
export function systemAccess(system: string, ctx: Ctx) {
  const items = listCatalog().filter((i) => i.resource?.system === system);
  if (!items.length) return null;
  const ids = new Set(items.map((i) => i.id));
  const holders = holdersOf(system, ctx);
  const sample = items[0]!;
  const w = world();
  const rules = listRules().filter((r) => r.enabled && items.some((i) => ruleMatches({ ...r, match: { ...r.match, owningTeam: false, maxDays: undefined } }, { item: i, beneficiary: null, duration: '1h' }, ctx.dir)));
  const requestIds = new Set(listRequests().filter((r) => ids.has(r.itemId)).map((r) => r.id));
  const trail = listEvents().filter((e) => e.requestId && requestIds.has(e.requestId)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12)
    .map((e) => ({ at: e.at, kind: e.kind, actor: personFor(ctx.dir, e.actorId), requestId: e.requestId, reason: e.reason }));
  const summary = holders.length
    ? `${new Set(holders.map((h) => h.person?.id)).size} people can reach ${system}: ${holders.map((h) => `${h.person?.displayName} (${h.item.level}, ${h.approvedBy === 'the access review that kept it' ? 'kept by review' : `approved by ${h.approvedBy}`}, until ${h.until})`).join('; ')}.`
    : `Nobody holds access to ${system} right now.`;
  return {
    system, owningTeam: sample.resource!.owningTeam, owner: personFor(ctx.dir, sample.resource!.ownerId), summary,
    items: items.map((i) => ({ id: i.id, title: i.title, level: i.resource!.level, environment: i.resource!.environment, sensitive: i.sensitive, defaultDuration: i.defaultDuration })),
    holders,
    open: listRequests().filter((r) => ids.has(r.itemId) && isOpen(r.status) && readable(ctx, w)(r)).map((r) => present(r, ctx, w)),
    rules: rules.map((r) => ({ id: r.id, title: r.title, description: describeRule(r) })),
    trail,
  };
}

accessMoreRouter.get('/systems/:itemId/access', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const item = listCatalog().find((i) => i.id === req.params['itemId'] || i.resource?.system.toLowerCase() === String(req.params['itemId']).toLowerCase());
  const out = item?.resource ? systemAccess(item.resource.system, ctx) : null;
  if (!out) throw new NotFoundError(`No system ${String(req.params['itemId'])}`);
  res.json(out);
}));

/** One person's access: their workspace roles and system grants, and what they hold that the rest of their team does not. */
export function personAccess(userId: string, ctx: Ctx) {
  const user = ctx.dir.users.find((u) => u.id === userId);
  if (!user) return null;
  const team = ctx.dir.teamOf?.(user.personId) ?? null;
  const teammates = team ? ctx.dir.users.filter((u) => u.id !== user.id && ctx.dir.teamOf?.(u.personId) === team) : [];
  const catalog = listCatalog();
  const grants = activeGrantsOf((r) => r.beneficiaryId === user.id).map((r) => {
    const item = catalog.find((i) => i.id === r.itemId);
    return { requestId: r.id, item: { id: r.itemId, title: item?.title ?? r.itemId, system: item?.resource?.system ?? null }, since: r.provisionedAt, lastUsedAt: r.lastUsedAt ?? null, ...grantWhy(r, ctx) };
  });
  const roles = Object.entries(user.grants).flatMap(([tenant, rs]) => rs.map((role) => ({ tenant, workspace: TENANT_TITLES[tenant as AccessTenant] ?? tenant, role })));
  const heldByTeam = (itemId: string) => teammates.filter((t) => activeGrantsOf((r) => r.beneficiaryId === t.id && r.itemId === itemId).length > 0).length;
  const beyondTeam = grants.filter((g) => heldByTeam(g.item.id) === 0).map((g) => ({ ...g, note: teammates.length ? `nobody else in ${team} holds it` : 'no team on record to compare with' }));
  const teamItems = new Set(teammates.flatMap((t) => activeGrantsOf((r) => r.beneficiaryId === t.id).map((r) => r.itemId)));
  const teamHasTheyLack = [...teamItems].filter((id) => !grants.some((g) => g.item.id === id))
    .map((id) => ({ itemId: id, title: catalog.find((i) => i.id === id)?.title ?? id, holders: heldByTeam(id) }));
  const summary = `${user.displayName}${team ? ` (${team})` : ''} holds ${grants.length} system grant${grants.length === 1 ? '' : 's'} and ${roles.length} workspace role${roles.length === 1 ? '' : 's'}.`
    + (beyondTeam.length ? ` Beyond their team: ${beyondTeam.map((g) => `${g.item.title} (approved by ${g.approvedBy}, "${g.reason.slice(0, 80)}")`).join('; ')}.` : team ? ' Nothing beyond what their team holds.' : '');
  return { person: personFor(ctx.dir, user.id), team, teammates: teammates.map((t) => personFor(ctx.dir, t.id)), roles, grants, beyondTeam, teamHasTheyLack, summary };
}

accessMoreRouter.get('/people/:userId/access', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const userId = String(req.params['userId']);
  if (userId !== ctx.actor.id && !ctx.actor.mayDecide) { res.status(403).json({ error: 'Only approvers read someone else\'s access' }); return; }
  const out = personAccess(userId, ctx);
  if (!out) throw new NotFoundError(`No person ${userId}`);
  res.json(out);
}));

/** What would break if a grant were revoked: recent use, work that depends on it, renewals and reviews in flight. */
export function revokeImpact(r: AccessRequestRow, ctx: Ctx) {
  const now = Date.parse(accessNow());
  const item = listCatalog().find((i) => i.id === r.itemId);
  const who = nameOf(ctx)(r.beneficiaryId);
  const effects: string[] = [];
  if (r.lastUsedAt) {
    const h = (now - Date.parse(r.lastUsedAt)) / HOUR;
    effects.push(h < 24 ? `${who} used it ${Math.max(1, Math.round(h))} hour${Math.round(h) === 1 ? '' : 's'} ago; anything they are running against it stops.`
      : `Last used ${Math.round(h / 24)} days ago, so little is likely to depend on it.`);
  } else effects.push('No use is on record, so little is likely to depend on it.');
  const same = item?.resource ? activeGrantsOf((x) => x.beneficiaryId === r.beneficiaryId && x.id !== r.id && listCatalog().find((i) => i.id === x.itemId)?.resource?.system === item.resource!.system) : [];
  if (item?.resource) effects.push(same.length ? `${who} keeps other access to ${item.resource.system}: ${same.map((x) => listCatalog().find((i) => i.id === x.itemId)?.title).join(', ')}.` : `${who} would have no access to ${item.resource.system} at all.`);
  if (item?.kind === 'tenant-role') {
    const dependents = activeGrantsOf((x) => x.beneficiaryId === r.beneficiaryId && x.id !== r.id && listCatalog().find((i) => i.id === x.itemId)?.tenant === item.tenant);
    if (dependents.length) effects.push(`Other access in ${TENANT_TITLES[item.tenant as AccessTenant] ?? item.tenant} rides on this role: ${dependents.map((x) => listCatalog().find((i) => i.id === x.itemId)?.title).join(', ')}.`);
  }
  const renewal = listRequests().find((x) => x.renewsRequestId === r.id && isOpen(x.status));
  if (renewal) effects.push(`A renewal (${renewal.id}) is open; revoking ends the grant now and the renewal is left to be withdrawn or rejected.`);
  const team = ctx.dir.teamOf?.(personFor(ctx.dir, r.beneficiaryId)?.personId) ?? null;
  if (item?.resource && team === item.resource.owningTeam) effects.push(`${who} is in ${item.resource.owningTeam}, the team that owns it; check with ${nameOf(ctx)(item.resource.ownerId)} first.`);
  return { requestId: r.id, title: `${who}: ${item?.title ?? r.itemId}`, effects, summary: effects.join(' ') };
}

accessMoreRouter.get('/requests/:id/impact', requireAction('ViewAccess'), asyncHandler(async (req, res) => {
  const ctx = await context(req);
  const r = listRequests().find((x) => x.id === req.params['id']);
  if (!r || !readable(ctx, world())(r)) throw new NotFoundError(`No request ${String(req.params['id'])}`);
  if (r.status !== 'active') { res.status(409).json({ error: `This request is ${r.status}; only an active grant can be revoked` }); return; }
  res.json(revokeImpact(r, ctx));
}));

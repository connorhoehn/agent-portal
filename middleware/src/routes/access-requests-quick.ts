// /api/access-requests — the in-tenant quick request (decided 2026-10-13).
//
// A reader who meets a locked figure asks for the access that opens it from
// where they are — the Work tenant's Initiatives table, a locked budget answer —
// without switching to the Access tenant (which they usually hold no grant in).
// The request it files is an ORDINARY access request: routes/access.ts
// `fileRequest` is the one submit path, so the chain (manager, then the item's
// steward), the SoD pre-check, the duplicate and already-held refusals, the
// rows, the events and the approvers' bell items are exactly the ones
// `POST /api/access/requests` writes. Approvers decide it in Access as usual;
// the last approval provisions; the grant reaches the requester's open cookie
// through the ≤120 s grants refresh (decision A3), so the figures appear
// without a sign-out.
//
// What makes it narrower than POST /api/access/requests:
//   * a session floor only — no `requireTenant('access')`, no RequestAccess:
//     the caller stands in their own tenant;
//   * the caller is always requester AND beneficiary (no beneficiaryId);
//   * only catalog items whose tenant is the caller's CURRENT tenant — a Work
//     session cannot file for an Assessment role from here (403) — and one
//     more: the Social role the embedded Social plane itself names as the way
//     to post here (GET /api/social/plane/capabilities `requestItemId`,
//     socialPostRequestItemId), since the plane is part of every workspace and
//     its refusal offers exactly that request (G10, voice G27);
//   * it never decides, withdraws or provisions anything.
// Wire shapes: docs/access-tenant-api.md "Quick request".

import { Router } from 'express';
import { asyncHandler, ValidationError } from '../lib/async-handler.js';
import { requireSession, resolveSession } from '../lib/authz.js';
import { entryItemOf, envelopeItemId, isEntryItem, TENANT_TITLES } from '../lib/access/items.js';
import { ACCESS_TENANTS, DURATIONS, type AccessTenant } from '../lib/access/types.js';
import { listCatalog } from '../providers/access.js';
import { bodyOf, closedToRequests, context, fileRequest, ownRequestsFor, parseSubmission, type Ctx } from './access.js';
import { socialPostRequestItemId } from './social-plane.js';
import type { Request, Response } from 'express';

export const accessQuickRouter = Router();

accessQuickRouter.use(requireSession('QuickAccessRequest'));

/**
 * The catalog item `itemId`, refused unless it belongs to the caller's current tenant (or, with `planeItem`, is
 * the Social plane's own request item for this caller). Sends the refusal and returns null.
 */
async function itemInTenant(req: Request, res: Response, itemId: string, opts: { planeItem?: boolean } = {}): Promise<ReturnType<typeof listCatalog>[number] | null> {
  const session = resolveSession(req)!;
  const item = listCatalog().find((i) => i.id === itemId);
  if (!item) { res.status(400).json({ error: `Unknown catalog item: ${itemId}` }); return null; }
  if (item.tenant !== session.tenant && opts.planeItem && session.tenant !== 'social' && item.id === await socialPostRequestItemId(session.sub)) return item;
  if (item.tenant !== session.tenant) {
    res.status(403).json({ error: `${item.title} belongs to another workspace; request it from there, or in Access` });
    return null;
  }
  return item;
}

/** The caller as a directory user, or a 403 when the session has no directory row (the cookie-less demo persona). */
async function requesterContext(res: Response, req: Request): Promise<Ctx | null> {
  const ctx = await context(req);
  if (!ctx.self) {
    res.status(403).json({ error: NO_ACCOUNT_REASON });
    return null;
  }
  return ctx;
}

// POST /api/access-requests/quick  { itemId, justification, duration }
accessQuickRouter.post('/quick', asyncHandler(async (req, res) => {
  const sub = parseSubmission(bodyOf(req, ['itemId', 'justification', 'duration']));
  if (!await itemInTenant(req, res, sub.itemId, { planeItem: true })) return;
  const ctx = await requesterContext(res, req);
  if (!ctx) return;
  const out = await fileRequest(ctx, { itemId: sub.itemId, justification: sub.justification, duration: sub.duration });
  res.status(out.status).json(out.body);
}));

// POST /api/access-requests/envelope  { initiativeId, justification, requestedUsd, forecast?, duration? }
//
// The dispatch drawer's "Request budget" (2026-10-28): an SME refused by the
// grant-scoped dispatch gate ("no active sprint grant") files an ORDINARY
// request for the initiative's derived `envelope:<initiativeId>` item through
// `fileRequest`, carrying their message, the amount and the forecast they were
// looking at. The chain, the refusals, the rows and the bells are the catalog
// path's; the last approval provisions a budget_grants row through the same
// path POST /api/grants takes (lib/grant-envelope.ts). `duration` defaults to
// the item's (`standing`): the envelope lives until it is revoked, like one
// granted by hand.
accessQuickRouter.post('/envelope', asyncHandler(async (req, res) => {
  const b = bodyOf(req, ['initiativeId', 'justification', 'requestedUsd', 'forecast', 'duration']);
  const initiativeId = typeof b['initiativeId'] === 'string' ? b['initiativeId'].trim() : '';
  if (!initiativeId) throw new ValidationError('initiativeId is required');
  const itemId = envelopeItemId(initiativeId);
  const item = await itemInTenant(req, res, itemId);
  if (!item) return;
  const sub = parseSubmission({
    itemId, justification: b['justification'], duration: b['duration'] ?? item.defaultDuration,
    requestedUsd: b['requestedUsd'], ...(b['forecast'] !== undefined ? { forecast: b['forecast'] } : {}),
  });
  if (sub.requestedUsd == null) throw new ValidationError('requestedUsd is required: the dollars the envelope should hold');
  const ctx = await requesterContext(res, req);
  if (!ctx) return;
  const out = await fileRequest(ctx, sub);
  res.status(out.status).json(out.body);
}));

// GET /api/access-requests/mine?itemId=  → { items: AccessRequest[] }, newest first
accessQuickRouter.get('/mine', asyncHandler(async (req, res) => {
  // A session with no directory row (the cookie-less demo persona) has filed nothing, so it is answered
  // `{ items: [], requestable: false, reason }` rather than a 403: the read is "your requests for this item",
  // and every caller (the Initiatives budget header, a page this role cannot open, voice access_request_status)
  // reads an empty list as "none filed" and `requestable: false` as "do not offer the form" (UX walk,
  // 9 November 2026). Filing (POST /quick) still refuses such a session with the same reason.
  const unknown = Object.keys(req.query).filter((k) => k !== 'itemId');
  if (unknown.length) { res.status(400).json({ error: `Unknown parameter${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}` }); return; }
  const itemId = typeof req.query['itemId'] === 'string' ? req.query['itemId'].trim() : '';
  if (!itemId) { res.status(400).json({ error: 'itemId is required' }); return; }
  if (!await itemInTenant(req, res, itemId, { planeItem: true })) return;
  const ctx = await context(req);
  res.setHeader('Cache-Control', 'no-store');
  if (!ctx.self) { res.json({ items: [], requestable: false, reason: NO_ACCOUNT_REASON }); return; }
  res.json({ items: ownRequestsFor(ctx, itemId) });
}));

// ── Asking to enter a workspace (ledger AC-2, audit PA-8) ───────────────────
//
// The refusal page of a workspace a person cannot enter offers "Ask for access".
// The one rule, enforced here and nowhere else: anyone signed in may ask for the
// ENTRY role of a workspace Access governs (lib/access/items.ts `entryItemOf`, the
// first role its manifest lists), for THEMSELVES. Anything else, or for anyone
// else, stays with RequestAccess on POST /api/access/requests. The request is
// filed through `fileRequest`, so it meets the same chain (manager, then the
// workspace's steward), the same separation-of-duties rules (a blocking policy
// files it as blocked; one allowing no exception refuses it), the sensitive-item
// step and the duplicate refusal, which keeps one open entry request per person
// and workspace.

const ENTRY_FIELDS = ['tenant', 'itemId', 'beneficiaryId', 'justification', 'duration'] as const;

type EntryAsk = { item: ReturnType<typeof listCatalog>[number]; tenant: AccessTenant } | { status: 400 | 403 | 409; error: string };

/** The entry item a body asks for, or the refusal. Writes nothing. */
export function entryAsk(ctx: Ctx, b: Record<string, unknown>): EntryAsk {
  const beneficiaryId = typeof b['beneficiaryId'] === 'string' ? b['beneficiaryId'].trim() : '';
  if (beneficiaryId && beneficiaryId !== ctx.actor.id) {
    return { status: 403, error: 'You may ask to enter a workspace only for yourself; requesting for someone else is done in Access' };
  }
  const tenant = typeof b['tenant'] === 'string' ? b['tenant'].trim() : '';
  const itemId = typeof b['itemId'] === 'string' ? b['itemId'].trim() : '';
  if (!tenant && !itemId) return { status: 400, error: 'tenant or itemId is required' };
  const catalog = listCatalog();
  let item: ReturnType<typeof listCatalog>[number] | null = null;
  if (itemId) {
    item = catalog.find((i) => i.id === itemId) ?? null;
    if (!item) return { status: 400, error: `Unknown catalog item: ${itemId}` };
    if (!isEntryItem(item)) return { status: 403, error: `You may ask here for only the role that lets you into a workspace; ask for ${item.title} in Access` };
    if (tenant && tenant !== item.tenant) return { status: 400, error: `${item.title} is not an entry role of ${tenant}` };
  } else {
    if (!(ACCESS_TENANTS as readonly string[]).includes(tenant)) return { status: 400, error: `Access does not govern a workspace called ${tenant}` };
    item = entryItemOf(tenant, catalog);
    if (!item) return { status: 409, error: `${TENANT_TITLES[tenant as AccessTenant]} offers no entry role to ask for; ask an access admin` };
  }
  // Ledger AC-2 (PA-9): a retired entry role (or one still waiting for its second admin) takes no requests; say so.
  const closed = closedToRequests(item);
  if (closed) return { status: 409, error: closed };
  const t = item.tenant as AccessTenant;
  if ((ctx.self?.grants[t] ?? []).length > 0) return { status: 409, error: `You can already enter ${TENANT_TITLES[t]}` };
  return { item, tenant: t };
}

// POST /api/access-requests/entry  { tenant | itemId, justification?, duration? }  → 201 AccessRequest
accessQuickRouter.post('/entry', asyncHandler(async (req, res) => {
  const b = bodyOf(req, ENTRY_FIELDS);
  if (b['duration'] !== undefined && (typeof b['duration'] !== 'string' || !(DURATIONS as readonly string[]).includes(b['duration']))) {
    throw new ValidationError(`duration must be one of ${DURATIONS.join(', ')}`);
  }
  const ctx = await requesterContext(res, req);
  if (!ctx) return;
  const ask = entryAsk(ctx, b);
  if ('error' in ask) {
    if (ask.status === 400) throw new ValidationError(ask.error);
    res.status(ask.status).json({ error: ask.error });
    return;
  }
  const sub = parseSubmission({
    itemId: ask.item.id,
    justification: typeof b['justification'] === 'string' && b['justification'].trim() ? b['justification'] : `Asked to enter ${TENANT_TITLES[ask.tenant]} from its sign-in page.`,
    duration: b['duration'] ?? ask.item.defaultDuration,
  });
  const out = await fileRequest(ctx, sub);
  if (out.status === 400) throw new ValidationError(String(out.body['error']));
  res.status(out.status).json(out.body);
}));

// GET /api/access-requests/entry?tenant=  → what the refusal page shows: the entry item, whether the person can
// already enter, whether they use the Access form (they hold an Access role), and their newest request for it.
accessQuickRouter.get('/entry', asyncHandler(async (req, res) => {
  const unknown = Object.keys(req.query).filter((k) => k !== 'tenant');
  if (unknown.length) { res.status(400).json({ error: `Unknown parameter${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}` }); return; }
  const tenant = typeof req.query['tenant'] === 'string' ? req.query['tenant'].trim() : '';
  if (!(ACCESS_TENANTS as readonly string[]).includes(tenant)) { res.status(400).json({ error: `Access does not govern a workspace called ${tenant || '(none)'}` }); return; }
  const ctx = await context(req);
  res.setHeader('Cache-Control', 'no-store');
  const item = entryItemOf(tenant, listCatalog());
  const base = { tenant, tenantTitle: TENANT_TITLES[tenant as AccessTenant], item: item ? { id: item.id, title: item.title } : null };
  if (!ctx.self) { res.json({ ...base, canEnter: false, usesForm: false, request: null, requestable: false, reason: NO_ACCOUNT_REASON }); return; }
  res.json({
    ...base,
    canEnter: (ctx.self.grants[tenant] ?? []).length > 0,
    usesForm: (ctx.self.grants['access'] ?? []).length > 0,
    request: item ? ownRequestsFor(ctx, item.id)[0] ?? null : null,
  });
}));

/** Why a session with no directory row cannot file a request (POST refuses it; GET /mine says so). */
export const NO_ACCOUNT_REASON = 'Sign in as a directory user to request access; this session has no account to grant it to';

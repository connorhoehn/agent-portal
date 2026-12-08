// Ledger CO-2: the Access tenant's typed decisions, proposed by the agent and
// applied by the person, the same shape as the initiative's registry
// (registry.ts): approve, reject or ask for information on a request's current
// step, and revoke an active grant.
//
// Nothing here decides who may act. Before the card, the lists come from the
// Access routes themselves, asked as the person (dispatch.ts): a decision is
// offered only on a request that GET /approvals says waits on them, a revoke
// only on a grant GET /requests/:id lets them read. Apply sends each operation
// into the existing route (POST /requests/:id/steps/:step/decide or
// /requests/:id/revoke), whose gates and checks decide again.

import type { Request } from 'express';
import type { Session } from '../session.js';
import { isAllowed } from '../authz.js';
import { dispatchAs } from './dispatch.js';
import { MAX_RECORD_OPERATIONS } from './registry.js';

type Rec = Record<string, unknown>;
const TEXT_MAX = 2000;

export interface AccessActionDef {
  name: string;
  label: string;
  schema: Record<string, string>;
  authority: string;
  route: string;
  /** The reason the route requires: a proposal without it asks for it in place, and Apply refuses until it is given. */
  needsReason?: { field: string; ask: string };
}

export const ACCESS_ACTIONS: readonly AccessActionDef[] = [
  { name: 'access.approve', label: 'Approve a request waiting on you', schema: { requestId: 'the request' },
    authority: 'decideRefusal (routes/access.ts) behind DecideAccess: an eligible decider on the current step, never a party', route: 'POST /api/access/requests/:id/steps/:step/decide' },
  { name: 'access.reject', label: 'Reject a request waiting on you', schema: { requestId: 'the request', reason: 'why it is rejected (the requester is told)' },
    authority: 'decideRefusal (routes/access.ts) behind DecideAccess', route: 'POST /api/access/requests/:id/steps/:step/decide',
    needsReason: { field: 'reason', ask: 'Why is it rejected? The requester is told' } },
  { name: 'access.request_info', label: 'Ask the requester for more information', schema: { requestId: 'the request', question: 'what the approver needs to know' },
    authority: 'decideRefusal (routes/access.ts) behind DecideAccess', route: 'POST /api/access/requests/:id/steps/:step/decide',
    needsReason: { field: 'question', ask: 'What do you need to know?' } },
  { name: 'access.revoke', label: 'Revoke an active grant', schema: { requestId: 'the grant', reason: 'why the access ends (the beneficiary is told)' },
    authority: 'ProvisionAccess, and only an active grant (routes/access.ts)', route: 'POST /api/access/requests/:id/revoke',
    needsReason: { field: 'reason', ask: 'Why does this access end? The person is told' } },
];

const BY_NAME = new Map(ACCESS_ACTIONS.map(a => [a.name, a]));
export const accessAction = (name: unknown): AccessActionDef | null => (typeof name === 'string' ? BY_NAME.get(name) ?? null : null);
export const accessCatalogue = () => ACCESS_ACTIONS.map(({ name, label, schema, needsReason }) => ({ name, label, schema, ...(needsReason ? { needsReason } : {}) }));

/** Whether this person can apply any of the access actions at all (decide a step, or revoke a grant). */
export async function accessCanChange(session: Session | null): Promise<boolean> {
  if (!session) return false;
  return await isAllowed(session, 'DecideAccess') || await isAllowed(session, 'ProvisionAccess');
}

// ─── reading as the person ──────────────────────────────────────────────────

interface Presented {
  id: string; kind: string; status: string;
  item: { title: string }; beneficiary: { displayName: string };
  steps: Array<{ step: number; kind: string; status: string }>;
}

const STEP_WORDS: Record<string, string> = { manager: 'manager', steward: 'steward', 'access-admin': 'access admin' };
const title = (r: Presented): string => `${r.beneficiary.displayName}'s ${r.item.title}`;
const currentStep = (r: Presented) => r.steps.find(s => s.status === 'current') ?? null;

async function readAs(req: Request, path: string): Promise<unknown | null> {
  const out = await dispatchAs(req, { router: 'access', method: 'GET', path, body: {} });
  return out.status === 200 ? out.body : null;
}
const items = (body: unknown): Presented[] => (Array.isArray((body as { items?: unknown } | null)?.items) ? (body as { items: Presented[] }).items : []);

/** The requests waiting on this person now (GET /approvals as them); none without DecideAccess. */
const waitingOn = async (req: Request): Promise<Presented[]> => items(await readAs(req, '/approvals'));
/** The active grants this person may see: everyone's for a decider, else their own. */
async function activeGrants(req: Request): Promise<Presented[]> {
  const all = items(await readAs(req, '/requests?scope=all&status=active'));
  return all.length ? all : items(await readAs(req, '/requests?scope=mine&status=active'));
}

// ─── the mock's mapper: a short instruction to operations ───────────────────

const VERBS: Array<[RegExp, string]> = [
  [/^(?:please\s+)?(?:approve|accept|ok|okay|sign off(?: on)?)\b/i, 'access.approve'],
  [/^(?:please\s+)?(?:reject|deny|decline|refuse)\b/i, 'access.reject'],
  [/^(?:please\s+)?(?:ask|request)\b.*\b(?:info|information|more detail|details|why|what|which|how|whether)\b/i, 'access.request_info'],
  [/^(?:please\s+)?(?:revoke|remove|take away|end|cut off)\b/i, 'access.revoke'],
];

/** Whether the words ask for an access decision (the composer sends only these here). */
export const looksLikeAccessDecision = (text: string): boolean => VERBS.some(([re]) => re.test(text.trim()));

/** The reason or question after "because", "since", a colon, a dash or "for/about", else null. */
function reasonIn(text: string, action: string): string | null {
  const because = /\b(?:because|since|as|reason:?)\s+(.+)$/i.exec(text) ?? /\s[:—–-]\s*(.+)$/.exec(text);
  if (because?.[1]?.trim()) return because[1].trim().replace(/[.\s]+$/, '');
  if (action === 'access.request_info') {
    const ask = /\b(?:ask(?:ing)?|whether|why|what|which|how)\b\s*(.+)$/i.exec(text.replace(/^(?:please\s+)?(?:ask|request)\s+/i, ''));
    if (ask?.[0]) return ask[0].trim().replace(/[.\s]+$/, '');
  }
  return null;
}

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w));
const STOP = new Set(['the', 'and', 'for', 'request', 'requests', 'access', 'please', 'approve', 'reject', 'deny', 'decline', 'revoke', 'remove', 'ask', 'more', 'information', 'info', 'about', 'because', 'since', 'grant', 'their', 'this', 'that', 'with', 'from', 'end']);

/** The one candidate the words name best: an exact id, else the most shared words; a tie or nothing is no match. */
export function pickRequest(text: string, candidates: readonly Presented[]): Presented | 'ambiguous' | null {
  const byId = candidates.find(r => new RegExp(`\\b${r.id.replace(/[^a-z0-9-]/gi, '')}\\b`, 'i').test(text));
  if (byId) return byId;
  const asked = new Set(words(text.split(/\b(?:because|since)\b|\s[:—–-]\s/i)[0] ?? text));
  const scored = candidates.map(r => ({ r, n: words(`${r.item.title} ${r.beneficiary.displayName}`).filter(w => asked.has(w)).length })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
  if (!scored.length) return candidates.length === 1 && /\b(?:it|this|the one)\b/i.test(text) ? candidates[0]! : null;
  if (scored[1] && scored[1].n === scored[0]!.n) return 'ambiguous';
  return scored[0]!.r;
}

// ─── checking and applying ──────────────────────────────────────────────────

export interface CheckedAccessOperation {
  n: number; action: string; args: Rec; line: string;
  record: { type: 'access_request'; id: string; title: string };
  refusal?: string;
  needsReason?: { field: string; ask: string };
}
export interface DroppedAccessOperation { n: number; action: string; reason: string }

function lineFor(def: AccessActionDef, r: Presented, args: Rec): string {
  const step = currentStep(r);
  const at = step ? ` at the ${STEP_WORDS[step.kind] ?? step.kind} step` : '';
  const why = typeof args['reason'] === 'string' && args['reason'] ? `: "${args['reason']}"` : '';
  if (def.name === 'access.approve') return `Approve ${title(r)} request${at}`;
  if (def.name === 'access.reject') return `Reject ${title(r)} request${at}${why}`;
  if (def.name === 'access.request_info') return `Ask about ${title(r)} request${at}${typeof args['question'] === 'string' && args['question'] ? `: "${args['question']}"` : ''}`;
  return `Revoke ${title(r)} access${why}`;
}

/** Each operation checked as the person: unknown actions and requests they cannot see are dropped; what they may not do is refused in plain words. */
export async function checkAccessOperations(req: Request, operations: unknown[]): Promise<{ operations: CheckedAccessOperation[]; dropped: DroppedAccessOperation[] }> {
  const session = (req as { session?: Session | null }).session ?? null;
  const kept: CheckedAccessOperation[] = [];
  const dropped: DroppedAccessOperation[] = [];
  let waiting: Presented[] | null = null;
  for (const [i, raw] of operations.slice(0, MAX_RECORD_OPERATIONS).entries()) {
    const n = i + 1;
    const op = (typeof raw === 'object' && raw && !Array.isArray(raw) ? raw : {}) as Rec;
    const def = accessAction(op['action']);
    const args = (typeof op['args'] === 'object' && op['args'] && !Array.isArray(op['args']) ? op['args'] : {}) as Rec;
    if (!def) { dropped.push({ n, action: String(op['action'] ?? ''), reason: 'not an access action' }); continue; }
    const requestId = typeof args['requestId'] === 'string' ? args['requestId'].trim() : '';
    const clean: Rec = { requestId };
    if (def.needsReason) {
      const v = args[def.needsReason.field];
      if (typeof v === 'string' && v.trim()) {
        if (v.length > TEXT_MAX) { dropped.push({ n, action: def.name, reason: `${def.needsReason.field} is too long` }); continue; }
        clean[def.needsReason.field] = v.trim();
      }
    }
    const r = requestId ? await readAs(req, `/requests/${encodeURIComponent(requestId)}`) as Presented | null : null;
    if (!r) { dropped.push({ n, action: def.name, reason: `no request ${requestId || '(none named)'} you can see` }); continue; }
    const out: CheckedAccessOperation = { n, action: def.name, args: clean, line: lineFor(def, r, clean), record: { type: 'access_request', id: r.id, title: `${title(r)} request` } };
    if (def.name === 'access.revoke') {
      if (!session || !await isAllowed(session, 'ProvisionAccess')) out.refusal = 'Only an access admin can revoke access.';
      else if (r.kind !== 'grant' || r.status !== 'active') out.refusal = `This request is ${r.status}; only an active grant can be revoked.`;
    } else {
      waiting ??= await waitingOn(req);
      if (!waiting.some(w => w.id === r.id)) out.refusal = 'This request is not waiting on your decision.';
    }
    if (def.needsReason && !clean[def.needsReason.field]) out.needsReason = def.needsReason;
    kept.push(out);
  }
  return { operations: kept, dropped };
}

/** The instruction mapped to operations against what this person can see; a question back when it names nothing, or two. */
export async function proposeAccessDecision(req: Request, instruction: string): Promise<
  | { kind: 'proposal'; operations: CheckedAccessOperation[]; dropped: DroppedAccessOperation[] }
  | { kind: 'advise'; note: string }> {
  const verb = VERBS.find(([re]) => re.test(instruction.trim()));
  if (!verb) return { kind: 'advise', note: 'Say approve, reject, ask for more information or revoke, and which request.' };
  const action = verb[1];
  const candidates = action === 'access.revoke' ? await activeGrants(req) : await waitingOn(req);
  const picked = pickRequest(instruction, candidates);
  if (picked === 'ambiguous') return { kind: 'advise', note: 'More than one request matches; name the person or the access, or open the request.' };
  if (!picked) {
    return { kind: 'advise', note: action === 'access.revoke' ? 'No active grant you can see matches those words.' : candidates.length ? 'No request waiting on you matches those words.' : 'Nothing is waiting on your decision.' };
  }
  const def = accessAction(action)!;
  const args: Rec = { requestId: picked.id };
  const reason = reasonIn(instruction, action);
  if (reason && def.needsReason) args[def.needsReason.field] = reason;
  return { kind: 'proposal', ...await checkAccessOperations(req, [{ action, args }]) };
}

export interface AppliedAccessOperation { n: number; action: string; line: string; ok: boolean; said: string }

/** Each checked operation sent into its own route as the person; a refusal or a missing reason is not sent. */
export async function applyAccessOperations(req: Request, operations: CheckedAccessOperation[]): Promise<AppliedAccessOperation[]> {
  const results: AppliedAccessOperation[] = [];
  for (const op of operations) {
    if (op.refusal) { results.push({ n: op.n, action: op.action, line: op.line, ok: false, said: op.refusal }); continue; }
    if (op.needsReason) { results.push({ n: op.n, action: op.action, line: op.line, ok: false, said: `${op.needsReason.ask}. Nothing was changed.` }); continue; }
    const id = encodeURIComponent(String(op.args['requestId']));
    let call;
    if (op.action === 'access.revoke') call = { path: `/requests/${id}/revoke`, body: { reason: op.args['reason'] } };
    else {
      const r = await readAs(req, `/requests/${id}`) as Presented | null;
      const step = r ? currentStep(r) : null;
      if (!step) { results.push({ n: op.n, action: op.action, line: op.line, ok: false, said: 'This request has no step waiting on a decision now.' }); continue; }
      const decision = op.action === 'access.approve' ? 'approve' : op.action === 'access.reject' ? 'reject' : 'info';
      const comment = op.args['reason'] ?? op.args['question'];
      call = { path: `/requests/${id}/steps/${step.step}/decide`, body: { decision, ...(comment ? { comment } : {}) } };
    }
    const out = await dispatchAs(req, { router: 'access', method: 'POST', ...call });
    const ok = out.status >= 200 && out.status < 300;
    const error = (out.body as { error?: unknown } | null)?.error;
    results.push({ n: op.n, action: op.action, line: op.line, ok, said: ok ? 'Done.' : typeof error === 'string' ? error : `Refused (${out.status}).` });
  }
  return results;
}

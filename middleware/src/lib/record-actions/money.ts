// Money as an act (Budgets and My spend): a short instruction in the composer
// becomes a proposal of typed money operations, the person applies it, and
// every applied change is logged with who made it and the words it came from.
//
//   owner   "the budget this month is 600"            plan.total
//           "reserve 50 for the nightly bots"          plan.floor
//           "give Nora 25 this month" / "give Nora 10 more"      person.set / person.adjust
//           "give Auth Migration 90"                   initiative.set
//           "move 30 from Alex to the migration initiative"      two adjusts
//           "cut Data Lake by 5" / "lower Nora to 15"   adjust / set
//           "approve Nora's request"                   request.decide
//           "decline Eli's request because …"          request.decide (a reason is asked for)
//   anyone  "I need 20 more for this run"              request.create
//
// The deterministic mapper answers here (as lib/record-actions/mapper.ts does
// for initiative records under the mock); nothing is written until Apply. An
// allocation is applied through its own route (PUT /api/user-budgets/:id, PUT
// /api/budgets/:id) dispatched as the person, so the self-budget refusal, the
// program-owner scope and ManageBudgets decide exactly as they do for a click.

import type { Request } from 'express';
import { isAllowed, resolveSession } from '../authz.js';
import type { Session } from '../session.js';
import { dispatchInto } from './dispatch.js';
import { listBudgets } from '../../providers/budgets.js';
import { getUserBudget } from '../../providers/user-budgets.js';
import { listUsers } from '../../providers/identity.js';
import { exec } from '../../providers/aurora.js';
import { config } from '../../config.js';
import { graphPeople, graphTeams } from '../../mock/people.js';
import {
  createRequest, decideRequest, getPlan, getRequest, listRequests, recordChange, setPlan, periodKeyOf,
} from '../../providers/money-plan.js';

type Rec = Record<string, unknown>;
const money = (n: number): string => `$${n.toFixed(n % 1 === 0 ? 0 : 2)}`;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const ORG_WIDE = ['org-leader', 'hr-admin', 'admin'];

export type MoneyActionName =
  | 'plan.total' | 'plan.floor' | 'person.set' | 'person.adjust' | 'initiative.set' | 'initiative.adjust'
  | 'request.decide' | 'request.create';

export interface MoneyOperation { action: MoneyActionName; args: Rec }
export interface CheckedMoneyOperation extends MoneyOperation {
  n: number;
  line: string;
  refusal?: string;
  needsReason?: { field: string; ask: string };
}
export type MoneyProposal =
  | { kind: 'advise'; note: string }
  | { kind: 'proposal'; operations: CheckedMoneyOperation[]; dropped: Array<{ n: number; reason: string }> };

// ─── names ───────────────────────────────────────────────────────────────────

interface Named { id: string; name: string }
const norm = (s: string): string => s.toLowerCase().replace(/[’']s\b/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['the', 'initiative', 'project', 'team', 'budget', 'for', 'to', 'this', 'month', 'a', 'an', 'of', 'my', 'more']);

/** The one record a phrase names, `ambiguous` with the candidates, or null. */
export function pick(phrase: string, candidates: readonly Named[]): Named | { ambiguous: Named[] } | null {
  const p = norm(phrase);
  if (!p) return null;
  const exact = candidates.filter((c) => norm(c.name) === p || c.id.toLowerCase() === p);
  if (exact.length === 1) return exact[0]!;
  const words = p.split(' ').filter((w) => !STOP.has(w));
  if (!words.length) return null;
  const hits = candidates.filter((c) => { const n = norm(c.name).split(' '); return words.every((w) => n.some((x) => x.startsWith(w))); });
  if (hits.length === 1) return hits[0]!;
  if (hits.length > 1) return { ambiguous: hits };
  return null;
}

interface Team extends Named { memberUserIds: string[] }
interface Directory { people: Named[]; initiatives: Named[]; teams: Team[] }

/** Org-graph teams with the members who hold an account (only they can hold a budget). */
async function teams(users: Array<{ id: string; personId: string | null }>): Promise<Team[]> {
  const byPerson = new Map(users.filter((u) => u.personId).map((u) => [u.personId!, u.id]));
  try {
    if (config.mock.aurora) {
      const people = graphPeople.rows();
      return graphTeams.rows().map((t) => ({
        id: t.id, name: t.name,
        memberUserIds: people.filter((p) => p.department === t.name).map((p) => byPerson.get(p.id)).filter((x): x is string => Boolean(x)),
      }));
    }
    const rows = await exec(`SELECT t.id, t.name, array_to_string(array_agg(tm.person_id), ',') AS members
                               FROM teams t LEFT JOIN team_memberships tm ON tm.team_id = t.id GROUP BY t.id, t.name`);
    return rows.map((r) => ({
      id: String(r['id']), name: String(r['name']),
      memberUserIds: String(r['members'] ?? '').split(',').map((p) => byPerson.get(p)).filter((x): x is string => Boolean(x)),
    }));
  } catch { return []; }
}
async function directory(): Promise<Directory> {
  const [users, budgets] = await Promise.all([listUsers().catch(() => []), listBudgets().catch(() => [])]);
  return {
    teams: await teams(users),
    people: users.filter((u) => (u.grants['orgiq'] ?? []).length > 0).map((u) => ({ id: u.id, name: u.displayName })),
    initiatives: budgets.map((b) => ({ id: b.orgProjectId, name: b.orgProjectName ?? b.orgProjectId })),
  };
}

/** A person or an initiative: initiatives win a tie only when the phrase says "initiative". */
function subject(phrase: string, d: Directory): { kind: 'person' | 'initiative'; named: Named } | { ambiguous: string } | null {
  const saysInitiative = /\b(initiative|project)\b/i.test(phrase);
  const person = saysInitiative ? null : pick(phrase, d.people);
  const initiative = pick(phrase, d.initiatives);
  const one = (x: ReturnType<typeof pick>): Named | null => (x && !('ambiguous' in x) ? x : null);
  if (one(person) && !one(initiative)) return { kind: 'person', named: one(person)! };
  if (one(initiative) && !one(person)) return { kind: 'initiative', named: one(initiative)! };
  const options = [
    ...(person && 'ambiguous' in person ? person.ambiguous : one(person) ? [one(person)!] : []),
    ...(initiative && 'ambiguous' in initiative ? initiative.ambiguous : one(initiative) ? [one(initiative)!] : []),
  ];
  if (options.length) return { ambiguous: `"${phrase}" could be ${options.map((o) => o.name).join(', ')}. Say which one.` };
  return null;
}

// ─── the mapper ──────────────────────────────────────────────────────────────

const AMT = String.raw`\$?(\d+(?:\.\d{1,2})?)`;

/** What the instruction asks, as operations; a string is a line of advice instead. */
export async function mapMoneyInstruction(text: string, session: Session): Promise<MoneyOperation[] | string> {
  const t = text.trim().replace(/[.!]+$/, '');
  const d = await directory();
  let m: RegExpMatchArray | null;

  if ((m = t.match(new RegExp(String.raw`^(?:please\s+)?(?:i\s+need|i'?d\s+like|can\s+i\s+(?:have|get)|ask\s+for|request)\s+(?:an?\s+)?(?:extra\s+)?${AMT}\s*(?:more|extra|dollars)?(?:\s+(?:more|extra))?(?:\s+(?:for|on)\s+(.+))?$`, 'i')))) {
    return [{ action: 'request.create', args: { amountUsd: Number(m[1]), reason: t, forPhrase: m[2]?.trim() ?? null } }];
  }
  if ((m = t.match(new RegExp(String.raw`^(?:set\s+)?(?:the\s+)?(?:total|budget|money)(?:\s+(?:for\s+)?this\s+(?:month|period))?\s+(?:is|to|at|=)\s+${AMT}`, 'i')))
    || (m = t.match(new RegExp(String.raw`^(?:set\s+)?this\s+month(?:'s)?\s+(?:total\s+|budget\s+)?(?:is|to|at)\s+${AMT}`, 'i')))) {
    return [{ action: 'plan.total', args: { amountUsd: Number(m[1]), said: t } }];
  }
  if ((m = t.match(new RegExp(String.raw`^(?:reserve|keep|hold back|set aside)\s+${AMT}\s+(?:for|to)\s+(?:the\s+)?(?:\w+\s+)?(?:bots?|maintenance|floor|crons?)`, 'i')))
    || (m = t.match(new RegExp(String.raw`^(?:set\s+)?(?:the\s+)?(?:floor|reserve|bots'? floor|maintenance floor)\s+(?:is|to|at)\s+${AMT}`, 'i')))) {
    return [{ action: 'plan.floor', args: { amountUsd: Number(m[1]), said: t } }];
  }
  if ((m = t.match(new RegExp(String.raw`^move\s+${AMT}\s+from\s+(.+?)\s+to\s+(.+)$`, 'i')))) {
    const amount = Number(m[1]);
    const from = subject(m[2]!, d);
    const to = subject(m[3]!, d);
    if (!from) return `I could not find "${m[2]}" among the people and initiatives with a budget.`;
    if (!to) return `I could not find "${m[3]}" among the people and initiatives with a budget.`;
    if ('ambiguous' in from) return from.ambiguous;
    if ('ambiguous' in to) return to.ambiguous;
    return [
      { action: `${from.kind}.adjust` as MoneyActionName, args: { id: from.named.id, name: from.named.name, deltaUsd: -amount, said: t } },
      { action: `${to.kind}.adjust` as MoneyActionName, args: { id: to.named.id, name: to.named.name, deltaUsd: amount, said: t } },
    ];
  }
  if ((m = t.match(new RegExp(String.raw`^(?:give|allocate|add|top up)\s+(.+?)\s+(?:an?\s+(?:extra|more)\s+)?${AMT}(\s+(?:more|extra))?(?:\s+(?:this\s+month|for\s+the\s+month|a\s+month))?$`, 'i')))
    || (m = t.match(new RegExp(String.raw`^(?:add|allocate)\s+${AMT}\s+(?:more\s+)?(?:to|for)\s+(.+)$`, 'i')))) {
    const reversed = /^(?:add|allocate)\s+\$?\d/i.test(t);
    const phrase = reversed ? m[2]! : m[1]!;
    const amount = Number(reversed ? m[1] : m[2]);
    const more = reversed ? /^add/i.test(t) : Boolean(m[3]) || /\b(extra|more)\b/i.test(t) || /^(add|top up)/i.test(t);
    if (/\bteam\b/i.test(phrase)) {
      const team = pick(phrase.replace(/\bteam\b/i, ''), d.teams);
      if (!team) return `I could not find a team called "${phrase}". Teams: ${d.teams.map((x) => x.name).join(', ')}.`;
      if ('ambiguous' in team) return `"${phrase}" could be ${team.ambiguous.map((x) => x.name).join(' or ')}. Say which.`;
      const members = (team as Team).memberUserIds.map((id) => d.people.find((p) => p.id === id)).filter((x): x is Named => Boolean(x));
      if (!members.length) return `Nobody on ${team.name} has an account yet, so there is no one to hold the money. Give it to an initiative instead.`;
      // A team holds no budget of its own: its share goes to each member's budget, split evenly, on separate lines.
      const share = r2(amount / members.length);
      return members.map((p) => ({ action: 'person.adjust' as const, args: { id: p.id, name: p.name, deltaUsd: share, said: t } }));
    }
    const who = subject(phrase, d);
    if (!who) return `I could not find "${phrase}" among the people and initiatives. Name a person or an initiative.`;
    if ('ambiguous' in who) return who.ambiguous;
    return [more
      ? { action: `${who.kind}.adjust` as MoneyActionName, args: { id: who.named.id, name: who.named.name, deltaUsd: amount, said: t } }
      : { action: `${who.kind}.set` as MoneyActionName, args: { id: who.named.id, name: who.named.name, amountUsd: amount, said: t } }];
  }
  if ((m = t.match(new RegExp(String.raw`^(?:cut|lower|reduce|drop|trim)\s+(.+?)\s+(by|to)\s+${AMT}$`, 'i')))) {
    const who = subject(m[1]!, d);
    if (!who) return `I could not find "${m[1]}" among the people and initiatives.`;
    if ('ambiguous' in who) return who.ambiguous;
    const amount = Number(m[3]);
    return [m[2]!.toLowerCase() === 'by'
      ? { action: `${who.kind}.adjust` as MoneyActionName, args: { id: who.named.id, name: who.named.name, deltaUsd: -amount, said: t } }
      : { action: `${who.kind}.set` as MoneyActionName, args: { id: who.named.id, name: who.named.name, amountUsd: amount, said: t } }];
  }
  if ((m = t.match(/^(approve|accept|grant|ok|decline|reject|refuse|deny)\s+(.+?)(?:[’']s)?\s+(?:request|ask)(?:\s+for\s+\$?\d+(?:\.\d+)?)?(?:\s*(?:because|as|:|,)\s*(.+))?$/i))) {
    const pending = (await listRequests()).filter((r) => r.status === 'pending');
    const people = d.people.filter((p) => pending.some((r) => r.requesterId === p.id));
    const who = pick(m[2]!, people);
    if (!who) return pending.length ? `No request from "${m[2]}" is waiting. Waiting: ${pending.map((r) => `${d.people.find((p) => p.id === r.requesterId)?.name ?? 'someone'} (${money(r.amountUsd)})`).join(', ')}.` : 'No request for money is waiting.';
    if ('ambiguous' in who) return `"${m[2]}" could be ${who.ambiguous.map((w) => w.name).join(' or ')}. Say which.`;
    const theirs = pending.filter((r) => r.requesterId === who.id);
    const approve = /^(approve|accept|grant|ok)/i.test(m[1]!);
    return theirs.map((r) => ({ action: 'request.decide' as const, args: { requestId: r.id, decision: approve ? 'approved' : 'declined', reason: m![3]?.trim() ?? null, name: who.name, amountUsd: r.amountUsd } }));
  }
  void session;
  return 'I can set the month\'s total ("the budget this month is 600"), reserve the bots\' floor ("reserve 50 for the nightly bots"), give or move money ("give Nora 25", "move 30 from Data Lake to Auth Migration"), decide a request ("approve Nora\'s request"), or ask for more ("I need 20 more for this run").';
}

// ─── checking ────────────────────────────────────────────────────────────────

async function mayManage(session: Session): Promise<boolean> { return isAllowed(session, 'ManageBudgets'); }
const orgWide = (session: Session): boolean => ORG_WIDE.includes(session.role);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

async function currentPerson(id: string): Promise<number> { return (await getUserBudget(id))?.allocatedUsd ?? 0; }
async function currentInitiative(id: string): Promise<number> { return (await listBudgets()).find((b) => b.orgProjectId === id)?.allocatedUsd ?? 0; }

/** Each operation in one plain line, with what this person cannot do said plainly. Writes nothing. */
export async function checkMoneyOperations(req: Request, raw: unknown[]): Promise<{ operations: CheckedMoneyOperation[]; dropped: Array<{ n: number; reason: string }> }> {
  const session = resolveSession(req);
  const operations: CheckedMoneyOperation[] = [];
  const dropped: Array<{ n: number; reason: string }> = [];
  if (!session) return { operations, dropped: [{ n: 1, reason: 'not signed in' }] };
  const manage = await mayManage(session);
  const plan = await getPlan();
  for (const [i, op] of raw.entries()) {
    const n = i + 1;
    const o = op as MoneyOperation;
    const a = (o?.args ?? {}) as Rec;
    const name = typeof a['name'] === 'string' ? a['name'] : 'them';
    switch (o?.action) {
      case 'plan.total': case 'plan.floor': {
        const amount = num(a['amountUsd']);
        if (amount == null || amount < 0) { dropped.push({ n, reason: 'an amount of zero or more is needed' }); continue; }
        const was = o.action === 'plan.total' ? plan.totalUsd : plan.floorUsd;
        const what = o.action === 'plan.total' ? 'this month\'s total' : 'the reserved floor for necessary bots';
        operations.push({
          n, action: o.action, args: { amountUsd: amount, said: a['said'] ?? null },
          line: `Set ${what} to ${money(amount)}${was != null ? ` (now ${money(was)})` : ''}`,
          ...(!manage || !orgWide(session) ? { refusal: 'Only an org leader sets the month\'s total and the bots\' floor.' } : {}),
        });
        break;
      }
      case 'person.set': case 'person.adjust': case 'initiative.set': case 'initiative.adjust': {
        const id = typeof a['id'] === 'string' ? a['id'] : null;
        if (!id) { dropped.push({ n, reason: 'no person or initiative named' }); continue; }
        const isPerson = o.action.startsWith('person');
        const now = isPerson ? await currentPerson(id) : await currentInitiative(id);
        const delta = num(a['deltaUsd']);
        const to = o.action.endsWith('.set') ? num(a['amountUsd']) : delta == null ? null : r2(now + delta);
        if (to == null) { dropped.push({ n, reason: 'no amount' }); continue; }
        const self = isPerson && (session.sub === id || session.act?.sub === id);
        const refusal = !manage ? 'Setting budgets needs the ManageBudgets permission; ask your budget holder.'
          : self ? 'Nobody sets their own budget. Ask for more instead ("I need 20 more for …").'
            : to < 0 ? `${name} has only ${money(now)}; that would take it below zero.`
              : undefined;
        operations.push({
          n, action: o.action, args: { id, name, amountUsd: to, fromUsd: now, said: a['said'] ?? null },
          line: delta != null && o.action.endsWith('.adjust')
            ? `${delta >= 0 ? 'Add' : 'Take'} ${money(Math.abs(delta))} ${delta >= 0 ? 'to' : 'from'} ${name}'s budget (${money(now)} → ${money(to)})`
            : `Set ${name}'s monthly budget to ${money(to)} (now ${money(now)})`,
          ...(refusal ? { refusal } : {}),
        });
        break;
      }
      case 'request.decide': {
        const r = typeof a['requestId'] === 'string' ? await getRequest(a['requestId']) : null;
        if (!r || r.status !== 'pending') { dropped.push({ n, reason: 'that request is no longer waiting' }); continue; }
        const approve = a['decision'] === 'approved';
        const reason = typeof a['reason'] === 'string' && a['reason'].trim() ? a['reason'].trim() : null;
        const { displayNameForSubject } = await import('../../providers/identity.js');
        const name = displayNameForSubject(r.requesterId) ?? 'their';
        const selfReq = session.sub === r.requesterId;
        operations.push({
          n, action: 'request.decide', args: { requestId: r.id, decision: approve ? 'approved' : 'declined', reason },
          line: approve
            ? `Approve ${name}'s request for ${money(r.amountUsd)} and add it to their budget`
            : `Decline ${name}'s request for ${money(r.amountUsd)}${reason ? `: "${reason}"` : ''}`,
          ...(!manage ? { refusal: 'Deciding a request needs the ManageBudgets permission.' } : selfReq ? { refusal: 'Nobody decides their own request.' } : {}),
          ...(!approve && !reason ? { needsReason: { field: 'reason', ask: `Why decline ${name}'s request? They will read this.` } } : {}),
        });
        break;
      }
      case 'request.create': {
        const amount = num(a['amountUsd']);
        if (amount == null || amount <= 0 || amount > 10_000) { dropped.push({ n, reason: 'an amount between $0 and $10,000 is needed' }); continue; }
        const forPhrase = typeof a['forPhrase'] === 'string' ? a['forPhrase'] : null;
        operations.push({
          n, action: 'request.create', args: { amountUsd: amount, reason: typeof a['reason'] === 'string' ? a['reason'] : '', forPhrase, forLabel: a['forLabel'] ?? null, forHref: a['forHref'] ?? null },
          line: `Ask your budget holder for ${money(amount)} more this month${forPhrase ? ` for ${forPhrase}` : ''}`,
        });
        break;
      }
      default:
        dropped.push({ n, reason: `"${String(o?.action)}" is not a money action` });
    }
  }
  return { operations, dropped };
}

export async function proposeMoney(req: Request, instruction: string): Promise<MoneyProposal> {
  const session = resolveSession(req);
  if (!session) return { kind: 'advise', note: 'Sign in first.' };
  const mapped = await mapMoneyInstruction(instruction, session);
  if (typeof mapped === 'string') return { kind: 'advise', note: mapped };
  return { kind: 'proposal', ...(await checkMoneyOperations(req, mapped)) };
}

// ─── applying ────────────────────────────────────────────────────────────────

export interface AppliedMoneyOperation { n: number; action: string; line: string; ok: boolean; said: string }

async function setAllocation(req: Request, kind: 'person' | 'initiative', id: string, amountUsd: number): Promise<{ ok: boolean; said: string }> {
  const router = kind === 'person'
    ? (await import('../../routes/user-budgets.js')).userBudgetsRouter
    : (await import('../../routes/budgets.js')).budgetsRouter;
  const out = await dispatchInto(req, router as never, { method: 'PUT', path: `/${encodeURIComponent(id)}`, body: { allocatedUsd: amountUsd } });
  if (out.status >= 200 && out.status < 300) return { ok: true, said: 'done' };
  return { ok: false, said: String((out.body as { error?: unknown } | null)?.error ?? `refused (${out.status})`) };
}

export async function applyMoneyOperations(req: Request, ops: CheckedMoneyOperation[]): Promise<AppliedMoneyOperation[]> {
  const session = resolveSession(req)!;
  const out: AppliedMoneyOperation[] = [];
  for (const op of ops) {
    if (op.refusal) { out.push({ n: op.n, action: op.action, line: op.line, ok: false, said: op.refusal }); continue; }
    const a = op.args;
    const said = typeof a['said'] === 'string' ? a['said'] : null;
    try {
      if (op.action === 'plan.total' || op.action === 'plan.floor') {
        const before = await getPlan();
        const amount = a['amountUsd'] as number;
        await setPlan(periodKeyOf(), op.action === 'plan.total' ? { totalUsd: amount } : { floorUsd: amount }, session.sub);
        await recordChange({
          subjectKind: op.action === 'plan.total' ? 'total' : 'floor', subjectId: null,
          subjectName: op.action === 'plan.total' ? 'This month' : 'Necessary bots',
          fromUsd: op.action === 'plan.total' ? before.totalUsd : before.floorUsd, toUsd: amount, said, actorId: session.sub,
        });
        out.push({ n: op.n, action: op.action, line: op.line, ok: true, said: 'done' });
      } else if (op.action.startsWith('person.') || op.action.startsWith('initiative.')) {
        const kind = op.action.startsWith('person') ? 'person' : 'initiative';
        const r = await setAllocation(req, kind, a['id'] as string, a['amountUsd'] as number);
        if (r.ok) {
          await recordChange({ subjectKind: kind, subjectId: a['id'] as string, subjectName: a['name'] as string, fromUsd: a['fromUsd'] as number, toUsd: a['amountUsd'] as number, said, actorId: session.sub });
        }
        out.push({ n: op.n, action: op.action, line: op.line, ...r });
      } else if (op.action === 'request.decide') {
        const r = await getRequest(a['requestId'] as string);
        if (!r || r.status !== 'pending') { out.push({ n: op.n, action: op.action, line: op.line, ok: false, said: 'it was decided already' }); continue; }
        const approve = a['decision'] === 'approved';
        const reason = typeof a['reason'] === 'string' && a['reason'].trim() ? a['reason'].trim() : null;
        if (!approve && !reason) { out.push({ n: op.n, action: op.action, line: op.line, ok: false, said: 'a decline needs a reason the person will read' }); continue; }
        let fromUsd: number | null = null;
        if (approve) {
          fromUsd = await currentPerson(r.requesterId);
          const set = await setAllocation(req, 'person', r.requesterId, r2(fromUsd + r.amountUsd));
          if (!set.ok) { out.push({ n: op.n, action: op.action, line: op.line, ...set }); continue; }
        }
        const decided = await decideRequest(r.id, approve ? 'approved' : 'declined', session.sub, reason);
        if (!decided) { out.push({ n: op.n, action: op.action, line: op.line, ok: false, said: 'it was decided already' }); continue; }
        const { displayNameForSubject } = await import('../../providers/identity.js');
        await recordChange({
          subjectKind: 'request', subjectId: r.requesterId, subjectName: displayNameForSubject(r.requesterId),
          fromUsd, toUsd: approve && fromUsd != null ? r2(fromUsd + r.amountUsd) : null,
          said: `${approve ? 'Approved' : 'Declined'} a request for ${money(r.amountUsd)}${reason ? `: ${reason}` : ''}`, actorId: session.sub,
        });
        await tell([r.requesterId], approve ? `Your request for ${money(r.amountUsd)} was approved` : `Your request for ${money(r.amountUsd)} was declined`,
          approve ? `${money(r.amountUsd)} was added to your budget this month.${reason ? ` ${reason}` : ''}` : reason ?? '');
        out.push({ n: op.n, action: op.action, line: op.line, ok: true, said: 'done' });
      } else if (op.action === 'request.create') {
        const forPhrase = typeof a['forPhrase'] === 'string' ? a['forPhrase'] : null;
        const created = await createRequest({
          requesterId: session.sub, amountUsd: a['amountUsd'] as number,
          reason: typeof a['reason'] === 'string' && a['reason'] ? a['reason'] : `More money for ${forPhrase ?? 'my work'} this month`,
          forLabel: typeof a['forLabel'] === 'string' ? a['forLabel'] : forPhrase,
          forHref: typeof a['forHref'] === 'string' && a['forHref'].startsWith('/') ? a['forHref'] : null,
        });
        const { notifyBudgetHolders } = await import('../fleet-alerts.js');
        const { displayNameForSubject } = await import('../../providers/identity.js');
        await notifyBudgetHolders(
          `${displayNameForSubject(session.sub) ?? 'Someone'} asks for ${money(created.amountUsd)} more`,
          created.reason, { kind: 'money-request', requestId: created.id },
        );
        out.push({ n: op.n, action: op.action, line: op.line, ok: true, said: 'sent to your budget holder' });
      }
    } catch (err) {
      out.push({ n: op.n, action: op.action, line: op.line, ok: false, said: (err as Error).message || 'the change failed' });
    }
  }
  return out;
}

async function tell(userIds: string[], title: string, body: string): Promise<void> {
  try {
    const { notify } = await import('../social-notify.js');
    await notify(userIds, { type: 'budget-alert', title, body, payload: { tenant: 'orgiq', kind: 'money-request' }, action: { label: 'Open my spend', href: '/iq/my-spend' } });
  } catch { /* the bell is best effort */ }
}

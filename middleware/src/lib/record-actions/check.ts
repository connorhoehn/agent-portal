// Ledger CO-2: check a proposed list of record actions, say who may do each,
// and apply them as the person through the existing routes.
//
// checkOperations: anything the model invents is dropped here, never applied:
// an unknown action, bad arguments, or a record that is not on this initiative
// (another initiative's item, or an id that does not exist, which reads the same
// so the answer does not reveal what is elsewhere).
//
// mayApply: the same authority check the route runs (registry `authority`),
// asked before Apply so the card says plainly what this person cannot do.
//
// applyOperations: each kept operation is sent into the existing route as the
// person (dispatch.ts), so the route's own gate and checks decide again at
// Apply; the record's history says the change came through the agent.

import type { Request } from 'express';
import type { Session } from '../session.js';
import { MAX_RECORD_OPERATIONS, missingReason, recordAction, statusWords, type ActionDef, type RecordNames } from './registry.js';
import { dispatchAs } from './dispatch.js';

type Rec = Record<string, unknown>;

export interface CheckedOperation {
  /** Position in the list the agent proposed, from 1. */
  n: number;
  action: string;
  args: Rec;
  line: string;
  /** The record it touches, for the card ("Work item", its title). */
  record: { type: 'work_item' | 'decision' | 'initiative' | 'sprint'; id: string | null; title: string };
  /** Set when this person may not do it: the plain reason. Apply skips it. */
  refusal?: string;
  /** The reason the route requires is missing: the card asks for it in place, and Apply refuses until it is given. */
  needsReason?: { field: string; ask: string };
  /**
   * The value this operation changes, as it read when the operation was checked (a status, a name, a decision's
   * state). Apply compares it with the record now: a record changed underneath is stale and nothing is written;
   * it is also what an Undo puts back. Absent for an action that makes a new record.
   */
  before?: unknown;
}

export interface DroppedOperation { n: number; action: string; reason: string }

export interface CheckResult { operations: CheckedOperation[]; dropped: DroppedOperation[] }

const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

async function namesFor(def: ActionDef, args: Rec, initiativeId: string): Promise<RecordNames | string> {
  const target = def.target(args, initiativeId);
  if (!target) return {};
  if (target.type === 'work_item') {
    const item = await (await import('../../providers/work-items.js')).getWorkItem(target.id);
    if (!item || item.projectId !== initiativeId) return 'that work item is not on this initiative (it was removed, or moved to another initiative)';
    if (def.name === 'work_item.create_story' && item.type !== 'epic') return `"${item.title}" is not an epic; a story goes under an epic`;
    const names: RecordNames = { workItem: { id: item.id, title: item.title, type: item.type, projectId: item.projectId } };
    if (def.name === 'work_item.set_assignee' && typeof args['assigneeId'] === 'string') {
      const project = await (await import('../../providers/projects.js')).getProject(initiativeId);
      const person = project?.contributors.find((c) => c.personId === args['assigneeId']);
      if (person) names.other = { id: person.personId, title: person.name };
    }
    if (def.name === 'sprint.add_item' || def.name === 'sprint.remove_item') {
      const sprint = await sprintOf(String(args['sprintId']), initiativeId);
      if (typeof sprint === 'string') return sprint;
      if (def.name === 'sprint.add_item' && sprint.status === 'done') return `sprint "${sprint.name}" has ended; put the item in the active or a planned sprint`;
      if (def.name === 'sprint.add_item' && item.sprintId === sprint.id) return `"${item.title}" is already in sprint "${sprint.name}"`;
      if (def.name === 'sprint.remove_item' && item.sprintId !== sprint.id) return `"${item.title}" is not in sprint "${sprint.name}"`;
      names.sprint = sprint;
    }
    if (def.name === 'work_item.link_decision') {
      // W-16: the decision linked as context must be one of this initiative's.
      const decision = await (await import('../../providers/decisions.js')).getDecision(String(args['decisionId']));
      if (!decision || decision.projectId !== initiativeId) return 'that decision is not on this initiative';
      names.other = { id: decision.id, title: decision.topic };
    }
    return names;
  }
  if (target.type === 'decision') {
    const decision = await (await import('../../providers/decisions.js')).getDecision(target.id);
    if (!decision || decision.projectId !== initiativeId) return 'that decision is not on this initiative (it was removed, or belongs to another initiative)';
    if (args['optionId'] && !decision.options.some((o) => o.id === args['optionId'])) return `the decision "${decision.topic}" does not offer that option`;
    return { decision: { id: decision.id, title: decision.topic, projectId: initiativeId, options: decision.options.map((o) => ({ id: o.id, label: o.label })) } };
  }
  if (target.type === 'sprint') {
    const sprint = await sprintOf(target.id, initiativeId);
    if (typeof sprint === 'string') return sprint;
    if (def.name === 'sprint.start' && sprint.status !== 'planned') return `sprint "${sprint.name}" is ${sprint.status === 'done' ? 'already over' : 'already running'}`;
    if (def.name === 'sprint.complete' && sprint.status !== 'active') return `sprint "${sprint.name}" is not running`;
    return { sprint };
  }
  if (target.id !== initiativeId) return 'only this initiative can be changed from its page';
  const project = await (await import('../../providers/projects.js')).getProject(initiativeId);
  if (!project) return 'no such initiative';
  if (def.name === 'initiative.set_owner') {
    // W-16: the lead is one of the initiative's own people, as the owner control offers them.
    const person = project.contributors.find((c) => c.personId === args['ownerId']);
    if (!person) return 'the person named is not one of this initiative\'s people';
    return { initiative: { id: initiativeId, name: project.name }, other: { id: person.personId, title: person.name } };
  }
  return { initiative: { id: initiativeId, name: project.name } };
}

/** One of this initiative's sprints, or why not. */
async function sprintOf(sprintId: string, initiativeId: string): Promise<{ id: string; name: string; status: string } | string> {
  const sprint = await (await import('../../providers/sprints.js')).getSprint(sprintId).catch(() => null);
  if (!sprint || sprint.orgProjectId !== initiativeId) return 'that sprint is not on this initiative';
  return { id: sprint.id, name: sprint.name, status: sprint.status };
}

/** Keep the operations that name a registered action, with valid arguments, on a record of this initiative. */
export async function checkOperations(raw: unknown, initiativeId: string): Promise<CheckResult> {
  const list = Array.isArray(raw) ? raw : [];
  const operations: CheckedOperation[] = [];
  const dropped: DroppedOperation[] = [];
  for (const [i, op] of list.entries()) {
    const n = i + 1;
    const name = isObj(op) ? op['action'] : undefined;
    if (n > MAX_RECORD_OPERATIONS) { dropped.push({ n, action: String(name ?? ''), reason: `at most ${MAX_RECORD_OPERATIONS} changes at once` }); continue; }
    const def = recordAction(name);
    if (!def || !isObj(op)) { dropped.push({ n, action: String(name ?? ''), reason: 'not something the agent can do here' }); continue; }
    const args = isObj(op['args']) ? op['args'] : {};
    // A missing reason is asked for, not dropped: parse with a stand-in to check the rest, then take it out again.
    const missing = missingReason(def, args);
    const parsed = def.parse(missing ? { ...args, [missing.field]: 'reason to come' } : args);
    if (!parsed.ok) { dropped.push({ n, action: def.name, reason: parsed.error }); continue; }
    if (missing) delete parsed.value[missing.field];
    const names = await namesFor(def, parsed.value, initiativeId);
    if (typeof names === 'string') { dropped.push({ n, action: def.name, reason: names }); continue; }
    const target = def.target(parsed.value, initiativeId);
    const created = parsed.value['statement'] ?? parsed.value['title'] ?? parsed.value['name'];
    const title = def.creates && created != null ? String(created)
      : names.workItem?.title ?? names.decision?.title ?? names.sprint?.name ?? names.initiative?.name ?? String(created ?? '');
    const before = def.creates ? undefined : await currentValue(def.name, parsed.value, initiativeId);
    operations.push({
      n, action: def.name, args: parsed.value, line: def.line(parsed.value, names),
      record: { type: def.record, id: def.creates ? null : target?.id ?? null, title },
      ...(missing ? { needsReason: missing } : {}),
      ...(before !== undefined ? { before } : {}),
    });
  }
  return { operations, dropped };
}

type Capture = { status: number; body: Rec | null };
const capture = (): { res: { status: (n: number) => { json: (b: unknown) => void } }; out: Capture } => {
  const out: Capture = { status: 200, body: null };
  return { out, res: { status: (n) => ({ json: (b) => { out.status = n; out.body = isObj(b) ? b : null; } }) } };
};

const ROLE_WORDS: Record<string, string> = { 'org-leader': 'an org leader', member: 'a member', sme: 'an SME', 'hr-admin': 'an HR admin', admin: 'an admin', 'program-owner': 'a program owner' };
const roleWords = (role: string | undefined): string => (role && ROLE_WORDS[role]) ?? `your role${role ? ` (${role})` : ''}`;

/** The refusal in plain words, from a route's (or a check's) answer body. */
export function plainRefusal(body: Rec | null, session: Session | null, doing: string): string {
  const error = typeof body?.['error'] === 'string' ? body['error'] : '';
  if (!error || error === 'Forbidden') return `As ${roleWords(session?.role)} you cannot ${doing}.`;
  const sentence = error.charAt(0).toUpperCase() + error.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

const DOING: Record<string, string> = {
  'work_item.set_status': 'change this work item', 'work_item.set_priority': 'change this work item', 'work_item.set_title': 'change this work item',
  'work_item.set_description': 'change this work item', 'work_item.set_labels': 'change this work item', 'work_item.set_assignee': 'change this work item',
  'work_item.create_story': 'add work to this initiative', 'decision.raise': 'raise decisions here', 'decision.decide': 'decide this decision',
  'decision.reopen': 'reopen this decision', 'initiative.rename': 'rename this initiative', 'initiative.close': 'close this initiative',
  'initiative.reopen': 'reopen this initiative', 'work_item.create_epic': 'add work to this initiative',
  'work_item.add_note': 'add notes on this initiative', 'work_item.link_decision': 'change this work item\'s brief',
  'sprint.create': 'start sprints on this initiative', 'initiative.set_owner': 'change this initiative\'s lead',
  'sprint.add_item': 'plan sprints on this initiative', 'sprint.remove_item': 'plan sprints on this initiative',
  'sprint.start': 'start sprints on this initiative', 'sprint.complete': 'complete sprints on this initiative', 'sprint.update': 'change sprints on this initiative',
};
const FIELD: Record<string, string> = {
  'work_item.set_status': 'status', 'work_item.set_priority': 'priority', 'work_item.set_title': 'title',
  'work_item.set_description': 'description', 'work_item.set_labels': 'labels', 'work_item.set_assignee': 'assigneeId',
};

/**
 * May this person do it? The check the route itself runs (the registry's
 * `authority`), asked without writing anything. Null: yes. A string: the plain
 * reason they cannot. The route asks again at Apply.
 */
export async function mayApply(session: Session | null, op: CheckedOperation, initiativeId: string): Promise<string | null> {
  const { isAllowed } = await import('../authz.js');
  const doing = DOING[op.action] ?? 'do that';
  const no = (body: Rec | null = null) => plainRefusal(body, session, doing);
  if (!session) return no();
  const field = FIELD[op.action];
  if (field) {
    if (!await isAllowed(session, 'ViewWorkItems')) return no();
    const item = await (await import('../../providers/work-items.js')).getWorkItem(String(op.args['workItemId']));
    if (!item) return 'That work item is gone.';
    const { itemEditAllowed } = await import('../work-item-edit.js');
    const c = capture();
    return await itemEditAllowed({ session }, c.res, item, [field]) ? null : no(c.out.body);
  }
  if (op.action.startsWith('sprint.')) {
    // The sprint route's own checks: ManageSprints, then requireInitiativeSteward (stewardsInitiative).
    if (!await isAllowed(session, 'ManageSprints')) return no();
    const { stewardsInitiative } = await import('../initiative-scope.js');
    return await stewardsInitiative(session, initiativeId) ? null : 'You can only start sprints on initiatives you own or contribute to.';
  }
  if (op.action === 'work_item.add_note' || op.action === 'work_item.link_decision' || op.action === 'work_item.create_epic' || op.action === 'initiative.set_owner') {
    // The route's gate (ViewWorkItems for a note, DispatchAgentRun for the rest), then its requireInitiativeScope.
    if (!await isAllowed(session, op.action === 'work_item.add_note' ? 'ViewWorkItems' : 'DispatchAgentRun')) return no();
    const { requireInitiativeScope } = await import('../initiative-scope.js');
    const c = capture();
    const scope = { 'work_item.add_note': 'comment', 'work_item.link_decision': 'link decisions', 'work_item.create_epic': 'create work', 'initiative.set_owner': 'change the owner of' }[op.action];
    return await requireInitiativeScope({ session }, c.res, initiativeId, { action: scope }) ? null : no(c.out.body);
  }
  if (op.action === 'work_item.create_story' || op.action === 'decision.raise') {
    if (!await isAllowed(session, op.action === 'decision.raise' ? 'RaiseDecision' : 'DispatchAgentRun')) return no();
    const { requireInitiativeScope } = await import('../initiative-scope.js');
    const c = capture();
    return await requireInitiativeScope({ session }, c.res, initiativeId, { action: op.action === 'decision.raise' ? 'raise decisions' : 'create work' }) ? null : no(c.out.body);
  }
  if (op.action === 'decision.decide' || op.action === 'decision.reopen') {
    const decision = await (await import('../../providers/decisions.js')).getDecision(String(op.args['decisionId']));
    if (!decision) return 'That decision is gone.';
    const { mayDecideDecision } = await import('../decision-authority.js');
    const verdict = await mayDecideDecision(session, decision);
    if (!verdict.ok || !await isAllowed(session, 'DecideDecision', { decidesThis: verdict.decidesThis })) {
      return 'Only its decider, the initiative\'s owner or an org leader can decide or reopen this decision.';
    }
    return null;
  }
  const { initiativeManageFor } = await import('../initiative-manage.js');
  const manage = await initiativeManageFor(session, initiativeId);
  if (op.action === 'initiative.rename') return manage.edit ? null : 'Only the initiative\'s people who can dispatch work can rename it.';
  return manage.close ? null : 'Only the initiative\'s owner or an org-wide role can close or reopen it.';
}

export interface AppliedOperation {
  n: number;
  action: string;
  line: string;
  ok: boolean;
  /** Plain words: what happened, or why it was refused. */
  said: string;
  /** The record it made or changed. */
  recordId?: string | null;
  /** Set when nothing was written because this record changed after the proposal: ask again for a fresh one. */
  stale?: true;
  /** The operation that puts this change back (Undo sends it to apply), when the change can be undone. */
  undo?: { action: string; args: Rec; before: unknown };
}

export interface ApplyOutcome {
  results: AppliedOperation[];
  /** Whether anything was written. False: every change was refused before any write, or rolled back. */
  applied: boolean;
  /** At least one record changed after the proposal was made; nothing was written. */
  stale?: true;
}

/** The value an action changes on its record, as it reads now; undefined for an action that changes no single value. */
export async function currentValue(action: string, args: Rec, initiativeId: string): Promise<unknown> {
  const field = FIELD[action];
  if (field) {
    const item = await (await import('../../providers/work-items.js')).getWorkItem(String(args['workItemId']));
    return item ? (item as unknown as Rec)[field] ?? null : undefined;
  }
  if (action === 'sprint.add_item' || action === 'sprint.remove_item') {
    const item = await (await import('../../providers/work-items.js')).getWorkItem(String(args['workItemId']));
    return item ? item.sprintId ?? null : undefined;
  }
  if (action === 'sprint.start' || action === 'sprint.complete' || action === 'sprint.update') {
    const sprint = await (await import('../../providers/sprints.js')).getSprint(String(args['sprintId'])).catch(() => null);
    if (!sprint) return undefined;
    if (action !== 'sprint.update') return sprint.status;
    const now: Rec = {};
    for (const k of ['name', 'goal', 'startsOn', 'endsOn'] as const) if (args[k] !== undefined) now[k] = sprint[k] ?? null;
    return now;
  }
  if (action === 'decision.decide' || action === 'decision.reopen') {
    const decision = await (await import('../../providers/decisions.js')).getDecision(String(args['decisionId']));
    return decision ? decision.status : undefined;
  }
  if (action === 'initiative.rename' || action === 'initiative.close' || action === 'initiative.reopen' || action === 'initiative.set_owner') {
    const project = await (await import('../../providers/projects.js')).getProject(initiativeId);
    if (!project) return undefined;
    return action === 'initiative.rename' ? project.name : action === 'initiative.set_owner' ? project.ownerId ?? null : project.status ?? null;
  }
  return undefined;
}

const STALE_READS = new Set(['work_item.set_status', 'work_item.set_priority', 'work_item.set_title', 'initiative.rename', 'initiative.close', 'initiative.reopen', 'decision.decide', 'decision.reopen', 'sprint.start', 'sprint.complete']);
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const UNDO_REASON = 'Undoing a change made through the agent';

/** The operation that puts a just-made change back, or null when the change cannot be undone from here (a new record, a note, a link). */
function inverseOf(op: CheckedOperation): { action: string; args: Rec } | null {
  if (op.before === undefined) return null;
  const field = FIELD[op.action];
  if (field) {
    const args: Rec = { workItemId: op.args['workItemId'], [field]: op.before };
    if (op.action === 'work_item.set_status' && op.before === 'cancelled') args['cancelReason'] = UNDO_REASON;
    return { action: op.action, args };
  }
  if (op.action === 'sprint.add_item') {
    return op.before === null ? { action: 'sprint.remove_item', args: { workItemId: op.args['workItemId'], sprintId: op.args['sprintId'] } }
      : typeof op.before === 'string' ? { action: 'sprint.add_item', args: { workItemId: op.args['workItemId'], sprintId: op.before } } : null;
  }
  if (op.action === 'sprint.remove_item') return { action: 'sprint.add_item', args: { workItemId: op.args['workItemId'], sprintId: op.args['sprintId'] } };
  if (op.action === 'sprint.update' && op.before && typeof op.before === 'object') return { action: 'sprint.update', args: { sprintId: op.args['sprintId'], ...(op.before as Rec) } };
  if (op.action === 'decision.decide') return { action: 'decision.reopen', args: { decisionId: op.args['decisionId'], reason: UNDO_REASON } };
  if (op.action === 'initiative.rename' && typeof op.before === 'string') return { action: 'initiative.rename', args: { name: op.before } };
  if (op.action === 'initiative.close') return { action: 'initiative.reopen', args: { reason: UNDO_REASON } };
  if (op.action === 'initiative.reopen' && op.before === 'closed') return { action: 'initiative.close', args: { reason: UNDO_REASON } };
  if (op.action === 'initiative.set_owner' && typeof op.before === 'string') return { action: 'initiative.set_owner', args: { ownerId: op.before } };
  return null;
}

const quoted = (line: string): string => `"${line.replace(/\.$/, '')}"`;

/** Why one operation cannot be made now, before anything is written: a missing reason, a stale record, a refusal or a move the board does not allow. */
async function blockerOf(session: Session | null, op: CheckedOperation, initiativeId: string, expected: unknown): Promise<{ said: string; stale?: true } | null> {
  if (op.needsReason) return { said: `Say why first: ${op.needsReason.ask}` };
  if (expected !== undefined) {
    const now = await currentValue(op.action, op.args, initiativeId);
    if (now === undefined) return { said: 'That record is gone.', stale: true };
    if (!sameValue(now, expected)) {
      // Only a value a person reads is quoted back (a status, a priority, a name), never an id.
      const readable = typeof now === 'string' && now.length <= 80 && STALE_READS.has(op.action);
      const reads = readable ? ` (it now reads ${op.action === 'work_item.set_status' ? statusWords(now) : `"${now}"`})` : '';
      return { said: `Someone changed this since it was proposed${reads}. Ask again for a fresh proposal.`, stale: true };
    }
  }
  const refusal = await mayApply(session, op, initiativeId);
  if (refusal) return { said: refusal };
  if (op.action === 'work_item.set_status') {
    // The board's transition matrix, asked before any write so a refused move stops the whole list.
    const workItems = await import('../../providers/work-items.js');
    const item = await workItems.getWorkItem(String(op.args['workItemId']));
    const next = op.args['status'] as Parameters<typeof workItems.decideStatusTransition>[1];
    if (item && item.status !== next) {
      const openChangeRequests = next === 'done' ? await workItems.countOpenChangeRequests(item.id).catch(() => 0) : 0;
      const verdict = workItems.decideStatusTransition(item, next, { openChangeRequests });
      if (verdict.kind === 'refuse') return { said: plainRefusal({ error: verdict.error }, session, 'move it') };
    }
  }
  return null;
}

/**
 * Apply the checked operations as the person, all or nothing (CO-2 edge cases):
 * every operation is checked first (a reason it still needs, a record changed since
 * the proposal, a refusal, a move the board does not allow, or one the check dropped);
 * if any cannot be made, nothing is written and each line says why. Then each runs
 * through its own route in order; if a route still refuses one, the changes already
 * made are put back, and the answer says which one failed.
 *
 * `expected(op)`: the value the proposal saw (`before`), or undefined to skip the stale check.
 */
export async function applyOperations(req: Request, ops: CheckedOperation[], initiativeId: string,
  opts: { dropped?: DroppedOperation[]; expected?: (op: CheckedOperation) => unknown } = {}): Promise<ApplyOutcome> {
  const session = (req as Request & { session?: Session | null }).session ?? null;
  const blocked = new Map<number, { said: string; stale?: true }>();
  for (const op of ops) {
    const b = await blockerOf(session, op, initiativeId, opts.expected?.(op));
    if (b) blocked.set(op.n, b);
  }
  const dropped = opts.dropped ?? [];
  if (blocked.size || dropped.length) {
    const first = ops.find((o) => blocked.has(o.n));
    const because = first ? `${quoted(first.line)} cannot be made` : `a change could not be read (${dropped[0]!.reason})`;
    const stale = [...blocked.values()].some((b) => b.stale);
    return {
      applied: false, ...(stale ? { stale: true as const } : {}),
      results: ops.map((op) => {
        const b = blocked.get(op.n);
        return { n: op.n, action: op.action, line: op.line, ok: false, recordId: op.record.id,
          said: b ? `${b.said} Nothing was changed.` : `Not applied: the changes go together, and ${because}. Nothing was changed.`,
          ...(b?.stale ? { stale: true as const } : {}) };
      }),
    };
  }
  const out: AppliedOperation[] = [];
  const made: Array<{ op: CheckedOperation; result: AppliedOperation }> = [];
  for (const [i, op] of ops.entries()) {
    const def = recordAction(op.action)!;
    const answer = await dispatchAs(req, def.call(op.args, initiativeId));
    const ok = answer.status >= 200 && answer.status < 300;
    const body = isObj(answer.body) ? answer.body : null;
    if (!ok) {
      // A route refused what the checks allowed: put back what was made, newest first, and say which failed.
      const said = plainRefusal(body, session, DOING[op.action] ?? 'do that');
      for (const m of [...made].reverse()) {
        const inverse = m.result.undo;
        const back = inverse ? await dispatchAs(req, recordAction(inverse.action)!.call(inverse.args, initiativeId)) : null;
        const undone = !!back && back.status >= 200 && back.status < 300;
        Object.assign(m.result, undone
          ? { ok: false, said: `Put back: ${quoted(op.line)} failed, and the changes go together.`, undo: undefined }
          : { said: `Made, and could not be put back after ${quoted(op.line)} failed${inverse ? '' : ' (this kind of change cannot be undone from here)'}.` });
      }
      out.push({ n: op.n, action: op.action, line: op.line, ok: false, recordId: op.record.id, said });
      for (const rest of ops.slice(i + 1)) {
        out.push({ n: rest.n, action: rest.action, line: rest.line, ok: false, recordId: rest.record.id, said: `Not applied: ${quoted(op.line)} failed, and the changes go together.` });
      }
      await noteWorkItemHistory(session, ops, out);
      return { results: out, applied: out.some((r) => r.ok) };
    }
    const recordId = def.creates
      ? (def.recordIdFrom ? def.recordIdFrom(body) : typeof body?.['id'] === 'string' ? body['id'] : null)
      : op.record.id;
    const inverse = inverseOf(op);
    const after = inverse ? await currentValue(inverse.action, inverse.args, initiativeId) : undefined;
    const result: AppliedOperation = { n: op.n, action: op.action, line: op.line, ok: true, recordId, said: 'Done.',
      ...(inverse && after !== undefined ? { undo: { ...inverse, before: after } } : {}) };
    out.push(result);
    made.push({ op, result });
  }
  await noteWorkItemHistory(session, ops, out);
  return { results: out, applied: true };
}

/** Each changed work item's own history (its system comments) says who changed it, through the agent, and what. */
async function noteWorkItemHistory(session: Session | null, ops: CheckedOperation[], applied: AppliedOperation[]): Promise<void> {
  const byItem = new Map<string, string[]>();
  for (const a of applied) {
    // A note is its own record in the item's thread; it needs no second line saying so.
    if (!a.ok || !a.action.startsWith('work_item.') || !a.recordId || a.action === 'work_item.add_note') continue;
    const op = ops.find((o) => o.n === a.n)!;
    const words = a.action === 'work_item.create_story' ? 'created this story'
      : a.action === 'work_item.create_epic' ? 'created this epic'
      : a.action === 'work_item.link_decision' ? 'added a decision to its brief as context'
      : a.action === 'work_item.set_status' ? `moved it to ${statusWords(String(op.args['status']))}`
        : a.action === 'work_item.set_priority' ? `set its priority to ${String(op.args['priority'])}`
        : a.action === 'work_item.set_assignee' ? (op.args['assigneeId'] === null ? 'unassigned it' : `assigned it to ${/ to ([^"]+)$/.exec(op.line)?.[1] ?? 'someone'}`)
        : a.action === 'work_item.set_labels' ? `set its labels to ${(op.args['labels'] as string[]).join(', ') || 'none'}`
          : op.line.split(' on ')[0]!.toLowerCase();
    byItem.set(a.recordId, [...(byItem.get(a.recordId) ?? []), words]);
  }
  if (!byItem.size) return;
  try {
    const { callerPersonId } = await import('../work-item-edit.js');
    const { getUser } = await import('../../providers/identity.js');
    const user = session ? await getUser(session.sub).catch(() => null) : null;
    const name = user?.displayName?.trim() || session?.name?.trim() || 'Someone';
    const authorId = await callerPersonId(session);
    const { addWorkItemComment } = await import('../../providers/work-items.js');
    for (const [itemId, words] of byItem) {
      await addWorkItemComment(itemId, `${name} ${words.join(' and ')} through the agent`, { authorId, isSystem: true });
    }
  } catch {
    // Best effort, as the status-change note is: the changes already landed.
  }
}

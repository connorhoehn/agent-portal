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
  record: { type: 'work_item' | 'decision' | 'initiative'; id: string | null; title: string };
  /** Set when this person may not do it: the plain reason. Apply skips it. */
  refusal?: string;
  /** The reason the route requires is missing: the card asks for it in place, and Apply refuses until it is given. */
  needsReason?: { field: string; ask: string };
}

export interface DroppedOperation { n: number; action: string; reason: string }

export interface CheckResult { operations: CheckedOperation[]; dropped: DroppedOperation[] }

const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

async function namesFor(def: ActionDef, args: Rec, initiativeId: string): Promise<RecordNames | string> {
  const target = def.target(args, initiativeId);
  if (!target) return {};
  if (target.type === 'work_item') {
    const item = await (await import('../../providers/work-items.js')).getWorkItem(target.id);
    if (!item || item.projectId !== initiativeId) return `no work item ${target.id} on this initiative`;
    if (def.name === 'work_item.create_story' && item.type !== 'epic') return `${target.id} is not an epic; a story goes under an epic`;
    const names: RecordNames = { workItem: { id: item.id, title: item.title, type: item.type, projectId: item.projectId } };
    if (def.name === 'work_item.link_decision') {
      // W-16: the decision linked as context must be one of this initiative's.
      const decision = await (await import('../../providers/decisions.js')).getDecision(String(args['decisionId']));
      if (!decision || decision.projectId !== initiativeId) return `no decision ${String(args['decisionId'])} on this initiative`;
      names.other = { id: decision.id, title: decision.topic };
    }
    return names;
  }
  if (target.type === 'decision') {
    const decision = await (await import('../../providers/decisions.js')).getDecision(target.id);
    if (!decision || decision.projectId !== initiativeId) return `no decision ${target.id} on this initiative`;
    if (args['optionId'] && !decision.options.some((o) => o.id === args['optionId'])) return `the decision does not offer option ${String(args['optionId'])}`;
    return { decision: { id: decision.id, title: decision.topic, projectId: initiativeId, options: decision.options.map((o) => ({ id: o.id, label: o.label })) } };
  }
  if (target.id !== initiativeId) return 'only this initiative can be changed from its page';
  const project = await (await import('../../providers/projects.js')).getProject(initiativeId);
  if (!project) return 'no such initiative';
  if (def.name === 'initiative.set_owner') {
    // W-16: the lead is one of the initiative's own people, as the owner control offers them.
    const person = project.contributors.find((c) => c.personId === args['ownerId']);
    if (!person) return `${String(args['ownerId'])} is not one of this initiative's people`;
    return { initiative: { id: initiativeId, name: project.name }, other: { id: person.personId, title: person.name } };
  }
  return { initiative: { id: initiativeId, name: project.name } };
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
      : names.workItem?.title ?? names.decision?.title ?? names.initiative?.name ?? String(created ?? '');
    operations.push({
      n, action: def.name, args: parsed.value, line: def.line(parsed.value, names),
      record: { type: def.record, id: def.creates ? null : target?.id ?? null, title },
      ...(missing ? { needsReason: missing } : {}),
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
  if (op.action === 'sprint.create') {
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
}

/** Apply the checked operations, in order, as the person. A refusal does not stop the rest. */
export async function applyOperations(req: Request, ops: CheckedOperation[], initiativeId: string): Promise<AppliedOperation[]> {
  const session = (req as Request & { session?: Session | null }).session ?? null;
  const out: AppliedOperation[] = [];
  for (const op of ops) {
    const def = recordAction(op.action)!;
    if (op.needsReason) {
      out.push({ n: op.n, action: op.action, line: op.line, ok: false, recordId: op.record.id, said: `Say why first: ${op.needsReason.ask} Nothing was changed.` });
      continue;
    }
    const call = def.call(op.args, initiativeId);
    const answer = await dispatchAs(req, call);
    const ok = answer.status >= 200 && answer.status < 300;
    const body = isObj(answer.body) ? answer.body : null;
    const recordId = def.creates
      ? (def.recordIdFrom ? def.recordIdFrom(body) : typeof body?.['id'] === 'string' ? body['id'] : null)
      : op.record.id;
    out.push({ n: op.n, action: op.action, line: op.line, ok, recordId, said: ok ? 'Done.' : plainRefusal(body, session, DOING[op.action] ?? 'do that') });
  }
  await noteWorkItemHistory(session, ops, out);
  return out;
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

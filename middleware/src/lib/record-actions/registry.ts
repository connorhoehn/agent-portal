// Ledger CO-2 (audit AG-1, AG-3, AG-8): one registry of the typed actions a
// person may ask the agent to take on an initiative's records.
//
// Each action names the record type it touches, checks its own arguments, says
// in one plain line what it will do, names the authority check it reuses, and
// says which existing route applies it. Nothing here decides who may act: the
// `authority` entry points at the existing check (work-item-edit.ts,
// initiative-manage.ts, decision-authority.ts, initiative-scope.ts), and the
// apply step (apply.ts) dispatches into the existing route as the person, so
// the route's own gates and checks run exactly as they do for a click.
//
// The agent (or the mock's deterministic mapper) returns a list of
// `{ action, args }`; checkOperations drops anything that is not a registered
// action with valid arguments on a record of this initiative.

import { randomUUID } from 'node:crypto';

export type RecordType = 'work_item' | 'decision' | 'initiative' | 'sprint';

export const WORK_ITEM_STATUSES = ['open', 'in_progress', 'in_review', 'done', 'cancelled'] as const;
export const WORK_ITEM_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
const STATUS_WORDS: Record<string, string> = { open: 'Open', in_progress: 'In progress', in_review: 'In review', done: 'Done', cancelled: 'Cancelled' };
export const statusWords = (s: string): string => STATUS_WORDS[s] ?? s;

export const MAX_RECORD_OPERATIONS = 10;
const TITLE_MAX = 200;
const TEXT_MAX = 2000;

type Rec = Record<string, unknown>;
type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** The route an action applies through: which router, and the request it sends there as the person. */
export interface RouteCall {
  router: 'work-items' | 'decisions' | 'projects' | 'sprints' | 'access';
  /** GET only for the Access tenant's reads (what waits on this person), asked as them before a card. */
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body: Rec;
}

/** What the record looks like when the line is written (titles for the card). */
export interface RecordNames {
  workItem?: { id: string; title: string; type: string; projectId: string };
  decision?: { id: string; title: string; projectId: string; options?: Array<{ id: string; label: string }> };
  initiative?: { id: string; name: string };
  /** W-16: the second record an action names (a decision linked to a work item, the person made lead). */
  other?: { id: string; title: string };
  /** A sprint of this initiative, for the sprint actions. */
  sprint?: { id: string; name: string; status: string };
}

export interface ActionDef<A extends Rec = Rec> {
  name: string;
  record: RecordType;
  /** One short phrase for the palette and the voice ("Set a work item's status"). */
  label: string;
  /** The JSON-ish schema the model is shown: field → description. */
  schema: Record<string, string>;
  /** The existing check this action reuses (documentation and the AG-8 listing). */
  authority: string;
  /** The existing route it applies through (documentation). */
  route: string;
  /**
   * The reason the route requires (a cancel, a close, a decision reopen), and
   * when: a proposal without it is kept and the card asks for it in place;
   * Apply refuses it until it is filled (CO-2 slice 2).
   */
  needsReason?: { field: string; ask: string; when?: (args: Rec) => boolean };
  /**
   * W-16: the action makes a new record. The card has no existing record to name, and Apply reads the new
   * record's id from the route's answer (`recordIdFrom`, else its `id`).
   */
  creates?: true;
  recordIdFrom?: (body: Rec | null) => string | null;
  parse(args: Rec): Checked<A>;
  /** The record id the action touches, when it touches an existing one. */
  target(args: A, initiativeId: string): { type: RecordType; id: string } | null;
  line(args: A, names: RecordNames): string;
  call(args: A, initiativeId: string): RouteCall;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const id = (v: unknown, name: string): Checked<string> => {
  const s = str(v);
  return s && s.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(s) ? { ok: true, value: s } : { ok: false, error: `${name} must name a record` };
};
const only = (args: Rec, keys: readonly string[]): string | null => {
  const stray = Object.keys(args).filter((k) => !keys.includes(k));
  return stray.length ? `unknown field${stray.length === 1 ? '' : 's'}: ${stray.join(', ')}` : null;
};
const q = (s: string): string => `"${s.replace(/["“”]/g, "'").slice(0, 80)}"`;
const itemName = (n: RecordNames, fallback: string): string => n.workItem ? `${n.workItem.type} ${q(n.workItem.title)}` : `work item ${fallback}`;

/** One field of a work item, through PATCH /api/graph/work-items/:id. */
function itemField<V>(name: string, field: string, label: string, schema: string,
  parseValue: (v: unknown) => Checked<V>, words: (v: V) => string): ActionDef<{ workItemId: string } & Rec> {
  return {
    name, record: 'work_item', label, schema: { workItemId: 'the work item id', [field]: schema },
    authority: 'itemEditAllowed (lib/work-item-edit.ts): a dispatcher on the initiative, or the item\'s assignee for their own fields',
    route: 'PATCH /api/graph/work-items/:id',
    parse(args) {
      const stray = only(args, ['workItemId', field]);
      if (stray) return { ok: false, error: stray };
      const wid = id(args['workItemId'], 'workItemId');
      if (!wid.ok) return wid;
      if (!(field in args)) return { ok: false, error: `${field} is required` };
      const value = parseValue(args[field]);
      return value.ok ? { ok: true, value: { workItemId: wid.value, [field]: value.value } } : value;
    },
    target: (a) => ({ type: 'work_item', id: a.workItemId }),
    line: (a, n) => `${words(a[field] as V)} on ${itemName(n, a.workItemId)}`,
    call: (a) => ({ router: 'work-items', method: 'PATCH', path: `/work-items/${encodeURIComponent(a.workItemId)}`, body: { [field]: a[field] } }),
  };
}

const oneOf = <T extends string>(list: readonly T[], name: string) => (v: unknown): Checked<T> =>
  (list as readonly unknown[]).includes(v) ? { ok: true, value: v as T } : { ok: false, error: `${name} must be one of ${list.join(', ')}` };
const text = (name: string, max: number, nullable = false) => (v: unknown): Checked<string | null> => {
  if (v === null && nullable) return { ok: true, value: null };
  if (typeof v !== 'string' || !v.trim()) return { ok: false, error: `${name} must be a non-empty string` };
  return v.trim().length > max ? { ok: false, error: `${name} is at most ${max} characters` } : { ok: true, value: v.trim() };
};
const labels = (v: unknown): Checked<string[]> =>
  Array.isArray(v) && v.length <= 20 && v.every((l) => typeof l === 'string' && l.trim() && l.length <= 40)
    ? { ok: true, value: [...new Set((v as string[]).map((l) => l.trim()))] } : { ok: false, error: 'labels must be a list of up to 20 short words' };
const personOrNull = (v: unknown): Checked<string | null> => v === null ? { ok: true, value: null } : id(v, 'assigneeId');

/**
 * The status move, with W-4 (WP-21): Cancelled is how a mistaken item is
 * removed, and a cancel says why — so a proposal to cancel carries the reason
 * the route requires, and is refused here without one.
 */
function setStatus(): ActionDef<{ workItemId: string } & Rec> {
  const base = itemField('work_item.set_status', 'status', 'Set a work item\'s status', `one of ${WORK_ITEM_STATUSES.join(', ')}`,
    oneOf(WORK_ITEM_STATUSES, 'status'), (v) => `Move to ${statusWords(v)}`);
  return {
    ...base,
    schema: { ...base.schema, cancelReason: 'required when status is cancelled, and only then: why the item is cancelled (a mistaken item is removed by cancelling it)' },
    needsReason: { field: 'cancelReason', ask: 'Why is it cancelled?', when: (a) => a['status'] === 'cancelled' },
    parse(args) {
      const { cancelReason, ...rest } = args;
      const parsed = base.parse(rest);
      if (!parsed.ok) return parsed;
      const cancelling = parsed.value['status'] === 'cancelled';
      if (!cancelling) {
        return cancelReason === undefined ? parsed : { ok: false, error: 'cancelReason goes only with status cancelled' };
      }
      const reason = text('cancelReason', 500)(cancelReason);
      if (!reason.ok || !reason.value) return { ok: false, error: 'cancelling a work item needs a cancelReason saying why' };
      return { ok: true, value: { ...parsed.value, cancelReason: reason.value } };
    },
    line: (a, n) => a['status'] === 'cancelled'
      ? `Cancel ${itemName(n, a.workItemId)}${a['cancelReason'] ? `: ${String(a['cancelReason'])}` : ''}`
      : base.line(a, n),
    call: (a, initiativeId) => {
      const c = base.call(a, initiativeId);
      return a['status'] === 'cancelled' ? { ...c, body: { ...c.body, cancelReason: a['cancelReason'] } } : c;
    },
  };
}

const SPRINT_STEWARD = 'requireInitiativeSteward: stewardsInitiative (lib/initiative-scope.ts) behind ManageSprints, on the sprint\'s own initiative';
const DECIDER = 'mayDecideDecision (lib/decision-authority.ts): its decider, the initiative\'s owner, or an org-leader, behind DecideDecision';
const MANAGE = 'initiativeManageFor (lib/initiative-manage.ts)';

export const RECORD_ACTIONS: readonly ActionDef[] = [
  setStatus(),
  itemField('work_item.set_priority', 'priority', 'Set a work item\'s priority', `one of ${WORK_ITEM_PRIORITIES.join(', ')}`,
    oneOf(WORK_ITEM_PRIORITIES, 'priority'), (v) => `Set priority to ${v}`),
  itemField('work_item.set_title', 'title', 'Rename a work item', 'the new title', text('title', TITLE_MAX) as (v: unknown) => Checked<string>,
    (v) => `Rename to ${q(v)}`),
  itemField('work_item.set_description', 'description', 'Rewrite a work item\'s description', 'the new description, or null to clear',
    text('description', TEXT_MAX, true), (v) => v === null ? 'Clear the description' : 'Rewrite the description'),
  itemField('work_item.set_labels', 'labels', 'Set a work item\'s labels', 'the full list of labels', labels,
    (v) => v.length ? `Set labels to ${v.join(', ')}` : 'Clear the labels'),
  (() => {
    const base = itemField('work_item.set_assignee', 'assigneeId', 'Assign a work item', 'a person id on the initiative, or null to unassign',
      personOrNull, (v) => v === null ? 'Unassign' : 'Assign to someone');
    // The person by name (namesFor puts them in `other`), never their id.
    return { ...base, line: (a: { workItemId: string } & Rec, n: RecordNames) => a['assigneeId'] === null
      ? `Unassign ${itemName(n, a.workItemId)}` : `Assign ${itemName(n, a.workItemId)} to ${n.other?.title ?? 'someone not on this initiative'}` };
  })(),
  {
    // W-16: a story goes under an epic, or straight under the initiative when no epic is named.
    name: 'work_item.create_story', record: 'work_item', label: 'Add a story', creates: true,
    schema: { epicId: 'optional: the epic\'s work item id (left out, the story sits under the initiative)', title: 'the story title', priority: `optional, one of ${WORK_ITEM_PRIORITIES.join(', ')}` },
    authority: 'requireInitiativeScope (lib/initiative-scope.ts) behind DispatchAgentRun, and refuseIfClosed',
    route: 'POST /api/graph/work-items',
    parse(args) {
      const stray = only(args, ['epicId', 'title', 'priority']);
      if (stray) return { ok: false, error: stray };
      const epic = args['epicId'] == null ? null : id(args['epicId'], 'epicId');
      if (epic && !epic.ok) return epic;
      const title = text('title', TITLE_MAX)(args['title']);
      if (!title.ok) return title;
      const priority = args['priority'] === undefined ? null : oneOf(WORK_ITEM_PRIORITIES, 'priority')(args['priority']);
      if (priority && !priority.ok) return priority;
      return { ok: true, value: { ...(epic?.ok ? { epicId: epic.value } : {}), title: title.value as string, ...(priority?.ok ? { priority: priority.value } : {}) } };
    },
    target: (a) => (a['epicId'] ? { type: 'work_item', id: String(a['epicId']) } : null),
    line: (a, n) => `Add story ${q(String(a['title']))} ${a['epicId'] ? `under ${itemName(n, String(a['epicId']))}` : 'to the initiative'}`,
    call: (a, initiativeId) => ({
      router: 'work-items', method: 'POST', path: '/work-items',
      body: { projectId: initiativeId, type: 'story', title: a['title'], ...(a['epicId'] ? { parentId: a['epicId'] } : {}), ...(a['priority'] ? { priority: a['priority'] } : {}) },
    }),
  },
  {
    name: 'work_item.create_epic', record: 'work_item', label: 'Add an epic', creates: true,
    schema: { title: 'the epic title' },
    authority: 'requireInitiativeScope (lib/initiative-scope.ts) behind DispatchAgentRun, and refuseIfClosed',
    route: 'POST /api/graph/work-items',
    parse(args) {
      const stray = only(args, ['title']);
      if (stray) return { ok: false, error: stray };
      const title = text('title', TITLE_MAX)(args['title']);
      return title.ok ? { ok: true, value: { title: title.value as string } } : title;
    },
    target: () => null,
    line: (a) => `Add epic ${q(String(a['title']))}`,
    call: (a, initiativeId) => ({ router: 'work-items', method: 'POST', path: '/work-items', body: { projectId: initiativeId, type: 'epic', title: a['title'] } }),
  },
  {
    // W-16: the brief's "Add a note" — a planning note on the item's discussion, as the form posts it.
    name: 'work_item.add_note', record: 'work_item', label: 'Add a note to a work item\'s brief',
    schema: { workItemId: 'the work item id', text: 'the note' },
    authority: 'requireInitiativeScope (lib/initiative-scope.ts) behind ViewWorkItems: the initiative\'s people in any role',
    route: 'POST /api/graph/projects/:id/discussion/comments',
    parse(args) {
      const stray = only(args, ['workItemId', 'text']);
      if (stray) return { ok: false, error: stray };
      const wid = id(args['workItemId'], 'workItemId');
      if (!wid.ok) return wid;
      const note = text('text', TEXT_MAX)(args['text']);
      return note.ok ? { ok: true, value: { workItemId: wid.value, text: note.value as string } } : note;
    },
    target: (a) => ({ type: 'work_item', id: a.workItemId as string }),
    line: (a, n) => `Note on the brief of ${itemName(n, String(a['workItemId']))}: ${q(String(a['text']))}`,
    call: (a, initiativeId) => ({
      router: 'work-items', method: 'POST', path: `/projects/${encodeURIComponent(initiativeId)}/discussion/comments`,
      body: { body: a['text'], workItemId: a['workItemId'], clientDeliveryId: randomUUID() },
    }),
  },
  {
    // W-16: the brief's "Add context" — link one of the initiative's decisions to the item.
    name: 'work_item.link_decision', record: 'work_item', label: 'Add a decision to a work item\'s brief as context',
    schema: { workItemId: 'the work item id', decisionId: 'the decision id, on this initiative' },
    authority: 'itemInScope: requireInitiativeScope (lib/initiative-scope.ts) behind DispatchAgentRun',
    route: 'PUT /api/graph/work-items/:id/decisions/:decisionId',
    parse(args) {
      const stray = only(args, ['workItemId', 'decisionId']);
      if (stray) return { ok: false, error: stray };
      const wid = id(args['workItemId'], 'workItemId');
      if (!wid.ok) return wid;
      const did = id(args['decisionId'], 'decisionId');
      return did.ok ? { ok: true, value: { workItemId: wid.value, decisionId: did.value } } : did;
    },
    target: (a) => ({ type: 'work_item', id: a.workItemId as string }),
    line: (a, n) => `Add the decision ${n.other ? q(n.other.title) : String(a['decisionId'])} as context on ${itemName(n, String(a['workItemId']))}`,
    call: (a) => ({ router: 'work-items', method: 'PUT', path: `/work-items/${encodeURIComponent(String(a['workItemId']))}/decisions/${encodeURIComponent(String(a['decisionId']))}`, body: {} }),
  },
  {
    // W-16: a sprint on this initiative, as "New sprint" opens it.
    name: 'sprint.create', record: 'initiative', label: 'Start a sprint', creates: true,
    schema: { name: 'the sprint name', startsOn: 'first day, YYYY-MM-DD', endsOn: 'last day, YYYY-MM-DD, after startsOn', goal: 'optional: the sprint goal' },
    authority: 'requireInitiativeSteward: stewardsInitiative (lib/initiative-scope.ts) behind ManageSprints, and refuseIfClosed',
    route: 'POST /api/sprints',
    parse(args) {
      const stray = only(args, ['name', 'startsOn', 'endsOn', 'goal']);
      if (stray) return { ok: false, error: stray };
      const name = text('name', 120)(args['name']);
      if (!name.ok) return name;
      const day = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
      if (!day(args['startsOn']) || !day(args['endsOn'])) return { ok: false, error: 'startsOn and endsOn must be calendar dates (YYYY-MM-DD)' };
      if (Date.parse(String(args['endsOn'])) <= Date.parse(String(args['startsOn']))) return { ok: false, error: 'endsOn must be after startsOn' };
      const goal = args['goal'] == null ? null : text('goal', TEXT_MAX)(args['goal']);
      if (goal && !goal.ok) return goal;
      return { ok: true, value: { name: name.value as string, startsOn: String(args['startsOn']), endsOn: String(args['endsOn']), ...(goal?.ok && goal.value ? { goal: goal.value } : {}) } };
    },
    target: () => null,
    line: (a) => `Start sprint ${q(String(a['name']))}, ${String(a['startsOn'])} to ${String(a['endsOn'])}${a['goal'] ? `, goal ${q(String(a['goal']))}` : ''}`,
    call: (a, initiativeId) => ({
      router: 'sprints', method: 'POST', path: '/',
      body: { initiativeId, name: a['name'], startsOn: a['startsOn'], endsOn: a['endsOn'], ...(a['goal'] ? { goal: a['goal'] } : {}) },
    }),
    recordIdFrom: (body) => {
      const sprint = body?.['sprint'] as Rec | undefined;
      return typeof sprint?.['id'] === 'string' ? sprint['id'] : null;
    },
  },
  // The sprint board by instruction: an item into or out of a sprint, a sprint started, completed or changed.
  {
    name: 'sprint.add_item', record: 'work_item', label: 'Put a work item in a sprint',
    schema: { workItemId: 'the work item id', sprintId: 'a sprint of this initiative that has not ended' },
    authority: SPRINT_STEWARD, route: 'PATCH /api/sprints/:sprintId/items',
    parse(args) {
      const stray = only(args, ['workItemId', 'sprintId']);
      if (stray) return { ok: false, error: stray };
      const wid = id(args['workItemId'], 'workItemId');
      if (!wid.ok) return wid;
      const sid = id(args['sprintId'], 'sprintId');
      return sid.ok ? { ok: true, value: { workItemId: wid.value, sprintId: sid.value } } : sid;
    },
    target: (a) => ({ type: 'work_item', id: String(a['workItemId']) }),
    line: (a, n) => `Put ${itemName(n, String(a['workItemId']))} in sprint ${n.sprint ? q(n.sprint.name) : String(a['sprintId'])}`,
    call: (a) => ({ router: 'sprints', method: 'PATCH', path: `/${encodeURIComponent(String(a['sprintId']))}/items`, body: { workItemId: a['workItemId'] } }),
  },
  {
    name: 'sprint.remove_item', record: 'work_item', label: 'Take a work item out of its sprint',
    schema: { workItemId: 'the work item id', sprintId: 'the sprint it is in' },
    authority: SPRINT_STEWARD, route: 'DELETE /api/sprints/:sprintId/items/:itemId',
    parse(args) {
      const stray = only(args, ['workItemId', 'sprintId']);
      if (stray) return { ok: false, error: stray };
      const wid = id(args['workItemId'], 'workItemId');
      if (!wid.ok) return wid;
      const sid = id(args['sprintId'], 'sprintId');
      return sid.ok ? { ok: true, value: { workItemId: wid.value, sprintId: sid.value } } : sid;
    },
    target: (a) => ({ type: 'work_item', id: String(a['workItemId']) }),
    line: (a, n) => `Take ${itemName(n, String(a['workItemId']))} out of sprint ${n.sprint ? q(n.sprint.name) : String(a['sprintId'])}, back to the backlog`,
    call: (a) => ({ router: 'sprints', method: 'DELETE', path: `/${encodeURIComponent(String(a['sprintId']))}/items/${encodeURIComponent(String(a['workItemId']))}`, body: {} }),
  },
  {
    name: 'sprint.start', record: 'sprint', label: 'Start a planned sprint',
    schema: { sprintId: 'a planned sprint of this initiative' },
    authority: SPRINT_STEWARD, route: 'PATCH /api/sprints/:id { status: active }',
    parse(args) {
      const stray = only(args, ['sprintId']);
      if (stray) return { ok: false, error: stray };
      const sid = id(args['sprintId'], 'sprintId');
      return sid.ok ? { ok: true, value: { sprintId: sid.value } } : sid;
    },
    target: (a) => ({ type: 'sprint', id: String(a['sprintId']) }),
    line: (a, n) => `Start sprint ${n.sprint ? q(n.sprint.name) : String(a['sprintId'])}`,
    call: (a) => ({ router: 'sprints', method: 'PATCH', path: `/${encodeURIComponent(String(a['sprintId']))}`, body: { status: 'active' } }),
  },
  {
    name: 'sprint.complete', record: 'sprint', label: 'Complete a sprint',
    schema: { sprintId: 'the active sprint of this initiative' },
    authority: SPRINT_STEWARD, route: 'PATCH /api/sprints/:id { status: completed }',
    parse(args) {
      const stray = only(args, ['sprintId']);
      if (stray) return { ok: false, error: stray };
      const sid = id(args['sprintId'], 'sprintId');
      return sid.ok ? { ok: true, value: { sprintId: sid.value } } : sid;
    },
    target: (a) => ({ type: 'sprint', id: String(a['sprintId']) }),
    line: (a, n) => `Complete sprint ${n.sprint ? q(n.sprint.name) : String(a['sprintId'])}; its unfinished items go back to the backlog`,
    call: (a) => ({ router: 'sprints', method: 'PATCH', path: `/${encodeURIComponent(String(a['sprintId']))}`, body: { status: 'completed' } }),
  },
  {
    name: 'sprint.update', record: 'sprint', label: 'Rename a sprint, or change its goal or dates',
    schema: { sprintId: 'a sprint of this initiative', name: 'optional: the new name', goal: 'optional: the new goal, or null to clear', startsOn: 'optional: YYYY-MM-DD', endsOn: 'optional: YYYY-MM-DD' },
    authority: SPRINT_STEWARD, route: 'PATCH /api/sprints/:id',
    parse(args) {
      const stray = only(args, ['sprintId', 'name', 'goal', 'startsOn', 'endsOn']);
      if (stray) return { ok: false, error: stray };
      const sid = id(args['sprintId'], 'sprintId');
      if (!sid.ok) return sid;
      const value: Rec = { sprintId: sid.value };
      if (args['name'] !== undefined) { const n = text('name', 120)(args['name']); if (!n.ok) return n; value['name'] = n.value; }
      if (args['goal'] !== undefined) { const g = text('goal', TEXT_MAX, true)(args['goal']); if (!g.ok) return g; value['goal'] = g.value; }
      for (const k of ['startsOn', 'endsOn']) {
        if (args[k] === undefined) continue;
        if (typeof args[k] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(args[k] as string)) return { ok: false, error: `${k} must be a calendar date (YYYY-MM-DD)` };
        value[k] = args[k];
      }
      return Object.keys(value).length > 1 ? { ok: true, value } : { ok: false, error: 'say what to change: name, goal, startsOn or endsOn' };
    },
    target: (a) => ({ type: 'sprint', id: String(a['sprintId']) }),
    line: (a, n) => {
      const name = n.sprint ? q(n.sprint.name) : String(a['sprintId']);
      const parts = [a['name'] !== undefined ? `rename it to ${q(String(a['name']))}` : null,
        a['goal'] !== undefined ? (a['goal'] === null ? 'clear its goal' : `set its goal to ${q(String(a['goal']))}`) : null,
        a['startsOn'] !== undefined ? `start it on ${String(a['startsOn'])}` : null, a['endsOn'] !== undefined ? `end it on ${String(a['endsOn'])}` : null].filter(Boolean);
      return `Sprint ${name}: ${parts.join(', ')}`;
    },
    call: (a) => { const { sprintId, ...patch } = a; return { router: 'sprints', method: 'PATCH', path: `/${encodeURIComponent(String(sprintId))}`, body: patch }; },
  },
  {
    name: 'decision.raise', record: 'decision', label: 'Raise a decision', creates: true,
    schema: { statement: 'what is to be decided', options: 'none, or two to six answers', context: 'optional background' },
    authority: 'requireInitiativeScope (lib/initiative-scope.ts) behind RaiseDecision',
    route: 'POST /api/graph/decisions',
    parse(args) {
      const stray = only(args, ['statement', 'options', 'context']);
      if (stray) return { ok: false, error: stray };
      const statement = text('statement', 300)(args['statement']);
      if (!statement.ok) return statement;
      const options = args['options'] ?? [];
      if (!Array.isArray(options) || options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 200)
        || options.length === 1 || options.length > 6) return { ok: false, error: 'options must be none, or two to six short answers' };
      const context = args['context'] == null ? null : text('context', TEXT_MAX)(args['context']);
      if (context && !context.ok) return context;
      return { ok: true, value: { statement: statement.value as string, options: (options as string[]).map((o) => o.trim()), ...(context?.ok && context.value ? { context: context.value } : {}) } };
    },
    target: () => null,
    line: (a) => {
      const options = a['options'] as string[];
      return `Raise a decision ${q(String(a['statement']))}${options.length ? ` with options ${options.map(q).join(' and ')}` : ''}`;
    },
    call: (a, initiativeId) => ({
      router: 'decisions', method: 'POST', path: '/',
      body: { initiativeId, statement: a['statement'], state: 'waiting', source: 'manual', options: a['options'], ...(a['context'] ? { context: a['context'] } : {}) },
    }),
  },
  {
    name: 'decision.decide', record: 'decision', label: 'Decide a decision',
    schema: { decisionId: 'the decision id', optionId: 'optional: the chosen option id', outcome: 'resolved or rejected', rationale: 'why (required without an option)' },
    authority: DECIDER, route: 'POST /api/graph/decisions/:id/decide',
    parse(args) {
      const stray = only(args, ['decisionId', 'optionId', 'outcome', 'rationale']);
      if (stray) return { ok: false, error: stray };
      const did = id(args['decisionId'], 'decisionId');
      if (!did.ok) return did;
      const outcome = oneOf(['resolved', 'rejected'] as const, 'outcome')(args['outcome']);
      if (!outcome.ok) return outcome;
      const optionId = args['optionId'] == null ? null : id(args['optionId'], 'optionId');
      if (optionId && !optionId.ok) return optionId;
      const rationale = args['rationale'] == null ? null : text('rationale', TEXT_MAX)(args['rationale']);
      if (rationale && !rationale.ok) return rationale;
      if (!optionId && !rationale) return { ok: false, error: 'choose an option or say why' };
      return { ok: true, value: { decisionId: did.value, outcome: outcome.value, ...(optionId?.ok ? { optionId: optionId.value } : {}), ...(rationale?.ok ? { rationale: rationale.value } : {}) } };
    },
    target: (a) => ({ type: 'decision', id: String(a['decisionId']) }),
    line: (a, n) => {
      const opt = n.decision?.options?.find((o) => o.id === a['optionId']);
      const name = n.decision ? q(n.decision.title) : String(a['decisionId']);
      return a['outcome'] === 'rejected' ? `Reject the decision ${name}` : `Decide ${name}${opt ? `: ${q(opt.label)}` : ''}`;
    },
    call: (a) => ({ router: 'decisions', method: 'POST', path: `/${encodeURIComponent(String(a['decisionId']))}/decide`,
      body: { outcome: a['outcome'], ...(a['optionId'] ? { optionId: a['optionId'] } : {}), ...(a['rationale'] ? { rationale: a['rationale'] } : {}) } }),
  },
  {
    name: 'decision.reopen', record: 'decision', label: 'Reopen a decision',
    schema: { decisionId: 'the decision id', reason: 'why it is reopened' },
    authority: DECIDER, route: 'POST /api/graph/decisions/:id/reopen',
    needsReason: { field: 'reason', ask: 'Why is it reopened?' },
    parse(args) {
      const stray = only(args, ['decisionId', 'reason']);
      if (stray) return { ok: false, error: stray };
      const did = id(args['decisionId'], 'decisionId');
      if (!did.ok) return did;
      const reason = text('reason', TEXT_MAX)(args['reason']);
      return reason.ok ? { ok: true, value: { decisionId: did.value, reason: reason.value } } : reason;
    },
    target: (a) => ({ type: 'decision', id: String(a['decisionId']) }),
    line: (a, n) => `Reopen the decision ${n.decision ? q(n.decision.title) : String(a['decisionId'])}`,
    call: (a) => ({ router: 'decisions', method: 'POST', path: `/${encodeURIComponent(String(a['decisionId']))}/reopen`, body: { reason: a['reason'] } }),
  },
  {
    name: 'initiative.rename', record: 'initiative', label: 'Rename the initiative',
    schema: { name: 'the new name' }, authority: `${MANAGE} edit: DispatchAgentRun and one of its people`,
    route: 'PATCH /api/graph/projects/:id',
    parse(args) {
      const stray = only(args, ['name']);
      if (stray) return { ok: false, error: stray };
      const name = text('name', TITLE_MAX)(args['name']);
      return name.ok ? { ok: true, value: { name: name.value } } : name;
    },
    target: (_a, initiativeId) => ({ type: 'initiative', id: initiativeId }),
    line: (a, n) => `Rename the initiative${n.initiative ? ` ${q(n.initiative.name)}` : ''} to ${q(String(a['name']))}`,
    call: (a, initiativeId) => ({ router: 'projects', method: 'PATCH', path: `/${encodeURIComponent(initiativeId)}`, body: { name: a['name'] } }),
  },
  {
    name: 'initiative.close', record: 'initiative', label: 'Close the initiative',
    schema: { reason: 'why it is closing' }, authority: `${MANAGE} close: its owner or an org-wide role`,
    route: 'PATCH /api/graph/projects/:id',
    needsReason: { field: 'reason', ask: 'Why is it closing?' },
    parse(args) {
      const stray = only(args, ['reason']);
      if (stray) return { ok: false, error: stray };
      const reason = text('reason', 1000)(args['reason']);
      return reason.ok ? { ok: true, value: { reason: reason.value } } : reason;
    },
    target: (_a, initiativeId) => ({ type: 'initiative', id: initiativeId }),
    line: (a, n) => `Close the initiative${n.initiative ? ` ${q(n.initiative.name)}` : ''}${a['reason'] ? `: ${String(a['reason'])}` : ''}`,
    call: (a, initiativeId) => ({ router: 'projects', method: 'PATCH', path: `/${encodeURIComponent(initiativeId)}`, body: { status: 'closed', reason: a['reason'] } }),
  },
  {
    name: 'initiative.reopen', record: 'initiative', label: 'Reopen the initiative',
    schema: { reason: 'optional: why' }, authority: `${MANAGE} close: its owner or an org-wide role`,
    route: 'PATCH /api/graph/projects/:id',
    parse(args) {
      const stray = only(args, ['reason']);
      if (stray) return { ok: false, error: stray };
      const reason = args['reason'] == null ? null : text('reason', 1000)(args['reason']);
      if (reason && !reason.ok) return reason;
      return { ok: true, value: reason?.ok && reason.value ? { reason: reason.value } : {} };
    },
    target: (_a, initiativeId) => ({ type: 'initiative', id: initiativeId }),
    line: (_a, n) => `Reopen the initiative${n.initiative ? ` ${q(n.initiative.name)}` : ''}`,
    call: (a, initiativeId) => ({ router: 'projects', method: 'PATCH', path: `/${encodeURIComponent(initiativeId)}`, body: { status: 'open', ...(a['reason'] ? { reason: a['reason'] } : {}) } }),
  },
  {
    // W-16: "change lead" — the initiative's owner, as the header's owner control sets it.
    name: 'initiative.set_owner', record: 'initiative', label: 'Change the initiative\'s lead',
    schema: { ownerId: 'a person id among the initiative\'s people' },
    authority: 'requireInitiativeScope (lib/initiative-scope.ts) behind DispatchAgentRun',
    route: 'PATCH /api/graph/projects/:id',
    parse(args) {
      const stray = only(args, ['ownerId']);
      if (stray) return { ok: false, error: stray };
      const pid = id(args['ownerId'], 'ownerId');
      return pid.ok ? { ok: true, value: { ownerId: pid.value } } : pid;
    },
    target: (_a, initiativeId) => ({ type: 'initiative', id: initiativeId }),
    line: (a, n) => `Make ${n.other ? n.other.title : String(a['ownerId'])} the lead${n.initiative ? ` of ${q(n.initiative.name)}` : ''}`,
    call: (a, initiativeId) => ({ router: 'projects', method: 'PATCH', path: `/${encodeURIComponent(initiativeId)}`, body: { ownerId: a['ownerId'] } }),
  },
] as ActionDef[];

const BY_NAME = new Map(RECORD_ACTIONS.map((a) => [a.name, a]));
export const recordAction = (name: unknown): ActionDef | null => (typeof name === 'string' ? BY_NAME.get(name) ?? null : null);

/** Does this operation still need the reason its route requires? Its field and question, or null. */
export function missingReason(def: ActionDef, args: Rec): { field: string; ask: string } | null {
  const need = def.needsReason;
  if (!need || (need.when && !need.when(args))) return null;
  const v = args[need.field];
  return typeof v === 'string' && v.trim() ? null : { field: need.field, ask: need.ask };
}

export interface CatalogueEntry { name: string; record: RecordType; label: string; schema: Record<string, string>; needsReason?: { field: string; ask: string } }

/** The registry as the palette, the voice and the model read it: no functions. */
export function actionCatalogue(record?: RecordType): CatalogueEntry[] {
  return RECORD_ACTIONS.filter((a) => !record || a.record === record).map(({ name, record: r, label, schema, needsReason }) =>
    ({ name, record: r, label, schema, ...(needsReason ? { needsReason: { field: needsReason.field, ask: needsReason.ask } } : {}) }));
}

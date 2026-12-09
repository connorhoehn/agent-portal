// Ledger CO-2 (audit AG-3): is a request an instruction, and the mock's small
// deterministic mapper from a handful of phrasings to record actions.
//
// The mapper stands in for the model under the local mock (which has none) and
// when the model is unavailable. It returns the same `{ action, args }` list the
// model's tool call returns, and the list goes through the same checks
// (check.ts), so nothing it says is trusted either.
//
// Phrasings it knows:
//   move|mark|set|put <item> to|as|in <status>
//   raise|bump|lower its priority [to <priority>];  set <item>'s priority to <priority>
//   rename <item> to <title>;  rename the initiative to <name>
//   raise a decision on|about <statement> [with options <a> and|or <b>]
//   add a story <title> under <epic>
//   cancel <item>[, <reason> | because <reason>];  move <item> to cancelled [because <reason>]
//   close the initiative [because <reason>];  reopen the initiative
// W-16, the things only a form made before:
//   start|create|kick off a sprint [called] <name> [from <date> to <date> | for <n> weeks][, goal <goal>]
//   add|create an epic [called] <title>
//   add a story to <epic> for <title>;  add a story [called] <title> (under the initiative)
//   note on [the brief of] <item>: <text>;  add a note to <item>: <text>
//   link the <decision> decision to <item>;  add the <decision> decision as context on <item>
//   make <person> the lead|owner;  change the lead to <person>;  hand the initiative to <person>
//   we need to decide on <statement>;  ask for a decision on <statement>
//   reopen the <decision> decision [because <reason>];  reopen the decision on <topic>[, <reason>]  (CO-2)
// A cancel or a close without a reason is still proposed: the card asks for it.

import { WORK_ITEM_PRIORITIES } from './registry.js';

export interface MapperRecords {
  initiative: { id: string; name: string };
  items: Array<{ id: string; title: string; type: string; priority?: string; status?: string; sprintId?: string | null; labels?: string[] }>;
  /** W-16: the initiative's decisions (for "link the … decision") and its people (for "make … the lead"). */
  decisions?: Array<{ id: string; topic: string; status?: string; options?: Array<{ id: string; label: string }> }>;
  people?: Array<{ personId: string; name: string }>;
  /** The initiative's sprints, for "put … in the next sprint". */
  sprints?: Array<{ id: string; name: string; status: string }>;
  /** The asker's own person, for "assign it to me". */
  me?: { personId: string; name: string } | null;
  /** The day a sprint without dates starts on (YYYY-MM-DD); today when left out. */
  today?: string;
}

export type ProposedOperation = { action: string; args: Record<string, unknown> };

const VERBS = 'give|pull|take|remove|drop|finish|complete|end|choose|pick|go|describe|tag|untag|push|bring|send|schedule|plan|extend|wrap|launch|settle|resolve|cancel|move|mark|set|put|change|raise|bump|lower|rename|assign|unassign|close|reopen|create|add|decide|reject|label|make|update|retitle|start|begin|kick|note|link|attach|hand|ask|new';
const LEAD = new RegExp(`^(?:(?:no|actually|instead|also|and|ok|okay|then)[,\\s]+)*(?:please\\s+|(?:can|could|would) you\\s+|i want (?:you )?to\\s+|let's\\s+|we (?:need|have|ought) to\\s+|we should\\s+)?(?:${VERBS})\\b`, 'i');

/** True when the request reads as an instruction to change something, not a question. */
export function looksLikeInstruction(text: string): boolean {
  const t = text.trim();
  if (!t || /\?\s*$/.test(t) && !/^(?:can|could|would) you\b/i.test(t)) return false;
  return LEAD.test(t);
}

const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'on', 'in', 'into', 'as', 'its', 'it', 'and', 'please', 'this', 'that', 'item', 'story',
  'bug', 'epic', 'work', 'ticket', 'task', 'one', 'move', 'mark', 'set', 'put', 'change', 'with', 'for', 'from', 'status', 'priority']);
const words = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/)
  .filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/(?:ing|s)$/, ''));

/** The item a phrase names: the one sharing the most words with it, when one stands out. */
export function itemNamed(phrase: string, items: MapperRecords['items']): MapperRecords['items'][number] | null {
  const said = new Set(words(phrase));
  if (!said.size) return null;
  const scored = items.map((it) => ({ it, score: words(it.title).filter((w) => said.has(w)).length }))
    .filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length || (scored[1] && scored[1].score === scored[0]!.score)) return null;
  return scored[0]!.it;
}

const STATUS: Record<string, string> = { open: 'open', 'to do': 'open', todo: 'open', 'in progress': 'in_progress', started: 'in_progress',
  'in review': 'in_review', review: 'in_review', done: 'done', complete: 'done', completed: 'done', cancelled: 'cancelled', canceled: 'cancelled' };
const PRIORITY_ORDER = [...WORK_ITEM_PRIORITIES].reverse(); // low → critical
const unquote = (s: string): string => s.trim().replace(/^["'“]|["'”.]$/g, '').trim();

/** Where a run of clauses stands: the item the last clause named ("it"). */
interface MapContext { current: MapperRecords['items'][number] | null }

const TARGET_KEYS = ['workItemId', 'decisionId', 'sprintId', 'epicId'] as const;
const sameTarget = (a: ProposedOperation, b: ProposedOperation): boolean => a.action === b.action
  && TARGET_KEYS.every((k) => a.args[k] === b.args[k]);

/** What a "drop the …" follow-up names, by the kind of change. */
const KIND_WORDS: Array<[RegExp, (a: string) => boolean]> = [
  [/\bpriorit/i, (a) => a === 'work_item.set_priority'],
  [/\b(?:status|move|cancel)/i, (a) => a === 'work_item.set_status'],
  [/\bassign|owner of the item/i, (a) => a === 'work_item.set_assignee'],
  [/\b(?:rename|title)/i, (a) => a === 'work_item.set_title' || a === 'initiative.rename'],
  [/\blabel|tag/i, (a) => a === 'work_item.set_labels'],
  [/\bdescription/i, (a) => a === 'work_item.set_description'],
  [/\bsprint/i, (a) => a.startsWith('sprint.')],
  [/\bdecision/i, (a) => a.startsWith('decision.')],
  [/\bnote/i, (a) => a === 'work_item.add_note'],
  [/\b(?:story|epic)/i, (a) => a === 'work_item.create_story' || a === 'work_item.create_epic'],
  [/\blead/i, (a) => a === 'initiative.set_owner'],
];
const ORDINAL: Record<string, number> = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4 };

/**
 * Map a request to operations, or return an empty list when no phrasing fits. A request may hold several
 * changes ("Move the logout bug to review. Assign it to Nora, and put it in the next sprint").
 *
 * With `prior` (a follow-up on a proposal still waiting for Apply), the request refines it: "make it critical
 * instead" replaces the same change on the same record, "also assign it to Nora" adds one, and "drop the
 * priority change" or "skip the second one" takes one out. `refined` is true when the prior list was used.
 */
export function mapRequest(text: string, records: MapperRecords, prior?: ProposedOperation[]): { reply: string; operations: ProposedOperation[]; refined?: boolean; unmatched?: string[] } {
  const t = text.trim().replace(/\s+/g, ' ');
  const segments = t.split(/(?<=[.!;])\s+|\n+/).map((x) => x.replace(/[.!;]+$/, '').trim()).filter(Boolean)
    .flatMap((x) => x.split(new RegExp(`(?:,\\s+(?:and\\s+|then\\s+|also\\s+)?|\\s+(?:and|then|also)\\s+)(?=(?:${VERBS})\\b)`, 'i')))
    .map((x) => x.replace(/^(?:(?:no|actually|instead|also|and|ok|okay|then)[,\s]+)+/i, '').replace(/,?\s+instead$/i, '').trim()).filter(Boolean);
  const lastItemId = [...(prior ?? [])].reverse().map((o) => o.args['workItemId']).find((v) => typeof v === 'string');
  const ctx: MapContext = { current: records.items.find((i) => i.id === lastItemId) ?? null };
  let ops: ProposedOperation[] = prior ? [...prior] : [];
  let touched = false;
  let reply = '';
  const unmatched: string[] = [];
  for (const seg of segments) {
    const drop = prior ? /^(?:drop|remove|skip|forget|leave out|don't|do not|never ?mind|undo|scrap|lose)\s+(?:the\s+)?(.*)$/i.exec(seg) : null;
    const mapped = mapOne(seg, records, ctx);
    if (!mapped.operations.length && drop) {
      const what = drop[1]!;
      const nth = /\b(first|second|third|fourth|fifth|last)\b/i.exec(what)?.[1]?.toLowerCase();
      const before = ops.length;
      if (nth) {
        const at = nth === 'last' ? ops.length - 1 : ORDINAL[nth]!;
        ops = ops.filter((_o, i) => i !== at);
      } else {
        const kinds = KIND_WORDS.filter(([re]) => re.test(what)).map(([, f]) => f);
        const item = kinds.length ? null : itemNamed(what, records.items);
        ops = ops.filter((o) => !((kinds.length ? kinds.some((f) => f(o.action)) : true) && (!item || o.args['workItemId'] === item.id) && (kinds.length || item)));
      }
      touched ||= ops.length !== before;
      continue;
    }
    for (const op of mapped.operations) {
      ops = ops.filter((o) => !sameTarget(o, op));
      ops.push(op);
    }
    if (mapped.operations.length) { touched = true; reply ||= mapped.reply; } else unmatched.push(seg);
  }
  if (!touched) return { reply: '', operations: [] };
  // A clause nothing matched is said, so a request with three changes never silently becomes two.
  const left = unmatched.length ? ` I left out ${unmatched.map((u) => `"${u}"`).join(' and ')}: I could not tell which record or change ${unmatched.length === 1 ? 'it means' : 'they mean'} here.` : '';
  if (prior) return { reply: (ops.length ? 'Here is the proposal, changed as you asked.' : 'That leaves nothing to change.') + left, operations: ops, refined: true, ...(unmatched.length ? { unmatched } : {}) };
  return { reply: (ops.length > 1 ? 'Here are the changes.' : reply || 'Here is the change.') + left, operations: ops, ...(unmatched.length ? { unmatched } : {}) };
}

function mapOne(t: string, records: MapperRecords, ctx: MapContext): { reply: string; operations: ProposedOperation[] } {
  const ops: ProposedOperation[] = [];

  const work = mapWork(t, records, ctx);
  if (work) return work;

  const created = mapCreate(t, records);
  if (created) return created;

  const decision = /\b(?:(?:raise|ask for|open|start|log|put up) an? (?:new )?decision (?:on|about|for|whether)|decide (?:on|about|whether)) (.+?)(?:,? with (?:these |the )?(?:two |three |\d )?options?:? (.+))?$/i.exec(t);
  if (decision) {
    const options = decision[2] ? decision[2].split(/\s*(?:,|\bor\b|\band\b)\s*/i).map(unquote).filter(Boolean) : [];
    ops.push({ action: 'decision.raise', args: { statement: unquote(decision[1]!), options } });
    return { reply: 'Here is the decision to raise.', operations: ops };
  }
  const renameInitiative = /\brename (?:the |this )?initiative to (.+)$/i.exec(t);
  if (renameInitiative) return { reply: 'Here is the rename.', operations: [{ action: 'initiative.rename', args: { name: unquote(renameInitiative[1]!) } }] };
  const close = /\bclose (?:the |this )?initiative(?:,? because (.+))?$/i.exec(t);
  if (close) return { reply: close[1] ? 'Here is the change.' : 'Here is the change. Say why it is closing before you apply it.', operations: [{ action: 'initiative.close', args: close[1] ? { reason: unquote(close[1]) } : {} }] };
  if (/\breopen (?:the |this )?initiative\b/i.test(t)) return { reply: 'Here is the change.', operations: [{ action: 'initiative.reopen', args: {} }] };
  const story = /\badd an? (?:new )?story (?:called |named )?(.+?) (?:under|to) (?:the )?(.+?)(?: epic)?$/i.exec(t);
  if (story) {
    const epic = itemNamed(story[2]!, records.items.filter((i) => i.type === 'epic'));
    return epic ? { reply: 'Here is the new story.', operations: [{ action: 'work_item.create_story', args: { epicId: epic.id, title: unquote(story[1]!) } }] }
      : { reply: '', operations: [] };
  }

  // Item clauses: "move X to in review and raise its priority" → two clauses about the same item.
  const clauses = t.split(new RegExp(`,?\\s+(?:and|then)\\s+(?=(?:${VERBS})\\b)`, 'i'));
  let current = ctx.current;
  for (const clause of clauses) {
    const rename = /\b(?:rename|retitle) (.+?) to (.+)$/i.exec(clause);
    if (rename) {
      current = itemNamed(rename[1]!, records.items) ?? current;
      if (current) ops.push({ action: 'work_item.set_title', args: { workItemId: current.id, title: unquote(rename[2]!) } });
      continue;
    }
    const cancel = /\bcancel\s+(.+?)(?:\s*[,;:—]\s*|\s+-\s+|\s+(?:because|since|as)\s+)(.+)$/i.exec(clause) ?? /\bcancel\s+(.+)$/i.exec(clause);
    const toCancelled = /\b(?:move|mark|set|put|change)\s+(.+?)\s+(?:to|as)\s+cancell?ed\b(?:\s*[,;:—]\s*|\s+(?:because|since|as)\s+)?(.*)$/i.exec(clause);
    const cancelled = cancel ?? toCancelled;
    if (cancelled) {
      current = itemNamed(cancelled[1]!, records.items) ?? current;
      const reason = cancelled[2] ? unquote(cancelled[2]) : '';
      if (current) ops.push({ action: 'work_item.set_status', args: { workItemId: current.id, status: 'cancelled', ...(reason ? { cancelReason: reason } : {}) } });
      continue;
    }
    const move = /\b(?:move|mark|set|put|change)\s+(.+?)\s+(?:to|as|in(?:to)?)\s+(open|to do|todo|in progress|started|in review|review|done|complete|completed|cancell?ed)\b/i.exec(clause);
    if (move && !/\bpriority\b/i.test(move[1]!)) {
      current = itemNamed(move[1]!, records.items) ?? current;
      if (current) ops.push({ action: 'work_item.set_status', args: { workItemId: current.id, status: STATUS[move[2]!.toLowerCase()] } });
      continue;
    }
    const prio = /\b(raise|bump|increase|lower|drop|decrease|set|change)\b(.*?)\bpriority\b(?:.*?\bto (critical|high|medium|low))?/i.exec(clause);
    if (prio) {
      const named = /\bof (.+?)(?: to |$)/i.exec(clause)?.[1] ?? prio[2]!;
      current = itemNamed(named, records.items) ?? current;
      if (!current) continue;
      let value = prio[3]?.toLowerCase();
      if (!value) {
        const at = PRIORITY_ORDER.indexOf((current.priority ?? 'medium') as typeof PRIORITY_ORDER[number]);
        const up = /raise|bump|increase/i.test(prio[1]!);
        value = PRIORITY_ORDER[Math.max(0, Math.min(PRIORITY_ORDER.length - 1, at + (up ? 1 : -1)))];
      }
      ops.push({ action: 'work_item.set_priority', args: { workItemId: current.id, priority: value } });
    }
  }
  ctx.current = current;
  return { reply: ops.length ? 'Here is the change.' : '', operations: ops };
}

const NUMBER: Record<string, number> = { one: 1, a: 1, two: 2, three: 3, four: 4, six: 6 };
const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The decision a phrase names, by shared words, when one stands out. */
function decisionNamed(phrase: string, decisions: NonNullable<MapperRecords['decisions']> = []): NonNullable<MapperRecords['decisions']>[number] | null {
  const hit = itemNamed(phrase, decisions.map((d) => ({ id: d.id, title: d.topic, type: 'decision' })));
  return hit ? decisions.find((d) => d.id === hit.id) ?? null : null;
}

/** The person a phrase names: a full name, or a first name only one of the initiative's people has. */
function personNamed(phrase: string, people: MapperRecords['people'] = []): { personId: string; name: string } | null {
  const said = unquote(phrase).toLowerCase().replace(/^(?:me|myself)$/, '');
  if (!said) return null;
  const full = people.filter((p) => p.name.toLowerCase() === said);
  if (full.length === 1) return full[0]!;
  const first = people.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === said.split(/\s+/)[0]);
  return first.length === 1 ? first[0]! : null;
}

/**
 * W-16: the creates the forms used to be the only way to make: a sprint, an epic, a story, a brief note, a
 * decision linked as context, and the initiative's lead. Null when the request is none of them.
 */
function mapCreate(t: string, records: MapperRecords): { reply: string; operations: ProposedOperation[] } | null {
  const one = (reply: string, action: string, args: Record<string, unknown>) => ({ reply, operations: [{ action, args }] });
  const none = { reply: '', operations: [] };

  const sprint = /\b(?:start|create|add|open|begin|kick off|plan|new)\s+(?:a |the |our )?(?:new |next )?sprint\b(?:\s+(?:called|named))?\s*:?\s*(.*)$/i.exec(t);
  if (sprint) {
    let rest = sprint[1]!;
    let goal: string | null = null;
    const g = /,?\s+(?:with (?:the |a )?goal(?: of)?|goal:?|aiming to|so (?:that )?we can)\s+(.+)$/i.exec(rest);
    if (g) { goal = unquote(g[1]!); rest = rest.slice(0, g.index); }
    let startsOn = records.today && isDay(records.today) ? records.today : new Date().toISOString().slice(0, 10);
    let endsOn: string | null = null;
    const range = /,?\s+(?:from\s+)?(\d{4}-\d{2}-\d{2})\s+(?:to|until|through|-)\s+(\d{4}-\d{2}-\d{2})\b/i.exec(rest);
    const weeks = /,?\s+(?:for|lasting|of)\s+(\d+|one|a|two|three|four|six)\s+weeks?\b/i.exec(rest);
    if (range) { startsOn = range[1]!; endsOn = range[2]!; rest = rest.slice(0, range.index); }
    else if (weeks) { rest = rest.slice(0, weeks.index); }
    const n = weeks ? (NUMBER[weeks[1]!.toLowerCase()] ?? Number(weeks[1])) : 2;
    endsOn ??= addDays(startsOn, Math.max(1, n) * 7 - 1);
    const name = unquote(rest);
    if (!name) return none;
    return one('Here is the sprint to start.', 'sprint.create', { name, startsOn, endsOn, ...(goal ? { goal } : {}) });
  }

  const epic = /\b(?:add|create|start|new|open)\s+(?:an? |the )?(?:new )?epic\b(?:\s+(?:called|named|for))?\s*:?\s*(.+)$/i.exec(t);
  if (epic && !/\b(?:under|to) (?:the )?.+ epic$/i.test(t)) {
    const title = unquote(epic[1]!);
    return title ? one('Here is the new epic.', 'work_item.create_epic', { title }) : none;
  }

  // "add a story to the login epic for remember me": the epic first, the title after "for".
  const storyFor = /\b(?:add|create|new)\s+an? (?:new )?(?:story|work item|task)\s+(?:to|under|in)\s+(?:the )?(.+?)(?: epic)?\s+(?:for|called|named|:)\s+(.+)$/i.exec(t);
  if (storyFor) {
    const named = itemNamed(storyFor[1]!, records.items.filter((i) => i.type === 'epic'));
    return named ? one('Here is the new story.', 'work_item.create_story', { epicId: named.id, title: unquote(storyFor[2]!) }) : none;
  }
  // "add a story called X" with no epic named: it sits under the initiative.
  const storyBare = /\b(?:add|create|new)\s+an? (?:new )?(?:story|work item|task)\b(?:\s+(?:called|named|for))?\s*:?\s*(.+)$/i.exec(t);
  // "add a story X under Y" (and "… to the Y epic") is the older phrasing below, so it is left to it.
  if (storyBare && !/\sunder\s|\sto (?:the )?.+ epic$/i.test(storyBare[1]!)) {
    const title = unquote(storyBare[1]!);
    return title ? one('Here is the new story.', 'work_item.create_story', { title }) : none;
  }

  const note = /^(?:please\s+)?(?:(?:add|leave|write|put) a (?:planning )?note (?:on|to|for)|note (?:on|for))\s+(?:the brief (?:of|on|for)\s+)?(.+?)\s*(?::|—|\s-\s|,\s*(?:saying|that))\s*(.+)$/i.exec(t);
  if (note) {
    const item = itemNamed(note[1]!, records.items);
    return item ? one('Here is the note for the brief.', 'work_item.add_note', { workItemId: item.id, text: unquote(note[2]!) }) : none;
  }

  // CO-2: "reopen the session lifetime decision because …", "reopen the decision on … , …". Without a reason the card asks.
  const reopen = /^(?:please\s+)?reopen\s+(?:the\s+)?(?:decision\s+(?:on|about)\s+(.+?)|(.+?)\s+decision)(?:\s*(?:,|—|\s-\s|\bbecause\b|:)\s*(.+))?$/i.exec(t);
  if (reopen && !/^(?:the |this )?initiative$/i.test((reopen[1] ?? reopen[2])!.trim())) {
    const decision = decisionNamed((reopen[1] ?? reopen[2])!, records.decisions);
    const reason = reopen[3] ? unquote(reopen[3]) : '';
    return decision ? one(reason ? 'Here is the decision to reopen.' : 'Here is the decision to reopen. Say why before you apply it.', 'decision.reopen', { decisionId: decision.id, ...(reason ? { reason } : {}) }) : none;
  }

  const link = /\b(?:link|attach|connect)\s+(?:the\s+)?(?:decision\s+(?:on\s+)?)?(.+?)(?:\s+decision)?\s+(?:to|with|on)\s+(?:the brief (?:of|on|for)\s+)?(.+)$/i.exec(t)
    ?? (() => { const m = /\badd\s+(?:the\s+)?(.+?)\s+decision\s+(?:as context\s+)?(?:to|on)\s+(?:the brief (?:of|on|for)\s+)?(.+)$/i.exec(t); return m; })();
  if (link) {
    const decision = decisionNamed(link[1]!, records.decisions);
    const item = itemNamed(link[2]!, records.items);
    return decision && item ? one('Here is the context for the brief.', 'work_item.link_decision', { workItemId: item.id, decisionId: decision.id }) : none;
  }

  const lead = /\bmake\s+(.+?)\s+(?:the\s+)?(?:new\s+)?(?:lead|owner)\b/i.exec(t)
    ?? /\b(?:change|set|switch)\s+(?:the\s+)?(?:initiative's\s+)?(?:lead|owner)\s+to\s+(.+)$/i.exec(t)
    ?? /\bhand\s+(?:the |this )?initiative\s+(?:over\s+)?to\s+(.+)$/i.exec(t);
  if (lead) {
    const person = personNamed(lead[1]!, records.people);
    return person ? one('Here is the change of lead.', 'initiative.set_owner', { ownerId: person.personId }) : none;
  }
  return null;
}

/** The sprint a phrase names: "current", "this" or "active" is the running one, "next" the first planned one, else by its name. */
function sprintNamed(phrase: string | undefined, sprints: MapperRecords['sprints'] = []): { id: string; name: string; status: string } | null {
  const p = (phrase ?? '').trim().toLowerCase().replace(/^(?:the|our)\s+/, '');
  const live = sprints.filter((s) => s.status !== 'done');
  if (!p || /^(?:current|this|active|running|present)$/.test(p)) return sprints.find((s) => s.status === 'active') ?? (!p ? live.find((s) => s.status === 'planned') ?? null : null);
  if (/^(?:next|upcoming|planned|following)$/.test(p)) return sprints.find((s) => s.status === 'planned') ?? null;
  if (/^(?:last|previous)$/.test(p)) return [...sprints].reverse().find((s) => s.status === 'done') ?? null;
  const exact = sprints.find((s) => s.name.toLowerCase() === p);
  if (exact) return exact;
  // "sprint 9", "the 9 sprint": its number.
  const num = /(?:^|\s)(\d+)(?:\s|$)/.exec(p)?.[1];
  const byNumber = num ? sprints.filter((s) => new RegExp(`\\bsprint\\s+${num}\\b`, 'i').test(s.name)) : [];
  if (byNumber.length === 1) return byNumber[0]!;
  const hit = itemNamed(p, sprints.map((s) => ({ id: s.id, title: s.name, type: 'sprint' })));
  return hit ? sprints.find((s) => s.id === hit.id) ?? null : null;
}

/** A person: one of the initiative's people by name, or the asker for "me". */
function personOrMe(phrase: string, records: MapperRecords): { personId: string; name: string } | null {
  if (/^(?:me|myself)$/i.test(phrase.trim())) return records.me ?? null;
  return personNamed(phrase, records.people);
}

/** The option of a decision a phrase names: its label, or the one sharing the most words. */
function optionNamed(phrase: string, options: Array<{ id: string; label: string }> = []): { id: string; label: string } | null {
  const p = unquote(phrase).toLowerCase();
  const exact = options.find((o) => o.label.toLowerCase() === p);
  if (exact) return exact;
  const hit = itemNamed(p, options.map((o) => ({ id: o.id, title: o.label, type: 'option' })));
  return hit ? options.find((o) => o.id === hit.id) ?? null : null;
}

const splitList = (s: string): string[] => s.split(/\s*(?:,|\band\b|&)\s*/i).map((x) => unquote(x).replace(/^#/, '')).filter(Boolean);

/**
 * The rest of Work by instruction: the sprint board (into and out of a sprint, start, complete, rename, goal,
 * dates), deciding or rejecting a decision, assigning, labels, the description, and an item's own lifecycle
 * (start, send for review, finish, reopen). Null when the clause is none of them.
 */
function mapWork(t: string, records: MapperRecords, ctx: MapContext): { reply: string; operations: ProposedOperation[] } | null {
  const one = (reply: string, action: string, args: Record<string, unknown>) => ({ reply, operations: [{ action, args }] });
  const item = (phrase: string, pool = records.items) => {
    const named = /^(?:it|this|that|this one|that one|them)$/i.test(phrase.trim()) ? null : itemNamed(phrase, pool);
    const hit = named ?? ctx.current;
    if (hit) ctx.current = hit;
    return hit;
  };
  const sprints = records.sprints ?? [];

  // ── The sprint board ──
  const out = /^(?:take|remove|pull|move|drop|kick|get)\s+(.+?)\s+(?:out of|off|from)\s+(?:the\s+)?(?:(.+?)\s+)?sprint$/i.exec(t)
    ?? /^(?:move|send|put|push|return)\s+(.+?)\s+back\s+(?:to|into)\s+(?:the\s+)?backlog$/i.exec(t);
  if (out) {
    const it = item(out[1]!);
    const sprint = out[2] ? sprintNamed(out[2], sprints) : sprints.find((s) => s.id === it?.sprintId) ?? null;
    return it && sprint ? one('Here is the change to the sprint.', 'sprint.remove_item', { workItemId: it.id, sprintId: sprint.id }) : null;
  }
  const into = /^(?:add|put|move|pull|bring|schedule|plan|drag|push|slot)\s+(.+?)\s+(?:in|into|to|for|onto)\s+(?:the\s+)?(?:(.+?)\s+)?sprint$/i.exec(t)
    ?? /^(?:add|put|move|pull|bring|schedule|plan|drag|push|slot)\s+(.+?)\s+(?:in|into|to|for|onto)\s+(?:the\s+)?(sprint\s+\d+)$/i.exec(t);
  if (into) {
    const sprint = sprintNamed(into[2], sprints);
    const it = item(into[1]!);
    return it && sprint ? one('Here is the change to the sprint.', 'sprint.add_item', { workItemId: it.id, sprintId: sprint.id }) : null;
  }
  const start = /^(?:start|kick off|begin|launch|open)\s+(?:the\s+)?(.+?)\s+sprint$/i.exec(t) ?? /^(?:start|kick off|begin|launch)\s+sprint\s+(.+)$/i.exec(t);
  if (start) {
    const sprint = sprintNamed(start[1], sprints.filter((s) => s.status === 'planned'));
    if (sprint) return one('Here is the sprint to start.', 'sprint.start', { sprintId: sprint.id });
  }
  const complete = /^(?:complete|finish|end|close|wrap up|wrap)\s+(?:the\s+)?(?:(.+?)\s+)?sprint$/i.exec(t);
  if (complete) {
    const sprint = sprintNamed(complete[1], sprints.filter((s) => s.status === 'active'));
    return sprint ? one('Here is the sprint to complete.', 'sprint.complete', { sprintId: sprint.id }) : null;
  }
  const goal = /^(?:set|change|update|make)\s+(?:the\s+)?(?:(.+?)\s+)?sprint(?:'s)?\s+goal\s+(?:to|:)\s*(.+)$/i.exec(t);
  if (goal) {
    const sprint = sprintNamed(goal[1], sprints);
    return sprint ? one('Here is the sprint change.', 'sprint.update', { sprintId: sprint.id, goal: unquote(goal[2]!) }) : null;
  }
  const renameSprint = /^rename\s+(?:the\s+)?(.+?)\s+sprint\s+to\s+(.+)$/i.exec(t);
  if (renameSprint) {
    const sprint = sprintNamed(renameSprint[1], sprints);
    return sprint ? one('Here is the sprint change.', 'sprint.update', { sprintId: sprint.id, name: unquote(renameSprint[2]!) }) : null;
  }
  const dates = /^(?:extend|move|push|end|shorten)\s+(?:the\s+)?(?:(.+?)\s+)?sprint(?:'s end)?\s+(?:to|until|on)\s+(\d{4}-\d{2}-\d{2})$/i.exec(t);
  if (dates) {
    const sprint = sprintNamed(dates[1], sprints);
    return sprint ? one('Here is the sprint change.', 'sprint.update', { sprintId: sprint.id, endsOn: dates[2] }) : null;
  }

  // ── Decisions ──
  const reject = /^reject\s+(?:the\s+)?(?:decision\s+(?:on|about)\s+)?(.+?)(?:\s+decision)?(?:\s*(?:,|—|\s-\s|\bbecause\b|:)\s*(.+))?$/i.exec(t);
  if (reject) {
    const d = decisionNamed(reject[1]!, records.decisions);
    if (d) return one('Here is the decision to reject.', 'decision.decide', { decisionId: d.id, outcome: 'rejected', rationale: reject[2] ? unquote(reject[2]) : 'Rejected' });
  }
  const goWith = /^(?:go with|choose|pick|take|select|settle on)\s+(.+?)\s+(?:for|on|in)\s+(?:the\s+)?(?:decision\s+(?:on|about)\s+)?(.+?)(?:\s+decision)?(?:\s*(?:,|because)\s+(.+))?$/i.exec(t);
  const decideAs = /^(?:decide|settle|resolve)\s+(?:the\s+)?(?:decision\s+(?:on|about)\s+)?(.+?)(?:\s+decision)?\s*(?::|—|\s-\s|\bas\b|\bwith\b|\bin favou?r of\b|\bfor\b)\s*(.+)$/i.exec(t);
  for (const [decisionPhrase, optionPhrase, why] of [goWith ? [goWith[2]!, goWith[1]!, goWith[3]] : null, decideAs ? [decideAs[1]!, decideAs[2]!, undefined] : null].filter(Boolean) as Array<[string, string, string | undefined]>) {
    const d = decisionNamed(decisionPhrase, records.decisions);
    if (!d) continue;
    const opt = optionNamed(optionPhrase, d.options);
    return one('Here is the decision.', 'decision.decide', { decisionId: d.id, outcome: 'resolved',
      ...(opt ? { optionId: opt.id } : { rationale: unquote(optionPhrase) }), ...(opt && why ? { rationale: unquote(why) } : {}) });
  }

  // ── Who does it ──
  const unassign = /^(?:unassign|un-assign)\s+(.+)$/i.exec(t) ?? /^assign\s+(.+?)\s+to\s+(?:no ?one|nobody)$/i.exec(t);
  if (unassign) {
    const it = item(unassign[1]!);
    return it ? one('Here is the change.', 'work_item.set_assignee', { workItemId: it.id, assigneeId: null }) : null;
  }
  const assign = /^(?:assign|give|hand|reassign)\s+(.+?)\s+to\s+(.+)$/i.exec(t) ?? /^(?:have|let)\s+(.+?)\s+(?:take|own|pick up|do)\s+(.+)$/i.exec(t);
  if (assign && !/\binitiative\b/i.test(assign[1]!)) {
    const [itemPhrase, personPhrase] = /^(?:have|let)/i.test(t) ? [assign[2]!, assign[1]!] : [assign[1]!, assign[2]!];
    const person = personOrMe(personPhrase, records);
    const it = person ? item(itemPhrase) : null;
    if (it && person) return one('Here is the change.', 'work_item.set_assignee', { workItemId: it.id, assigneeId: person.personId });
  }

  // ── Labels and the description ──
  const addLabel = /^(?:label|tag)\s+(.+?)\s+(?:as|with)\s+(.+)$/i.exec(t);
  const addLabel2 = /^add\s+(?:the\s+|a\s+)?(.+?)\s+(?:label|tag)s?\s+to\s+(.+)$/i.exec(t);
  const dropLabel = /^(?:remove|drop|take off|untag)\s+(?:the\s+)?(.+?)\s+(?:label|tag)s?\s+(?:from|off)\s+(.+)$/i.exec(t);
  if (addLabel || addLabel2 || dropLabel) {
    const [labelPhrase, itemPhrase] = addLabel ? [addLabel[2]!, addLabel[1]!] : addLabel2 ? [addLabel2[1]!, addLabel2[2]!] : [dropLabel![1]!, dropLabel![2]!];
    const it = item(itemPhrase);
    if (!it) return null;
    const have = it.labels ?? [];
    const named = splitList(labelPhrase).map((l) => l.toLowerCase());
    const next = dropLabel ? have.filter((l) => !named.includes(l.toLowerCase())) : [...new Set([...have, ...named])];
    return one('Here is the change.', 'work_item.set_labels', { workItemId: it.id, labels: next });
  }
  const describe = /^(?:set|change|update|rewrite)\s+(?:the\s+)?description\s+(?:of|on|for)\s+(.+?)\s+to\s*:?\s*(.+)$/i.exec(t) ?? /^describe\s+(.+?)\s+as\s+(.+)$/i.exec(t);
  if (describe) {
    const it = item(describe[1]!);
    return it ? one('Here is the change.', 'work_item.set_description', { workItemId: it.id, description: unquote(describe[2]!) }) : null;
  }

  // ── An item's own lifecycle ──
  const makePrio = /^make\s+(.+?)\s+(critical|high|medium|low)(?:\s+priority)?$/i.exec(t);
  if (makePrio && !/\b(?:lead|owner)\b/i.test(t)) {
    const it = item(makePrio[1]!);
    return it ? one('Here is the change.', 'work_item.set_priority', { workItemId: it.id, priority: makePrio[2]!.toLowerCase() }) : null;
  }
  const lifecycle: Array<[RegExp, string]> = [
    [/^(?:start(?:\s+work(?:ing)?\s+on)?|pick up|begin(?:\s+work\s+on)?)\s+(.+)$/i, 'in_progress'],
    [/^(?:send|put|submit)\s+(.+?)\s+(?:up\s+)?for\s+review$/i, 'in_review'],
    [/^(?:finish|complete|close(?:\s+out)?|resolve|ship)\s+(.+)$/i, 'done'],
    [/^reopen\s+(.+)$/i, 'open'],
  ];
  for (const [re, status] of lifecycle) {
    const m = re.exec(t);
    if (!m || /\b(?:sprint|initiative|decision|epic called|story called)\b/i.test(m[1]!)) continue;
    const it = item(m[1]!);
    if (it) return one('Here is the change.', 'work_item.set_status', { workItemId: it.id, status });
  }
  return null;
}

/** A request that reads as a follow-up on the proposal still waiting ("also …", "make it … instead", "drop the …"). */
export function looksLikeFollowUp(text: string): boolean {
  const t = text.trim();
  return /^(?:also|and|plus|instead|actually|no\b|not\b|wait|drop|remove the|skip|forget|leave out|don't|do not|never ?mind|scrap|lose the|make it|make that|change it|change that|then|but)\b/i.test(t)
    || /\b(?:instead|too|as well|it|them|that one)\b/i.test(t);
}

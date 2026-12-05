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
  items: Array<{ id: string; title: string; type: string; priority?: string }>;
  /** W-16: the initiative's decisions (for "link the … decision") and its people (for "make … the lead"). */
  decisions?: Array<{ id: string; topic: string }>;
  people?: Array<{ personId: string; name: string }>;
  /** The day a sprint without dates starts on (YYYY-MM-DD); today when left out. */
  today?: string;
}

export type ProposedOperation = { action: string; args: Record<string, unknown> };

const VERBS = 'cancel|move|mark|set|put|change|raise|bump|lower|rename|assign|unassign|close|reopen|create|add|decide|reject|label|make|update|retitle|start|begin|kick|note|link|attach|hand|ask|new';
const LEAD = new RegExp(`^(?:please\\s+|(?:can|could|would) you\\s+|i want (?:you )?to\\s+|let's\\s+|we (?:need|have|ought) to\\s+|we should\\s+)?(?:${VERBS})\\b`, 'i');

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

/** Map a request to operations, or return an empty list when no phrasing fits. */
export function mapRequest(text: string, records: MapperRecords): { reply: string; operations: ProposedOperation[] } {
  const t = text.trim().replace(/\s+/g, ' ');
  const ops: ProposedOperation[] = [];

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
  let current: MapperRecords['items'][number] | null = null;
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
  return { reply: ops.length ? 'Here is the change.' : '', operations: ops };
}

const NUMBER: Record<string, number> = { one: 1, a: 1, two: 2, three: 3, four: 4, six: 6 };
const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The decision a phrase names, by shared words, when one stands out. */
function decisionNamed(phrase: string, decisions: MapperRecords['decisions'] = []): { id: string; topic: string } | null {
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

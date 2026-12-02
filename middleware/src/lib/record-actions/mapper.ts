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
// A cancel or a close without a reason is still proposed: the card asks for it.

import { WORK_ITEM_PRIORITIES } from './registry.js';

export interface MapperRecords {
  initiative: { id: string; name: string };
  items: Array<{ id: string; title: string; type: string; priority?: string }>;
}

export type ProposedOperation = { action: string; args: Record<string, unknown> };

const VERBS = 'cancel|move|mark|set|put|change|raise|bump|lower|rename|assign|unassign|close|reopen|create|add|decide|reject|label|make|update|retitle';
const LEAD = new RegExp(`^(?:please\\s+|(?:can|could|would) you\\s+|i want (?:you )?to\\s+|let's\\s+)?(?:${VERBS})\\b`, 'i');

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

  const decision = /\braise an? (?:new )?decision (?:on|about|for) (.+?)(?:,? with (?:these |the )?(?:two |three |\d )?options?:? (.+))?$/i.exec(t);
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

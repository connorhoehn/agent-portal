// The mock world's Decide (ledger M-7): no model, no network, no spend. `decide.ts` builds the same request it sends the provider;
// this answers it by a small rule table instead, so walks, the dry scenarios and local runs exercise the whole turn (floor, Act,
// Speak, cards, private reads) without a key. Picked only by orchestrator.ts `mockHandsfree`, which runs only when the mock world is
// on and MEETING_ASSISTANT_LIVE is not (`mockTranscriptEnabled() && !liveForced()`), never in production.
//
// What it answers, first match wins:
//   1. A scripted decision for this exact sentence (`scriptDecision`; the dev injector registers one when a line carries `decide`).
//   2. A core tool the words plainly ask for: stop listening, leave, never mind, or a request that breaks off.
//   3. A family's rules (`addScriptRules`), then the table below. A rule's tool that the asker was not offered is `cannot_help`.
//   4. Nothing matched: named and addressed (name.ts findAddress), a free role gets the fallback sentence and a forced one
//      `cannot_help`; the name only mentioned, or a follow-up or a held sentence with no rule, is not for Milo (`stay_silent`).
import { findAddress } from '../name.js';
import type { TextToolReply, TextToolRequest } from '../../voice/openai-text.js';

export type ScriptStep =
  | { say: string }
  | { call: { name: string; args: Record<string, unknown> } };

export interface ScriptRule {
  id: string;
  /** Matched against the request with the name, its end punctuation and a leading "please" removed. */
  match: RegExp;
  run(m: RegExpMatchArray): ScriptStep;
}

/** The model name the mock's Decide is traced and metered under (it reports no usage, so nothing is charged). */
export const SCRIPTED_DECIDE_MODEL = 'scripted-decide';

export const SCRIPT_FALLBACK = 'I can help with work items, search and budgets in this walk.';

/** The whole rule table; first match wins. Exported so tests and the journey read the same rules. */
export const SCRIPT_RULES: readonly ScriptRule[] = [
  { id: 'arithmetic', match: /^what(?:'s| is) (?:two|2) plus (?:two|2)$/i, run: () => ({ say: 'Four.' }) },
  {
    // The catalogue's work-item form takes a title, an initiative, a type and an owner: a spoken "assign it to …" is its assignee.
    id: 'create-work-item', match: /^create a work item for (.+?)(?: and assign it to (.+))?$/i,
    run: (m) => ({ call: { name: 'create', args: { kind: 'work-item', fields: { title: m[1]!.trim().slice(0, 200), ...(m[2] ? { assignee: m[2].trim().slice(0, 120) } : {}) } } } }),
  },
  {
    id: 'budget', match: /^(?:how much (?:budget|money) do i have(?: left)?|what(?:'s| is) my budget|how much (?:have i|did i) spen[dt](?: this month)?)$/i,
    run: () => ({ call: { name: 'budget', args: { scope: 'me' } } }),
  },
  // The meeting's own tools (meeting-tools.ts), before search: "note that …", the list so far, a catch-up, past decisions.
  { id: 'meeting-note', match: /^(?:note|record|remember|write down)(?: that| this:?)?\s+(.{3,300})$/i, run: (m) => ({ call: { name: 'meeting_note', args: { text: m[1]!.trim() } } }) },
  { id: 'meeting-list', match: /^what(?:'s| are| is| have)(?: the| our| we)? (actions|action items|decisions|decided|notes|list)(?: so far| we have)?$/i,
    run: (m) => ({ call: { name: 'meeting_list_so_far', args: /action/i.test(m[1]!) ? { only: 'action' } : /decid|decision/i.test(m[1]!) ? { only: 'decision' } : {} } }) },
  { id: 'meeting-catch-up', match: /^(?:what did i miss|catch me up|can you catch me up|fill me in)$/i, run: () => ({ call: { name: 'meeting_catch_up', args: {} } }) },
  { id: 'meeting-past', match: /^what did we (?:decide|agree)(?: on| about)? (.{3,120}?)(?: last week| yesterday| last time| before)?$/i, run: (m) => ({ call: { name: 'meeting_past_decisions', args: { topic: m[1]!.trim() } } }) },
  { id: 'search', match: /^(?:find|search for|search) (.+)$/i, run: (m) => ({ call: { name: 'search', args: { query: m[1]!.trim().slice(0, 200) } } }) },
];

/** The core tools' plain asks. A pause and a leave are Milo's own; "never mind" takes a request back. */
const CORE_RULES: ReadonlyArray<{ tool: string; match: RegExp }> = [
  { tool: 'pause_listening', match: /^(?:(?:please )?stop listening|pause(?: listening)?|be quiet(?: for now)?|mute yourself)\b/i },
  { tool: 'leave_call', match: /^(?:(?:you can|you may) (?:leave|go)(?: now)?|leave the call|drop off(?: the call)?)\b/i },
  { tool: 'cancel', match: /^(?:never ?mind|cancel(?: that)?|forget it)$/i },
  // A request that stops mid-thought: it ends on a word a request never ends on, or trails off.
  { tool: 'keep_listening', match: /(?:\.\.\.|…|\b(?:can you|could you|and|the|for|to|a|an|of|how much|um|uh))$/i },
];

/** Rules a family adds for its own tools, tried before the table above; a rule is followed only when its tool was offered. */
const familyRules: ScriptRule[] = [];
export function addScriptRules(rules: readonly ScriptRule[]): () => void {
  familyRules.push(...rules);
  return () => { for (const r of rules) { const i = familyRules.indexOf(r); if (i >= 0) familyRules.splice(i, 1); } };
}

const MAX_SCRIPTED = 500;
const scripted = new Map<string, ScriptStep>();
const keyOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9']+/g, ' ').trim();
/** Decide `step` whenever exactly this sentence is heard (the newest wins; the oldest are forgotten past 500). */
export function scriptDecision(text: string, step: ScriptStep): void {
  const k = keyOf(text);
  if (!k) return;
  scripted.delete(k);
  scripted.set(k, step);
  if (scripted.size > MAX_SCRIPTED) scripted.delete(scripted.keys().next().value as string);
}
/** Tests start clean. */
export function forgetScriptedDecisions(): void { scripted.clear(); }

/** The request's words with the name, a leading "please" and the end punctuation removed. */
export function requestWords(sentence: string): string {
  const rest = findAddress(sentence)?.rest ?? sentence;
  return rest.trim().replace(/^please[,\s]+/i, '').replace(/[.!?\s]+$/, '').trim();
}

/** The step for one sentence and the tools offered; null when nothing matched. */
export function scriptFor(sentence: string, offered: ReadonlySet<string>): ScriptStep | null {
  // A request said after the name alone reaches Decide merged ("Milo? What is the capital of Spain?", after keep_listening): the
  // decision scripted for the line that carried the request still applies to it.
  const own = scripted.get(keyOf(sentence)) ?? scripted.get(keyOf(findAddress(sentence)?.rest ?? ''));
  if (own) return own;
  const t = requestWords(sentence);
  for (const r of CORE_RULES) if (r.match.test(t)) return { call: { name: r.tool, args: {} } };
  for (const rule of familyRules) {
    const m = rule.match.exec(t);
    if (!m) continue;
    const step = rule.run(m);
    if (!('call' in step) || offered.has(step.call.name)) return step;
  }
  for (const rule of SCRIPT_RULES) {
    const m = rule.match.exec(t);
    if (m) return rule.run(m);
  }
  return null;
}

const SENTENCE = /(?:^|\n)Sentence: "([\s\S]*)"\s*$/;
const BY_NAME = /How it reached you: they said your name/;

/** Answer Decide's request as the provider would, from the rule table. Same signature as `requestToolChoice`; never throws. */
export async function scriptedDecideRequest(req: TextToolRequest): Promise<TextToolReply> {
  const sentence = SENTENCE.exec(req.input)?.[1] ?? '';
  const offered = new Set(req.tools.map((t) => t.name));
  const free = req.toolChoice === 'auto';
  const tool = (name: string, args: Record<string, unknown> = {}): TextToolReply =>
    ({ call: { name: offered.has(name) ? name : 'cannot_help', arguments: offered.has(name) ? JSON.stringify(args) : '{}' }, text: '', usage: null, ms: 0 });
  const step = scriptFor(sentence, offered);
  if (step && 'call' in step) return tool(step.call.name, step.call.args);
  if (step) return free ? { call: null, text: step.say, usage: null, ms: 0 } : tool('cannot_help');
  if (!BY_NAME.test(req.input)) return tool('stay_silent');
  // The name said without addressing Milo ("I asked Milo about it yesterday", "Milo grain prices are up"): the instructions say
  // mentioning the name is not asking (decide.ts stay_silent), so the stand-in answers as an instructed model does. The turn owner
  // still hands every sentence with the name to Decide (floor.ts hasName); only a paid run shows the real model's choice (E-8).
  const address = findAddress(sentence);
  if (address === null) return tool('stay_silent');
  // The name alone ("Milo?"): the request is still to come, and the instructions say to wait for it (decide.ts keep_listening).
  const onlyTheName = address.rest === '' && sentence.replace(/[\s,.!?…:;"'-]+/g, ' ').trim().split(' ').length === 1;
  if (onlyTheName && offered.has('keep_listening')) return tool('keep_listening');
  return free ? { call: null, text: SCRIPT_FALLBACK, usage: null, ms: 0 } : tool('cannot_help');
}

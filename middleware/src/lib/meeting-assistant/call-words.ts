// The words of tool turns: how a call is classed and described on its card, and what an ended or refused turn says.
// Split out of orchestrator.ts (M-7); the runtime itself is the class chain call-lifecycle → call-lines → tool-turns → call-watch.
import { randomBytes } from 'node:crypto';
import { voiceTool } from '../voice/catalogue.js';
import { ASSISTANT_NAME } from './chat-types.js';
import { isPrivateRead, meetingWrites } from './instructions.js';
import { NOT_PERMITTED_PUBLIC } from './work-turn.js';
import { type TurnKind } from './types.js';
import { MAX_ARGS_BYTES, type CallRun } from './call-run.js';

/**
 * Why a turn waiting on its asker was ended: its time ran out, Milo was paused or its session replaced under it, or Milo left the call
 * (dismissed, its time limit, a lost connection, the call ending) or the service restarted. Each cause has its own words, so nothing
 * that ended because Milo left is ever put on the asker.
 */
export type ExpiryCause = 'timeout' | 'paused' | 'replaced' | 'left' | 'dismissed' | 'limit' | 'lost' | 'restarted';
/** Why Milo's run stopped: the cause its open turns are ended with. */
export type StopReason = Extract<ExpiryCause, 'left' | 'dismissed' | 'limit' | 'lost'>;
export const EXPIRY_WORDS: Readonly<Record<ExpiryCause, { model: string; chat: (name: string) => string; card: string | null }>> = {
  timeout: { model: 'the person who asked is not available', chat: (n) => `${ASSISTANT_NAME} could not finish ${n}'s request because ${n}'s browser did not respond. Ask again.`, card: null },
  paused: { model: `${ASSISTANT_NAME} was paused`, chat: (n) => `${ASSISTANT_NAME} was paused before it could finish ${n}'s request. Ask again once it is listening.`, card: `${ASSISTANT_NAME} was paused before this was done. Ask again once it is listening.` },
  replaced: { model: `${ASSISTANT_NAME}'s session was restarted`, chat: (n) => `${ASSISTANT_NAME}'s session was restarted before it could finish ${n}'s request. Ask again.`, card: `${ASSISTANT_NAME}'s session was restarted before this was done. Ask again.` },
  left: { model: `${ASSISTANT_NAME} has left the call`, chat: (n) => `${ASSISTANT_NAME} left the call before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} left the call before this was done.` },
  dismissed: { model: `${ASSISTANT_NAME} was dismissed`, chat: (n) => `${ASSISTANT_NAME} was dismissed before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} was dismissed before this was done.` },
  limit: { model: `${ASSISTANT_NAME} reached its time limit`, chat: (n) => `${ASSISTANT_NAME} reached its time limit before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} reached its time limit before this was done.` },
  lost: { model: `${ASSISTANT_NAME} lost its connection`, chat: (n) => `${ASSISTANT_NAME} lost its connection before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} lost its connection before this was done.` },
  restarted: { model: `${ASSISTANT_NAME} was restarted`, chat: (n) => `${ASSISTANT_NAME} was restarted before it could finish ${n}'s request. Ask again once it is listening.`, card: `${ASSISTANT_NAME} was restarted before this ran. Ask again once it is listening.` },
};

/** A request the asker's role does not allow: the call reads the first line, the asker alone the second. */
export { NOT_PERMITTED_PUBLIC };
export const NOT_PERMITTED_PRIVATE = `${ASSISTANT_NAME} did not do that because it needs a permission your role here does not include. Someone who has it can ask ${ASSISTANT_NAME}, or an admin can help.`;
/** What a private read posts when the asker's browser sent no sentence of its own. */
export const PRIVATE_FALLBACK = 'Your answer is in your notifications.';
/** What a private read posts when it did not work. */
export const PRIVATE_FAILED = `${ASSISTANT_NAME} could not get that. Ask again.`;
export const PRIVATE_SAY_MAX = 600;
/** The call chat's line for a private read: who was answered, never what (audit B2). */
export const privatelyAnswered = (name: string): string => `Answered privately for ${name}.`;
/** How long the turn owner waits for the asker's browser to answer a read before it gives the floor back (a later answer is posted). */
export const OWNER_READ_WAIT_MS = 20_000;
/** The longest line the turn owner says for a read: two short sentences. */
export const OWNER_SAY_MAX = 300;
/** A read whose browser sent no sentence. */
export const OWNER_NOTHING_TO_SAY = `${ASSISTANT_NAME} looked it up, but there was nothing to say.`;
/** One plain-text line of at most `max` characters: control characters dropped, whitespace collapsed. */
export const plainSentence = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export const newId = (): string => randomBytes(5).toString('hex');
export const capText = (v: unknown, n: number): string => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * The kind of a tool call. In a meeting every tool that changes anything goes through a card, whatever the voice catalogue's
 * `confirm` / `noConfirm` flags say (they are for one person's own dock): the catalogue marks a read-only tool with `kind: 'read'`,
 * so any other kind is a write. Decision 6's private list is the other exception.
 */
export function classifyCall(name: string, args: unknown): TurnKind | null {
  const tool = voiceTool(name);
  if (!tool) return null;
  if (meetingWrites(tool)) return 'write';
  return isPrivateRead(name, args) ? 'private-read' : 'read';
}

export const KIND_LABELS: Readonly<Record<string, string>> = { 'work-item': 'work item', 'saved-search': 'saved search', 'access-request': 'access request' };

/** One argument value in words: scalars as they are, lists joined, nothing cut (the whole call is at most MAX_ARGS_BYTES). */
export const argText = (v: unknown): string => (typeof v === 'string' ? v : String(v)).replace(/\s+/g, ' ').trim();

/** Every leaf of the arguments as `path: value`, so the card hides nothing the tool will receive (audit B7). */
export function argLines(value: unknown, path: string, out: string[]): void {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    if (value.every((x) => x === null || typeof x !== 'object')) { if (value.length) out.push(`${path}: ${value.map(argText).join(', ')}`); return; }
    value.forEach((x, i) => argLines(x, `${path} ${i + 1}`, out));
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) argLines(v, path ? `${path} ${k}` : k, out);
    return;
  }
  out.push(`${path}: ${argText(value)}`);
}

/**
 * A human line and the detail lines for a write's card. Built from the catalogue's own names and the call's own arguments.
 * The detail lists EVERY argument the tool will receive, nested ones included: the asker confirms what they can read.
 * `title` is the record's own name for the card's headline, and `does` what confirming will do in plain words ("Creates a work item");
 * the card adds where it lands. Neither carries a tool name, an id or a `key: value` row.
 */
export function describeCall(name: string, args: unknown): { summary: string; detail: string[]; title?: string; does?: string } {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const fields = a['fields'] && typeof a['fields'] === 'object' && !Array.isArray(a['fields']) ? a['fields'] as Record<string, unknown> : {};
  const detail: string[] = [];
  // The record's own fields first, under their own names; then every other argument.
  argLines(fields, '', detail);
  for (const [k, v] of Object.entries(a)) if (k !== 'fields') argLines(v, k, detail);
  if (name === 'create') {
    const kind = capText(a['kind'], 40), title = capText(fields['title'] ?? fields['name'], 120);
    const label = KIND_LABELS[kind] ?? (kind || 'record');
    return { summary: `Create a ${label}${title ? ` titled "${title}"` : ''}`, detail, ...(title ? { title } : {}), does: `Creates a ${label}` };
  }
  if (name === 'set_status') {
    const status = capText(a['status'], 20), message = capText(a['message'], 120);
    return { summary: `Set your status to ${status || 'a new value'}${message ? `: ${message}` : ''}`, detail };
  }
  // Every other write is said from its own arguments: what will change, on what, to what. The catalogue's `says` line is a
  // sample sentence for the voice dock ("Approving the request"), so it is never the headline: a reject must read as a reject.
  if (name === 'update') return { summary: updateSummary(a, fields), detail };
  if (name === 'decide') return { summary: decideSummary(a), detail };
  if (name === 'queue_work') return { summary: queueSummary(a), detail };
  if (name === 'message') return { summary: messageSummary(a), detail };
  return { summary: 'Make the change that was asked for', detail };
}

/** A record a write names, in words: a name in quotes, a position as a position, a typed reference by its kind only. */
export function recordWords(ref: unknown): string {
  const r = capText(ref, 120);
  if (!r) return 'a record';
  if (/^\d{1,2}$/.test(r)) return `item ${r} of the last list`;
  if (r === 'report:program') return 'the program report';
  const typed = /^([a-z][a-z-]*):[^\s]+$/i.exec(r);
  if (typed) { const k = typed[1]!.toLowerCase(), label = REF_LABELS[k] ?? k.replace(/-/g, ' '); return `${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label}`; }
  return `"${r}"`;
}
export const REF_LABELS: Readonly<Record<string, string>> = { ...KIND_LABELS, 'hitl-approval': 'pending transaction', 'review-item': 'standing grant', 'runbook-proposal': 'runbook proposal', request: 'access request', dm: 'direct message' };
export const shortQuote = (v: unknown, n = 80): string => { const t = capText(v, 2000); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
export const STATUS_WORDS: Readonly<Record<string, string>> = { in_progress: 'in progress', in_review: 'in review' };
export const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
export function joinClauses(parts: string[]): string {
  const [first, ...rest] = parts;
  if (!first) return '';
  const tail = rest.map(lowerFirst);
  return tail.length ? `${first}${tail.length > 1 ? `, ${tail.slice(0, -1).join(', ')}` : ''} and ${tail.at(-1)}` : first;
}

/** An update in words: "Set "Runbook" to cancelled", "Assign "Runbook" to Ada", "Pause "Nightly digest"". */
export function updateSummary(a: Record<string, unknown>, f: Record<string, unknown>): string {
  const what = recordWords(a['ref']);
  const parts: string[] = [];
  const status = capText(f['status'], 20);
  if (status) parts.push(`Set ${what} to ${STATUS_WORDS[status] ?? status.replace(/_/g, ' ')}`);
  const assignee = capText(f['assignee'], 120);
  if (assignee) parts.push(`Assign ${what} to ${/^me$/i.test(assignee) ? 'the person who asked' : assignee}`);
  const sprint = capText(f['sprint'], 80);
  if (sprint) parts.push(/^none$/i.test(sprint) ? `Take ${what} out of its sprint` : `Move ${what} to ${/^this$/i.test(sprint) ? 'the current sprint' : /^next$/i.test(sprint) ? 'the next sprint' : `the sprint "${sprint}"`}`);
  if (typeof f['paused'] === 'boolean') parts.push(`${f['paused'] ? 'Pause' : 'Resume'} ${what}`);
  const reviewed = capText(f['reviewed'], 10);
  if (reviewed) parts.push(`${reviewed === 'reject' ? 'Reject' : 'Accept'} the result of ${what}`);
  if (f['requeued'] === true) parts.push(`Run ${what} again`);
  if (typeof f['member'] === 'boolean') parts.push(`${f['member'] ? 'Join' : 'Leave'} ${what}`);
  if (f['read'] === true) parts.push(`Mark ${what} read`);
  if (f['publish'] === true) parts.push(`Publish ${what}`);
  if (capText(f['response'], 10) && !status) parts.push(`Answer ${what}`);
  return joinClauses(parts) || `Change ${what}`;
}

export const DECIDE_VERBS: Readonly<Record<string, string>> = { approve: 'Approve', reject: 'Reject', accept: 'Accept', discard: 'Discard', deliver: 'Deliver', resolve: 'Resolve' };
/** A decision in words, the decision first: "Reject an access request" never reads as an approval. */
export function decideSummary(a: Record<string, unknown>): string {
  const what = recordWords(a['ref']);
  const decision = capText(a['decision'], 20).toLowerCase();
  const option = capText(a['option'], 120);
  // A standing grant in an access review: approve keeps it, reject revokes it.
  const grant = /^review-item:/i.test(capText(a['ref'], 120));
  const verb = grant && decision === 'approve' ? 'Keep' : grant && decision === 'reject' ? 'Revoke' : DECIDE_VERBS[decision];
  if (!verb) return `Decide on ${what}`;
  return `${verb} ${what}${option ? ` with the option "${option}"` : ''}`;
}

export const QUEUE_WORDS: Readonly<Record<string, (t: string) => string>> = {
  sweep: (t) => `Run the sweep ${t} now`,
  'bot-run': (t) => `Run the bot ${t} now`,
  pipeline: (t) => `Dry-run the runbook ${t}`,
  job: (t) => `Queue the job ${t}`,
  dispatch: (t) => `Dispatch ${t} to an agent`,
  'finding-promote': (t) => `Turn the finding ${t} into a job`,
  'finding-analyze': (t) => `Analyse the finding ${t}`,
  'change-rereview': (t) => `Review the change ${t} again`,
  'change-address': (t) => `Have an agent address the review comments on ${t}`,
  deck: (t) => `Build a status deck on ${t}`,
  summarize: (t) => `Summarise ${t}`,
  diagram: (t) => `Draw a diagram of ${t}`,
  doc: (t) => `Write a document from ${t}`,
  'assessment-run': (t) => `Score the dimensions of ${t}`,
  'draft-evidence': (t) => `Draft an evidence summary for ${t}`,
  'draft-followups': (t) => `Draft follow-ups for ${t}`,
};
/** Queued work in words, by what is queued and on what: "Build a status deck on "Payments"", never the sample sweep. */
export function queueSummary(a: Record<string, unknown>): string {
  const kind = capText(a['kind'], 40);
  const rows = Array.isArray(a['rows']) ? a['rows'].filter((n): n is number => typeof n === 'number').slice(0, 10) : [];
  const target = rows.length && a['scope'] === 'this-page' ? `${rows.length === 1 ? 'row' : 'rows'} ${rows.join(', ')} of the page in view` : recordWords(a['target']);
  const base = (QUEUE_WORDS[kind] ?? ((t: string) => `Queue work on ${t}`))(target);
  const model = kind === 'dispatch' ? capText(a['model'], 40) : '';
  const focus = kind === 'deck' ? capText(a['focus'], 120) : '';
  return `${base}${model ? ` on ${model}` : ''}${focus ? `, covering ${focus}` : ''}`;
}

/** A message in words: where it goes and its first words. */
export function messageSummary(a: Record<string, unknown>): string {
  const text = shortQuote(a['text']);
  const said = text ? `: "${text}"` : '';
  if (capText(a['thread'], 200)) return `Reply in the thread${said}`;
  const t = a['target'] && typeof a['target'] === 'object' && !Array.isArray(a['target']) ? a['target'] as Record<string, unknown> : {};
  const kind = capText(t['kind'], 10), to = capText(t['name'], 120);
  if (kind === 'dm' && to) return `Send ${to} a direct message${said}`;
  if (kind === 'team' && to) return `Post to the team ${to}${said}`;
  if (to) return `Post in #${to.replace(/^#/, '')}${said}`;
  return `Send a message${said}`;
}

/** A piece's session-relative times as offsets on the call's own timeline (CallRun.callStartedAt), never below 0. */
export function callOffsets(run: { sessionStartedAt: number; callStartedAt: number }, e: { startMs: number; endMs: number }): { startMs: number; endMs: number } {
  const shift = run.sessionStartedAt - run.callStartedAt;
  const startMs = Math.max(0, e.startMs + shift);
  return { startMs, endMs: Math.max(startMs, e.endMs + shift) };
}

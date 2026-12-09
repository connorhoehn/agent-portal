// Milo's meeting tools (ledger A-6): what it does with the meeting itself, for anyone in a Work or Social call. They run on the
// server (no browser, no card): the turn owner's Act calls `runMeetingTool` for them (turn/act.ts), and the catalogue turn policy
// offers them beside the tenant's voice catalogue (work-turn.ts `catalogueTurnPolicy`).
//
//   meeting_note            "Milo, note that we ship on the 14th": adds to the call's running list (live-notes.ts), said back briefly.
//   meeting_list_so_far     "Milo, what are the actions so far?": the running list read aloud (decisions, actions, or both).
//   meeting_catch_up        "Milo, what did I miss?": what was said before the asker arrived, sent to them PRIVATELY (notifications);
//                           the call hears only "Answered privately for <name>."
//   meeting_past_decisions  "Milo, what did we decide about the alerting rollout last week?": the asker's own past minutes searched;
//                           said aloud only when everyone in this call was in that meeting too, otherwise privately.
import type { MiloTool } from './turn/types.js';
import type { PolicyCall } from './policy.js';
import type { ServerToolRun } from './server-tools.js';
import { addNote, liveNotes, sayList, type NoteKind } from './live-notes.js';
import { assistantStore } from './store-select.js';
import { nameOf, postPrivately } from './chat.js';
import { privatelyAnswered } from './call-words.js';
import { callChatRuntime } from '../call-chat.js';
import { summaryParts } from './minutes.js';
import { ASSISTANT_NAME } from './chat-types.js';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false }) as MiloTool['parameters'];

export const MEETING_TOOLS: readonly MiloTool[] = Object.freeze([
  { name: 'meeting_note', kind: 'server', writes: true,
    description: 'Add something to this meeting\'s running list of decisions and actions, when the speaker asks you to note, record or remember it. text: what to note, in the speaker\'s words. kind: action when someone owns, will do or is assigned something ("Mia owns the rota"), decision for what the group agreed, question for an open question.',
    parameters: obj({ text: { type: 'string', maxLength: 300 }, kind: { type: 'string', enum: ['decision', 'action', 'question'] } }, ['text']) },
  { name: 'meeting_list_so_far', kind: 'server', writes: false,
    description: 'Read out this meeting\'s running list: what has been decided and the actions so far. only: "action" or "decision" when the speaker asks for just one.',
    parameters: obj({ only: { type: 'string', enum: ['action', 'decision'] } }) },
  { name: 'meeting_catch_up', kind: 'server', writes: false,
    description: 'The speaker joined late and asks what they missed: a short private catch-up of what was said before they arrived.',
    parameters: obj({}) },
  { name: 'meeting_past_decisions', kind: 'server', writes: false,
    description: 'What was decided in the speaker\'s earlier meetings about a topic ("what did we decide about X last week"). topic: the subject, a few words.',
    parameters: obj({ topic: { type: 'string', maxLength: 120 } }, ['topic']) },
]);

const NAMES = new Set(MEETING_TOOLS.map((t) => t.name));
export const isMeetingTool = (name: string): boolean => NAMES.has(name);

const said = (line: string): ServerToolRun => ({ line, retry: false });
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export async function runMeetingTool(call: PolicyCall, askedBy: string, name: string, args: unknown): Promise<ServerToolRun | null> {
  const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  if (name === 'meeting_note') {
    const text = str(a['text']);
    if (!text) return said('What should I note?');
    const kind = (['decision', 'action', 'question'] as const).includes(a['kind'] as NoteKind) ? a['kind'] as NoteKind : undefined;
    const note = await addNote(call.callId, askedBy, { text, ...(kind ? { kind } : {}) });
    const what = note.kind === 'decision' ? 'as a decision' : note.kind === 'question' ? 'as an open question' : note.ownerName ? `as an action for ${note.ownerName.split(' ')[0]}` : 'as an action';
    return said(`Noted ${what}.`);
  }
  if (name === 'meeting_list_so_far') {
    const only = a['only'] === 'action' || a['only'] === 'decision' ? a['only'] : undefined;
    return said(sayList(await liveNotes(call.callId), only));
  }
  if (name === 'meeting_catch_up') return said(await catchUp(call, askedBy));
  if (name === 'meeting_past_decisions') return said(await pastDecisions(call, askedBy, str(a['topic'])));
  return null;
}

/** Everything said before the asker's first line in this call (or all of it, if they have not spoken yet), privately. */
async function catchUp(call: PolicyCall, askedBy: string): Promise<string> {
  const store = assistantStore();
  const lines = await store.lines(call.callId, 0, 2000).catch(() => []);
  const firstOwn = lines.find((l) => l.userId === askedBy);
  const before = lines.filter((l) => l.userId && l.userId !== askedBy && (!firstOwn || l.seq < firstOwn.seq));
  const name = await nameOf(askedBy);
  if (!before.length) return `${name.split(' ')[0]}, you haven't missed anything: nothing was said before you joined.`;
  const speakers = [...new Set(before.map((l) => l.speakerName.split(' ')[0]))];
  const notes = (await liveNotes(call.callId)).filter((n) => !n.struck && (!firstOwn || ('heard' in n.source ? n.source.heard < firstOwn.seq : n.at < firstOwn.at)));
  const recent = before.slice(-3).map((l) => `${l.speakerName.split(' ')[0]}: "${l.text.slice(0, 140)}"`);
  const text = [
    `Before you joined, ${speakers.join(', ')} talked for ${Math.max(1, Math.round((before.at(-1)!.at - before[0]!.at) / 60_000))} minute(s).`,
    notes.length ? sayList(notes) : 'Nothing was decided or assigned yet.',
    `The last few lines: ${recent.join(' ')}`,
  ].join(' ');
  await postPrivately(call.callId, askedBy, { title: `${ASSISTANT_NAME}: what you missed`, text });
  return privatelyAnswered(name);
}

const DAY = 86_400_000;
const STOP = new Set(['about', 'what', 'did', 'we', 'decide', 'the', 'a', 'an', 'on', 'for', 'last', 'week', 'meeting', 'our', 'with', 'and', 'of', 'to']);

/** The asker's past minutes that mention the topic, newest first; the best one's decisions said (or sent privately). */
async function pastDecisions(call: PolicyCall, askedBy: string, topic: string): Promise<string> {
  const words = topic.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
  if (!words.length) return 'Which topic should I look up?';
  const minutes = (await assistantStore().listMinutes({ tenant: call.tenant, userId: askedBy, limit: 50 }).catch(() => []))
    .filter((m) => !m.deleted && m.callId !== call.callId);
  const score = (s: string) => words.filter((w) => s.toLowerCase().includes(w)).length;
  const hits = minutes.map((m) => {
    const decisions = m.decisions.filter((d) => score(d) > 0);
    const s = score([m.callName, m.summary, ...m.decisions, ...m.topics].join(' '));
    return { m, decisions, s: s + decisions.length * 2 };
  }).filter((h) => h.s > 0).sort((x, y) => y.s - x.s || y.m.endedAt - x.m.endedAt);
  if (!hits.length) return `I didn't find "${topic}" in the minutes of your meetings.`;
  const { m, decisions } = hits[0]!;
  const days = Math.round((Date.now() - m.endedAt) / DAY);
  const when = days <= 0 ? 'earlier today' : days === 1 ? 'yesterday' : `${days} days ago`;
  const what = decisions.length ? `you decided: ${decisions.slice(0, 3).map((d) => d.replace(/[.!]+$/, '')).join('; ')}.` : `nothing was decided about it; the summary says: ${summaryParts(m.summary).lead}`;
  const line = `In "${m.callName}" ${when}, ${what}`;
  // Aloud only when everyone in this call was in that meeting; otherwise the asker's own record goes to them alone.
  const here = (await callChatRuntime().seatedUsers(call.callId).catch(() => [])).filter((u) => u.active).map((u) => u.userId);
  if (here.every((u) => m.attendees.includes(u))) return line;
  await postPrivately(call.callId, askedBy, { title: `${ASSISTANT_NAME}: from your past minutes`, text: line });
  return privatelyAnswered(await nameOf(askedBy));
}

// The call's running list (ledger A-6, item 3): what has been decided and who will do what, kept while Milo listens and shown in
// the call's side pane. Two sources, one list:
//
//   heard   read off the stored transcript lines with the minutes writer's own rules (minutes.ts DECISION, NAMED_ACTION,
//           SELF_ACTION, LABELLED_ACTION), so the list grows by itself as people talk; an item's id is the line it came from.
//   noted   added by a person: "Milo, note that …" (the `meeting_note` tool) or the pane's Add; and every correction a person makes
//           (a new wording, a different owner, a kind changed, struck out) is kept as an override of the heard item.
//
// When Milo leaves, the minutes writer is handed the list (minutes-service.ts): a person's notes and corrections win over what the
// writer guessed. Memory only, per call, cleared with the call's record (the 30-day sweep): the transcript is the durable source.
import { randomUUID } from 'node:crypto';
import { assistantStore } from './store-select.js';
import { DECISION, LABELLED_ACTION, NAMED_ACTION, SELF_ACTION, dueOf } from './minutes.js';
import { nameOf } from './chat.js';
import { callChatRuntime } from '../call-chat.js';
import type { TranscriptLine } from './types.js';

export type NoteKind = 'decision' | 'action' | 'question';

export interface LiveNote {
  id: string;
  kind: NoteKind;
  text: string;
  ownerUserId?: string;
  ownerName?: string;
  due?: string;
  /** Where it came from: heard in the talk (the line's number), or noted by a person. */
  source: { heard: number } | { notedBy: string; notedByName: string };
  at: number;
  /** A person changed it (wording, owner, kind) or struck it out. */
  editedBy?: string;
  struck?: boolean;
  /** A heard item a person changed: the words as they were heard (the minutes drop a writer's line that says them). */
  heardText?: string;
}

interface Override { kind?: NoteKind; text?: string; ownerUserId?: string | null; ownerName?: string | null; due?: string | null; struck?: boolean; by: string }

const noted = new Map<string, LiveNote[]>();
const overrides = new Map<string, Map<string, Override>>();

const clip = (s: string, n = 300): string => s.replace(/\s+/g, ' ').trim().slice(0, n);

async function lines(callId: string): Promise<TranscriptLine[]> {
  const out: TranscriptLine[] = [];
  for (let after = 0; out.length < 20_000;) {
    const page = await assistantStore().lines(callId, after, 500).catch(() => [] as TranscriptLine[]);
    if (!page.length) break;
    out.push(...page); after = page[page.length - 1]!.seq;
  }
  return out;
}

/** What one line says for the list: a decision, an action (with its owner when it names one), or nothing. */
function heardOf(line: TranscriptLine, roster: ReadonlyArray<{ userId: string; name: string }>): Omit<LiveNote, 'id' | 'source' | 'at'> | null {
  if (!line.userId) return null; // Milo's own lines and unattributed audio are never items
  const text = clip(line.text);
  if (/\bmilo\b/i.test(text)) return null; // a request to Milo is handled by the turn, not listed
  if (DECISION.test(text)) return { kind: 'decision', text: clip(text.replace(/^\s*decision:\s*/i, '')) };
  const due = dueOf(text) ?? undefined;
  const labelled = LABELLED_ACTION.exec(text);
  if (labelled) return { kind: 'action', text: clip(labelled[1]!), ...(due ? { due } : {}) };
  const named = NAMED_ACTION.exec(text);
  if (named) {
    const first = named[1]!.split(/\s+/)[0]!.toLowerCase();
    const owner = roster.find((r) => r.name.toLowerCase().split(/\s+/)[0] === first);
    if (owner) return { kind: 'action', text: clip(named[2]!), ownerUserId: owner.userId, ownerName: owner.name, ...(due ? { due } : {}) };
  }
  const self = SELF_ACTION.exec(text);
  if (self) {
    const owner = roster.find((r) => r.userId === line.userId);
    return { kind: 'action', text: clip(self[1]!), ...(owner ? { ownerUserId: owner.userId, ownerName: owner.name } : {}), ...(due ? { due } : {}) };
  }
  return null;
}

/** The running list as it stands: heard items with their corrections, then people's notes, oldest first. Struck items included. */
export async function liveNotes(callId: string): Promise<LiveNote[]> {
  const all = await lines(callId);
  const ids = [...new Set(all.flatMap((l) => (l.userId ? [l.userId] : [])))];
  const roster = await Promise.all(ids.map(async (userId) => ({ userId, name: await nameOf(userId) })));
  const fixes = overrides.get(callId);
  const heard: LiveNote[] = [];
  for (const line of all) {
    const h = heardOf(line, roster);
    if (!h) continue;
    const id = `line-${line.seq}`;
    const o = fixes?.get(id);
    const item: LiveNote = { id, ...h, source: { heard: line.seq }, at: line.at };
    if (o) applyOverride(item, o);
    heard.push(item);
  }
  const mine = (noted.get(callId) ?? []).map((n) => { const o = fixes?.get(n.id); const copy = { ...n }; if (o) applyOverride(copy, o); return copy; });
  return [...heard, ...mine].sort((a, b) => a.at - b.at);
}

function applyOverride(item: LiveNote, o: Override): void {
  if ('heard' in item.source) item.heardText = item.text;
  if (o.kind) item.kind = o.kind;
  if (o.text) item.text = o.text;
  if (o.ownerUserId !== undefined) { if (o.ownerUserId) { item.ownerUserId = o.ownerUserId; item.ownerName = o.ownerName ?? undefined; } else { delete item.ownerUserId; delete item.ownerName; } }
  if (o.due !== undefined) { if (o.due) item.due = o.due; else delete item.due; }
  if (o.struck !== undefined) item.struck = o.struck;
  item.editedBy = o.by;
}

/** A person adds an item ("Milo, note that …", or the pane's Add). The kind is read from the words when not given. */
export async function addNote(callId: string, by: string, input: { text: string; kind?: NoteKind; ownerUserId?: string; due?: string }, at = Date.now()): Promise<LiveNote> {
  const text = clip(input.text.replace(/^(?:that|to)\s+/i, ''));
  const kind: NoteKind = input.kind ?? (/\?\s*$/.test(text) ? 'question' : /\b(will|owns|takes|is on|to do|action|needs? to|should|by (?:mon|tue|wed|thu|fri|tomorrow|next))\b/i.test(text) ? 'action' : 'decision');
  let ownerUserId = input.ownerUserId; let ownerName: string | undefined;
  if (!ownerUserId && kind === 'action') {
    // "Nora will …", "Mia owns …": a first name leading the words names the owner (any of the call's people, invited or since
    // seated); otherwise it is nobody's until someone says whose.
    const lead = /^([A-Z][\p{L}'’.-]*)\b/u.exec(text)?.[1]?.toLowerCase();
    if (lead) {
      const record = await assistantStore().get(callId).catch(() => null);
      const seated = [...new Set([...(record?.attendees ?? []), ...(await callChatRuntime().seatedUsers(callId).catch(() => [])).map((u) => u.userId)])];
      const roster = await Promise.all(seated.map(async (u) => ({ userId: u, name: await nameOf(u) })));
      ownerUserId = roster.find((r) => r.name.toLowerCase().split(/\s+/)[0] === lead)?.userId;
    }
  }
  if (ownerUserId) ownerName = await nameOf(ownerUserId);
  const due = input.due ?? dueOf(text) ?? undefined;
  const note: LiveNote = { id: `note-${randomUUID().slice(0, 8)}`, kind, text, ...(ownerUserId ? { ownerUserId, ownerName } : {}), ...(due ? { due } : {}),
    source: { notedBy: by, notedByName: await nameOf(by) }, at };
  const list = noted.get(callId) ?? [];
  list.push(note); noted.set(callId, list);
  return note;
}

/** A person corrects an item (heard or noted): its words, kind, owner or due date, or strikes it out (or back in). */
export async function correctNote(callId: string, id: string, by: string, change: { text?: string; kind?: NoteKind; ownerUserId?: string | null; due?: string | null; struck?: boolean }): Promise<LiveNote | null> {
  const exists = (await liveNotes(callId)).some((n) => n.id === id);
  if (!exists) return null;
  const fixes = overrides.get(callId) ?? new Map<string, Override>();
  const prev = fixes.get(id) ?? { by };
  const next: Override = { ...prev, by };
  if (change.text !== undefined) next.text = clip(change.text);
  if (change.kind !== undefined) next.kind = change.kind;
  if (change.ownerUserId !== undefined) { next.ownerUserId = change.ownerUserId; next.ownerName = change.ownerUserId ? await nameOf(change.ownerUserId) : null; }
  if (change.due !== undefined) next.due = change.due;
  if (change.struck !== undefined) next.struck = change.struck;
  fixes.set(id, next); overrides.set(callId, fixes);
  return (await liveNotes(callId)).find((n) => n.id === id) ?? null;
}

/** The list as the minutes take it: only what stands (not struck). */
export async function standingNotes(callId: string): Promise<LiveNote[]> { return (await liveNotes(callId)).filter((n) => !n.struck); }

/** The struck items' words (the minutes drop a writer's line that says the same). */
export async function struckNotes(callId: string): Promise<string[]> { return (await liveNotes(callId)).filter((n) => n.struck).map((n) => n.text); }

/** "Two decisions: … Actions: Nora will …" — the list read aloud in a few sentences (the `meeting_actions_so_far` tool). */
export function sayList(notes: readonly LiveNote[], only?: NoteKind): string {
  const pick = (k: NoteKind) => notes.filter((n) => n.kind === k && !n.struck);
  const actions = pick('action'); const decisions = pick('decision');
  const act = actions.length
    ? `${actions.length === 1 ? 'One action' : `${actions.length} actions`} so far: ${actions.slice(0, 5).map((a) => `${a.ownerName ? `${a.ownerName.split(' ')[0]} will ` : ''}${a.text}${a.due && !a.text.toLowerCase().includes(a.due.toLowerCase()) ? ` by ${a.due}` : ''}`).join('; ')}.`
    : 'No actions so far.';
  const dec = decisions.length
    ? `${decisions.length === 1 ? 'One decision' : `${decisions.length} decisions`}: ${decisions.slice(0, 4).map((d) => d.text.replace(/[.!]+$/, '')).join('; ')}.`
    : 'Nothing decided yet.';
  if (only === 'action') return act;
  if (only === 'decision') return dec;
  return `${dec} ${act}`;
}

/** Tests and the record's deletion: forget a call's list. */
export function forgetNotes(callId: string): void { noted.delete(callId); overrides.delete(callId); }

// Milo's interview tool `board_write` (row C-8, the turn owner's only): an interviewer asks Milo to put something on the
// whiteboard ("Milo, write 'cache the timeline' on the board"), and Milo adds it as one sticky note to the right of everything
// drawn, as its own seat on the board's document (pad/milo-doc.ts; board/authority.ts admits that seat). The words are the
// interviewer's, as Decide passed them on; before anything is written they get the probe's check (probe.ts `leaksKey`): a run of
// the answer key's words (the reference design's labels, the design answers, the red flags, the reference solution) that the
// candidate has not already seen is refused, so Milo never puts the answer key on the shared board.
import * as Y from 'yjs';
import { randomBytes } from 'node:crypto';
import type { ServerToolDef } from '../../meeting-assistant/server-tools.js';
import type { SaidSource } from '../speak/store.js';
import { card } from '../board/templates.js';
import { deps, interviewersMayAsk, type MiloInterview } from './deps.js';
import { boardLabels, leaksKey } from './probe.js';

export const BOARD_NOTE_MAX = 200;
/** Milo's note colour: a pale violet, Milo's caret colour on the pad. */
export const MILO_NOTE_FILL = '#e5dbff';
export const BOARD_NOTE_ADDED = 'I put that on the board, to the right of the design.';
export const BOARD_NOTE_EMPTY = 'Tell me what to write on the board.';
export const BOARD_NOTE_REFUSED = "I can't put that on the board.";
export const BOARD_FAILED = "Milo couldn't change the board this time.";

type El = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The board's live elements, read from the document the way the Excalidraw binding keeps them (`excalidraw` > `elements`). */
export function liveElements(doc: Y.Doc): El[] {
  const elements = doc.getMap('excalidraw').get('elements');
  if (!(elements instanceof Y.Map)) return [];
  const out: El[] = [];
  elements.forEach((m) => { if (m instanceof Y.Map) { const e = m.toJSON() as El; if (e['isDeleted'] !== true) out.push(e); } });
  return out;
}

/** A fractional index after every one on the board (an index with a digit appended sorts after it and before its successor). */
export function indexAfter(elements: readonly El[]): string {
  const max = elements.map((e) => e['index']).filter((i): i is string => typeof i === 'string' && /^[A-Za-z0-9]+$/.test(i)).sort().at(-1);
  return max ? `${max}V` : 'a0';
}

/** The note's elements, placed to the right of what is drawn and level with its top. */
export function noteElements(existing: readonly El[], text: string, id: string): El[] {
  const right = existing.length ? Math.max(...existing.map((e) => num(e['x']) + num(e['width']))) : 0;
  const top = existing.length ? Math.min(...existing.map((e) => num(e['y']))) : 0;
  const els = card(id, right + 60, top, 240, 120, text, { fill: MILO_NOTE_FILL });
  const first = indexAfter(existing);
  return els.map((e, n) => ({ ...e, index: n === 0 ? first : `${first}${'V'.repeat(n)}` }));
}

export const BOARD_WRITE: ServerToolDef<MiloInterview, SaidSource> = {
  name: 'board_write',
  description: 'Put a short note on the whiteboard, when an interviewer asks Milo to write, add or put something on the board. text: the words to write, as they said them.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string', maxLength: BOARD_NOTE_MAX, description: 'The words to write on the board.' } },
    required: ['text'], additionalProperties: false,
  },
  says: 'Adds the interviewer\'s words to the whiteboard as one sticky note from Milo; never the answer key.',
  mapsTo: 'server: lib/interviews/milo-tools board_write (the turn owner only)',
  writes: true,
  spend: null,
  offered: () => false,
  mayAsk: (interview, askedBy) => interviewersMayAsk(interview, askedBy, 'board'),
  run: async (interview, _askedBy, args) => {
    const d = deps();
    const raw = (args as { text?: unknown } | null)?.text;
    const text = (typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '').slice(0, BOARD_NOTE_MAX);
    if (!text) return { line: BOARD_NOTE_EMPTY, kind: 'refusal' };
    const [key, questions] = await Promise.all([d.answerKey(interview).catch(() => null), d.questions(interview).catch(() => [])]);
    // The key unread, nothing can be checked against it: nothing is written.
    if (key === null) return { line: BOARD_NOTE_REFUSED, kind: 'refusal' };
    const visible = questions.flatMap((q) => [q.prompt, ...q.followUps, ...(q.clarifying ?? [])]);
    let leaked = false;
    const out = await d.editBoard(interview.id, (doc) => {
      const existing = liveElements(doc);
      if (leaksKey(text, key, [...visible, ...boardLabels(existing)])) { leaked = true; return false; }
      let elements = doc.getMap('excalidraw').get('elements');
      if (!(elements instanceof Y.Map)) { elements = new Y.Map(); doc.getMap('excalidraw').set('elements', elements); }
      for (const el of noteElements(existing, text, `milo-${randomBytes(6).toString('hex')}`)) {
        const m = new Y.Map<unknown>();
        for (const [k, v] of Object.entries(el)) m.set(k, v);
        (elements as Y.Map<unknown>).set(String(el['id']), m);
      }
      return true;
    }).catch(() => ({ ok: false as const, code: 'unavailable' as const }));
    if (leaked) return { line: BOARD_NOTE_REFUSED, kind: 'refusal' };
    return out.ok ? { line: BOARD_NOTE_ADDED, kind: 'board' } : { line: BOARD_FAILED, kind: 'refusal' };
  },
};

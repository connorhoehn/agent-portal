// Milo's spend source ids, written and read in one place (review 2, M1). A call's envelope is three kinds of hold:
//
//   ma:<callId>            the invite's hold
//   ma:<callId>:x<n>       the n-th extension
//   ma:<callId>:join<n>    the n-th hold for people who joined after the invite
//
// and its other ids are a turn's own hold (`:turn:<key>`), its meter rows (`:transcribe|speech|decide:<key>`) and the older ids the
// interviews door still reads (`:tokens`, `:x<n>:tokens`, `:minutes…`, `:watch:<n>`). The Work spend code writes them with these
// functions; the Work and interviews spend code both read them with `parseMeetingSourceId`, so a new kind of hold is known to both.
// A top-up suffix (`#topup-<n>`) is the caller's to strip.

export type EnvelopePart = { kind: 'invite' } | { kind: 'extension'; n: number } | { kind: 'join'; n: number };

export type MeetingSourceKind = EnvelopePart['kind'] | 'turn' | 'meter' | 'legacy';

export interface ParsedMeetingSourceId { callId: string; kind: MeetingSourceKind; n?: number }

export const envelopeBase = (callId: string): string => `ma:${callId}`;

export function envelopeSourceId(callId: string, part: EnvelopePart): string {
  if (part.kind === 'extension') return `${envelopeBase(callId)}:x${part.n}`;
  if (part.kind === 'join') return `${envelopeBase(callId)}:join${part.n}`;
  return envelopeBase(callId);
}

/** The prefixes of the envelope's holds besides the invite's (an extension's, a late joiner's). */
export const envelopePrefixes = (callId: string): string[] => [`${envelopeBase(callId)}:x`, `${envelopeBase(callId)}:join`];

// The call id is the shortest one that leaves a known tail (call ids may hold a colon, `stand-in:<id>`).
const MEETING_ID = /^ma:(.+?)(?::x(\d+)(:tokens)?|:join(\d+)|(:turn:.+)|(:(?:transcribe|speech|decide):[A-Za-z0-9]+)|(:minutes(?::\d+:\d+)?|:watch:\d+|:tokens))?$/;

/** What a Milo source id names: its call and kind (an envelope hold's number too); null for any other id. */
export function parseMeetingSourceId(sourceId: string): ParsedMeetingSourceId | null {
  const m = MEETING_ID.exec(sourceId);
  if (!m) return null;
  const callId = m[1]!;
  if (m[2] !== undefined) return m[3] ? { callId, kind: 'legacy' } : { callId, kind: 'extension', n: Number(m[2]) };
  if (m[4] !== undefined) return { callId, kind: 'join', n: Number(m[4]) };
  if (m[5] !== undefined) return { callId, kind: 'turn' };
  if (m[6] !== undefined) return { callId, kind: 'meter' };
  if (m[7] !== undefined) return { callId, kind: 'legacy' };
  return { callId, kind: 'invite' };
}

/** Is this one of the call's envelope holds (invite, extension, late joiners)? */
export function isEnvelopeSourceId(sourceId: string, callId?: string): boolean {
  const p = parseMeetingSourceId(sourceId);
  return !!p && (p.kind === 'invite' || p.kind === 'extension' || p.kind === 'join') && (callId === undefined || p.callId === callId);
}

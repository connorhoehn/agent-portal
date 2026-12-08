// The mock world's listening side (ledger M-7): the turn owner hears the lines the dev injector delivers
// (POST /api/dev/calls/:callId/transcript-lines) instead of per-person audio through the provider's transcriber. No audio, no network.
// Picked only by orchestrator.ts `mockHandsfree` (`mockTranscriptEnabled() && !liveForced()`), never in production.
//
// Each injected line from a person the record lets be heard is one finished sentence: its words, the name event when `findAddress`
// finds Milo addressed, then the sentence, all at the session's now. It emits no `line`: the intake subscribes to the same source and
// stores the line itself, so a stored line is never written twice.
import { findAddress } from '../name.js';
import type { RawLine } from '../types.js';
import type { TranscriptSource } from '../transcript-source.js';
import type { HandsfreeClock, ListeningEvents, ListeningSide } from './listening-types.js';

export interface ScriptedListeningInput {
  callId: string;
  clock: HandsfreeClock;
  /** The mock caption source the injector writes to. */
  source: TranscriptSource;
  /** May this person be heard now (the record's acknowledgement)? Lines of anyone else are dropped. */
  consented(userId: string): Promise<boolean>;
}

export function createScriptedListeningSide(input: ScriptedListeningInput): ListeningSide {
  const listeners = new Map<keyof ListeningEvents, Set<(e: never) => void>>();
  const emit = <K extends keyof ListeningEvents>(type: K, e: ListeningEvents[K]): void => {
    for (const fn of listeners.get(type) ?? []) { try { (fn as (e: ListeningEvents[K]) => void)(e); } catch { /* a listener never stops the side */ } }
  };
  let closed = false;
  let n = 0;
  const lanes = new Set<string>();
  const heard = async (_callId: string, raw: RawLine): Promise<void> => {
    const userId = raw.userId;
    const text = raw.text.replace(/\s+/g, ' ').trim();
    if (closed || !userId || !text) return;
    if (!(await input.consented(userId).catch(() => false)) || closed) return;
    if (!lanes.has(userId)) { lanes.add(userId); emit('lane', { userId, state: 'up' }); }
    const sentenceId = String(++n);
    const now = input.clock.nowMs();
    emit('words', { userId, sentenceId, delta: text, atMs: now });
    const named = findAddress(text) !== null;
    if (named) emit('name', { userId, sentenceStartMs: now, nameEndMs: now, textSoFar: text, sentenceId });
    emit('sentence', { userId, sentenceId, text, startMs: now, endMs: now, named });
  };
  const off = input.source.subscribe(input.callId, heard);
  return {
    placed: () => undefined,
    open: async (userId) => { if (!closed && !lanes.has(userId)) { lanes.add(userId); emit('lane', { userId, state: 'up' }); } },
    closeLane: (userId) => { if (lanes.delete(userId)) emit('lane', { userId, state: 'down', reason: 'left' }); },
    preRoll: () => [],
    tick: () => undefined,
    on(type, fn) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn as (e: never) => void);
      listeners.set(type, set);
      return () => { set.delete(fn as (e: never) => void); };
    },
    close: async () => { if (closed) return; closed = true; off(); listeners.clear(); },
  };
}

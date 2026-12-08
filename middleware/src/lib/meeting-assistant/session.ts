// The session slot of a call's run (docs/meeting-assistant-design.md, decisions 1, 3, 11, 12). Every call is heard and answered
// by the turn owner (turn/turn-owner.ts), which opens no speech-to-speech session: the slot holds an `OwnerSession`
// (turn/owner-session.ts) so the call's lifecycle (open, replace, close, usage) works unchanged. This is only what that slot needs.

/** The most text one context block passes to a model (a longer one is cut; a caller fencing data sizes it to fit). */
export const MAX_SESSION_CONTEXT_CHARS = 2000;

export interface SessionEvents {
  closed: { reason: string };
}

/** What is kept of a provider `error` event: short identifier-like codes only, null when absent or not shaped like one. */
export interface ProviderErrorInfo { code: string | null; param: string | null; type: string | null }
export type SessionEventName = keyof SessionEvents;
export type SessionListener<K extends SessionEventName> = (event: SessionEvents[K]) => void;

/** How a held line is sent (`answersTurn`: it answers the turn being heard, so it does not wait behind it). */
export interface SayOptions { answersTurn?: boolean }

export interface LiveMeetingSession {
  readonly kind: 'openai' | 'scripted';
  /** The room mix's audio; the turn owner hears per person, so its session drops it. */
  appendAudio(pcm24kMono: Buffer): void;
  /** Ends the session, resolving once `closed` has been emitted. Idempotent. */
  close(): Promise<void>;
  on<K extends SessionEventName>(type: K, listener: SessionListener<K>): () => void;
}

/** The tiny typed emitter both sessions use. A listener that throws never stops the others. */
export class SessionEmitter {
  private readonly listeners = new Map<string, Set<(e: never) => void>>();

  on<K extends SessionEventName>(type: K, listener: SessionListener<K>): () => void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener as (e: never) => void);
    this.listeners.set(type, set);
    return () => { set.delete(listener as (e: never) => void); };
  }

  protected emit<K extends SessionEventName>(type: K, event: SessionEvents[K]): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) {
      try { (l as SessionListener<K>)(event); } catch (e) { console.warn(`[meeting-assistant] session listener for ${type} threw`, (e as Error).message); }
    }
  }
}

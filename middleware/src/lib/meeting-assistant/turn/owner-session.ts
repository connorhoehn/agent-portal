// The session slot of a call the turn owner runs (turn-owner.ts). The turn owner hears through the per-person listening side and
// speaks through its own mouth (speak.ts), so it needs no speech-to-speech session: this stands in the run's session slot so the
// call's lifecycle (start, replace, close, usage) works unchanged, and opens nothing with any provider, so nothing is kept alive
// or billed. It hears nothing, says nothing, and closes only when asked.
import { SessionEmitter, type LiveMeetingSession, type SessionStartInput } from '../session.js';

export class OwnerSession extends SessionEmitter implements LiveMeetingSession {
  /** No provider: the orchestrator treats it as it treats the scripted session (no delegation or idle-provider watching). */
  readonly kind = 'scripted' as const;
  readonly acceptsText = false;
  private closed = false;

  start(_input: SessionStartInput): Promise<void> { return Promise.resolve(); }
  appendAudio(_pcm: Buffer): void { /* nothing hears the room mix */ }
  sendText(_userId: string, _text: string): void { throw new Error('the turn owner takes no typed requests through a session'); }
  answerToolCall(_callId: string, _output: string): boolean { return false; }
  appendContext(_text: string): boolean { return false; }
  pendingInputText(): string { return ''; }

  close(): Promise<void> {
    if (!this.closed) { this.closed = true; this.emit('closed', { reason: 'closed' }); }
    return Promise.resolve();
  }
}

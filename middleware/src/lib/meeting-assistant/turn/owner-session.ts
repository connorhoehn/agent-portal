// The session slot of a call the turn owner runs (turn-owner.ts). The turn owner hears through the per-person listening side and
// speaks through its own mouth (speak.ts), so it needs no speech-to-speech session: this stands in the run's session slot so the
// call's lifecycle (start, replace, close, usage) works unchanged, and opens nothing with any provider, so nothing is kept alive
// or billed. It hears nothing, says nothing, and closes only when asked.
import { SessionEmitter, type LiveMeetingSession } from '../session.js';

export class OwnerSession extends SessionEmitter implements LiveMeetingSession {
  /** No provider: the run settles it as a session with no provider figures. */
  readonly kind = 'scripted' as const;
  private closed = false;

  appendAudio(_pcm: Buffer): void { /* nothing hears the room mix */ }

  close(): Promise<void> {
    if (!this.closed) { this.closed = true; this.emit('closed', { reason: 'closed' }); }
    return Promise.resolve();
  }
}

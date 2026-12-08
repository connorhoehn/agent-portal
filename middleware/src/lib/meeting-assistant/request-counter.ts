// The request counter (docs/meeting-assistant-design.md, decision 4). Pure state machine: attributed caption lines go in,
// request / cancel / command events come out, and the call's request cap counts the requests. No I/O, no timers; time is
// the injected `clock`, and `tick()` is how a quiet speaker's request gets closed. The name rules are name.ts.
//
// What the rules are for. The captions service cuts a window after 3 s of audio or 0.6 s of
// silence, so one spoken request arrives as several captions, sometimes with a word cut in half and
// with junk slivers ("Thank you.") between. The detector rebuilds the request for ONE speaker.
//
//
//   Stitching. The same speaker's following captions join the request. It closes when the speaker has been
//     quiet for 1.5 s since their last caption arrived; the wait stretches to 4 s when that caption looks
//     cut off (no closing . ? ! or a dangling word like "and") or the request has under three words so far
//     (a bare "Milo, please."). Hard caps: 12 captions or 60 s per request. A request the call's family knows
//     whole by its words ("Milo, introduce yourself") closes at once, also on the line that completes it ("...Milo" then
//     ", introduce yourself": the live transcript cuts at a pause after the name).
//   Other speakers' captions never join; each speaker has at most one open request.
//   Half-cut words. A caption ending in `pr-` followed by one starting with lowercase `iya` is joined: "priya".
//   Slivers. A caption of at most two words that is exactly a known Whisper filler is not stitched and
//     never becomes a request; the intake still stores it in the transcript.
//   Cancel. "Milo, never mind / cancel / stop" from the asker, while their request is open, cancels it.
//   Commands. "Milo, stop listening" / "Milo, pause" -> pause; "Milo, leave" -> dismiss; any speaker
//     (decision 8: anyone in the call can pause or dismiss).
import { findAddress, isFillerSliver, looksCut, parseCommand } from './name.js';
import type { TranscriptLine } from './types.js';


export interface RequestEvent {
  type: 'request';
  callId: string;
  askedBy: string;
  text: string;
  /** Transcript line numbers that make up the request, in order. */
  lines: number[];
  startedAt: number;
  endedAt: number;
}
export interface CancelEvent {
  type: 'cancel';
  callId: string;
  askedBy: string;
  lines: number[];
  /** `cancelled`: the asker took it back. `empty`: they said the name and nothing followed. */
  reason: 'cancelled' | 'empty';
}
export interface CommandEvent {
  type: 'command';
  callId: string;
  command: 'pause' | 'dismiss';
  by: string;
  line: number;
}
export type DetectorEvent = RequestEvent | CancelEvent | CommandEvent;

export const DETECTOR_LIMITS = {
  quietMs: 1500,
  cutWaitMs: 4000,
  maxCaptions: 12,
  maxMs: 60_000,
  /** Under this many words the request is still an opener and waits the long time. */
  openerWords: 3,
} as const;

/**
 * How a transcript may write the assistant's name, keyed by the name (`ASSISTANT_NAME`, lower case): the spellings a speech-to-text
 * service produces for it, and the words that, straight after it with only a space between, make it part of another name or a
 * common noun rather than an address. A rename adds one entry here; a name without an entry is matched as written, with no exceptions.
 */
const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);

interface Open {
  askedBy: string;
  parts: string[];
  lines: number[];
  startedAt: number;
  endedAt: number;
  startedClock: number;
  lastClock: number;
  lastLooksCut: boolean;
  captions: number;
}

/** Join a half-cut word across a caption boundary: "...assign it to pr-" + "iya". */
export function appendText(parts: string[], text: string): void {
  const last = parts[parts.length - 1];
  if (last !== undefined && /[A-Za-z]-$/.test(last) && /^[a-z]/.test(text)) parts[parts.length - 1] = last.slice(0, -1) + text;
  else parts.push(text);
}

export class RequestDetector {
  private readonly open = new Map<string, Open>();
  constructor(private readonly callId: string, private readonly clock: () => number = Date.now) {}

  /** The speaker's open request, if any (for tests and the intake's counters). */
  hasOpen(userId: string): boolean { return this.open.has(userId); }

  /**
   * `whole`: the words after the name on this line, or the speaker's open request with this line stitched on (`stitched`), are a
   * request the call's family knows whole (a fixed phrase, intake.ts `onWholeRequest`), so it closes now, however few words it has.
   * `turnEnded`: the provider itself ended the speaker's turn with this line (it began answering or handed the request on), so a
   * request with enough words closes now instead of waiting out `cutWaitMs`. The Live API puts a sentence's closing punctuation at
   * the START of the next delta, so a finished request ("Milo, how much time is left") looks cut by its text alone.
   */
  push(line: TranscriptLine, opts: { turnEnded?: boolean; whole?: boolean } = {}): DetectorEvent[] {
    const events = this.expire();
    // A piece nobody's audio was voiced for has no speaker to ask anything: it is stored but never a request or a command.
    const userId = line.userId;
    if (userId === null) return events;
    const now = this.clock();
    const text = line.text.trim();
    if (!text) return events;
    const sliver = isFillerSliver(text);

    const hit = sliver ? null : findAddress(text);
    if (hit) {
      const command = parseCommand(hit.rest);
      if (command === 'pause' || command === 'dismiss') {
        events.push({ type: 'command', callId: this.callId, command, by: userId, line: line.seq });
        return events;
      }
      if (command === 'cancel') {
        const o = this.open.get(userId);
        if (o) {
          this.open.delete(userId);
          events.push({ type: 'cancel', callId: this.callId, askedBy: userId, lines: [...o.lines, line.seq], reason: 'cancelled' });
        }
        return events;
      }
      // A fresh mention closes the same speaker's earlier request first.
      const previous = this.open.get(userId);
      if (previous) events.push(...this.close(previous));
      const o: Open = { askedBy: userId, parts: [], lines: [line.seq], startedAt: line.at, endedAt: line.at,
        startedClock: now, lastClock: now, lastLooksCut: true, captions: 1 };
      if (hit.rest) { appendText(o.parts, hit.rest); o.lastLooksCut = looksCut(hit.rest); }
      this.open.set(userId, o);
      // Words the call's family knows as a whole request (`whole`, judged on this line's words after the name) need no more.
      if (opts.whole === true && hit.rest) { events.push(...this.close(o)); return events; }
      return this.capped(o, events, now, opts.turnEnded === true);
    }

    const o = this.open.get(userId);
    if (!o || sliver) return events;
    appendText(o.parts, text);
    o.lines.push(line.seq);
    o.endedAt = line.at;
    o.lastClock = now;
    o.lastLooksCut = looksCut(text);
    o.captions += 1;
    // The request so far is one the call's family knows whole: no more words are coming for it.
    if (opts.whole === true) { events.push(...this.close(o)); return events; }
    return this.capped(o, events, now, opts.turnEnded === true);
  }

  /**
   * The speaker's open request as it reads with `text` stitched on (their next line, with no fresh mention of the name), for the
   * intake to judge whole; null when there is nothing to stitch it to.
   */
  stitched(userId: string | null, text: string): string | null {
    const o = userId === null ? undefined : this.open.get(userId);
    const t = text.trim();
    if (!o || !t || isFillerSliver(t) || findAddress(t)) return null;
    const parts = [...o.parts];
    appendText(parts, t);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  /** Close every request whose quiet time or cap has passed on the clock. */
  tick(): DetectorEvent[] { return this.expire(); }

  private deadline(o: Open): number {
    const text = o.parts.join(' ');
    const wait = o.lastLooksCut || words(text).length < DETECTOR_LIMITS.openerWords ? DETECTOR_LIMITS.cutWaitMs : DETECTOR_LIMITS.quietMs;
    return Math.min(o.lastClock + wait, o.startedClock + DETECTOR_LIMITS.maxMs);
  }
  private capped(o: Open, events: DetectorEvent[], now: number, turnEnded = false): DetectorEvent[] {
    const complete = turnEnded && words(o.parts.join(' ')).length >= DETECTOR_LIMITS.openerWords;
    if (complete || o.captions >= DETECTOR_LIMITS.maxCaptions || now - o.startedClock >= DETECTOR_LIMITS.maxMs) events.push(...this.close(o));
    return events;
  }
  private expire(): DetectorEvent[] {
    const now = this.clock();
    const events: DetectorEvent[] = [];
    for (const o of [...this.open.values()]) if (now >= this.deadline(o)) events.push(...this.close(o));
    return events;
  }
  private close(o: Open): DetectorEvent[] {
    this.open.delete(o.askedBy);
    const text = o.parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return [{ type: 'cancel', callId: this.callId, askedBy: o.askedBy, lines: o.lines, reason: 'empty' }];
    return [{ type: 'request', callId: this.callId, askedBy: o.askedBy, text, lines: o.lines, startedAt: o.startedAt, endedAt: o.endedAt }];
  }
}

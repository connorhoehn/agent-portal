// Who was voiced, and when: per participant, the intervals in which that participant's own audio carried voice (frames over a slowly
// moving noise floor), on one timeline. The deaf watch (orchestrator.ts `checkHearing`) reads how much voice reached Milo.
// Pure: no I/O, no clock.

export interface VoicedInterval {
  userId: string; startMs: number; endMs: number;
  /** Mean RMS (16-bit magnitude) of the voiced frames in the interval. Absent means unknown, and counts as equal for everyone. */
  level?: number;
  /** Total length of the voiced frames, the weight behind `level` while the interval is still growing. */
  voicedMs?: number;
  /** Mean of the participant's own noise floor while the interval ran; the level is judged against it. Absent means unknown. */
  noiseFloor?: number;
}
export const TIMELINE_RETAIN_MS = 10 * 60_000;

export interface TimelineOptions {
  /** Absolute minimum 16-bit sample magnitude (0..32768) an RMS must reach for a frame to count as voiced. */
  rmsThreshold?: number;
  /** A frame must also be this many times above the participant's own noise floor. */
  floorRatio?: number;
  /** Pauses up to this long inside one person's speech do not split the interval. */
  hangoverMs?: number;
  retainMs?: number;
  /** Analysis frame length. */
  frameMs?: number;
}

interface PerUser { closed: VoicedInterval[]; open: VoicedInterval | null; floor: number }

/** Noise floor start, bounds and how fast it moves: down quickly (pauses between words reveal the true floor), up slowly. */
const FLOOR_START = 100, FLOOR_MAX = 2000, FLOOR_UP_TAU_MS = 10_000, FLOOR_DOWN_TAU_MS = 1000;

/** Attach the level fields as non-enumerable properties, so interval objects still compare and print as {userId, startMs, endMs}. */
function measured(iv: VoicedInterval, level: number, voicedMs: number, noiseFloor: number): VoicedInterval {
  Object.defineProperty(iv, 'noiseFloor', { value: noiseFloor, writable: true, enumerable: false, configurable: true });
  Object.defineProperty(iv, 'level', { value: level, writable: true, enumerable: false, configurable: true });
  Object.defineProperty(iv, 'voicedMs', { value: voicedMs, writable: true, enumerable: false, configurable: true });
  return iv;
}

/** Maintains each participant's voiced intervals from their own PCM, trimmed to the last `retainMs`. */
export class VoicedTimeline {
  private readonly users = new Map<string, PerUser>();
  private latestMs = 0;
  private readonly rmsThreshold: number;
  private readonly floorRatio: number;
  private readonly hangoverMs: number;
  private readonly retainMs: number;
  private readonly frameMs: number;

  constructor(opts: TimelineOptions = {}) {
    this.rmsThreshold = opts.rmsThreshold ?? 500;
    this.floorRatio = opts.floorRatio ?? 1.8;
    this.hangoverMs = opts.hangoverMs ?? 300;
    this.retainMs = opts.retainMs ?? TIMELINE_RETAIN_MS;
    this.frameMs = opts.frameMs ?? 20;
  }

  /**
   * One chunk of `userId`'s own audio: 16-bit little-endian mono PCM at `sampleRate`, whose first sample is at
   * `atMs` on the timeline. Frames at or above the RMS threshold are voiced; voiced frames closer together than the
   * hangover form one interval.
   */
  feed(userId: string, pcm: Buffer, sampleRate: number, atMs: number): void {
    if (!userId || !Number.isFinite(sampleRate) || sampleRate < 8000 || !Number.isFinite(atMs)) return;
    const frame = Math.max(1, Math.round((sampleRate * this.frameMs) / 1000));
    const samples = Math.floor(pcm.length / 2);
    const u = this.users.get(userId) ?? { closed: [], open: null, floor: FLOOR_START };
    this.users.set(userId, u);
    for (let at = 0; at < samples; at += frame) {
      const n = Math.min(frame, samples - at);
      let sum = 0;
      for (let i = 0; i < n; i += 1) { const v = pcm.readInt16LE((at + i) * 2); sum += v * v; }
      const t0 = atMs + (at / sampleRate) * 1000, t1 = atMs + ((at + n) / sampleRate) * 1000;
      this.latestMs = Math.max(this.latestMs, t1);
      const rms = Math.sqrt(sum / n), dt = t1 - t0;
      const floorNow = u.floor;
      const voiced = rms >= Math.max(this.rmsThreshold, u.floor * this.floorRatio);
      const tau = rms < u.floor ? FLOOR_DOWN_TAU_MS : FLOOR_UP_TAU_MS;
      u.floor = Math.min(FLOOR_MAX, Math.max(FLOOR_START, u.floor + (rms - u.floor) * (1 - Math.exp(-dt / tau))));
      if (!voiced) continue;
      if (u.open && t0 - u.open.endMs <= this.hangoverMs) {
        u.open.endMs = t1;
        const was = u.open.voicedMs ?? 0, all = was + dt;
        u.open.level = ((u.open.level ?? rms) * was + rms * dt) / all; u.open.voicedMs = all;
        u.open.noiseFloor = ((u.open.noiseFloor ?? floorNow) * was + floorNow * dt) / all;
      } else { if (u.open) u.closed.push(u.open); u.open = measured({ userId, startMs: t0, endMs: t1 }, rms, dt, floorNow); }
    }
    this.trim();
  }

  /** Everyone's intervals (the open ones included), oldest first. */
  intervals(): VoicedInterval[] {
    const out: VoicedInterval[] = [];
    for (const u of this.users.values()) { out.push(...u.closed); if (u.open) out.push(measured({ ...u.open }, u.open.level ?? 0, u.open.voicedMs ?? 0, u.open.noiseFloor ?? 0)); }
    return out.sort((a, b) => a.startMs - b.startMs);
  }

  /** Where anyone's newest voiced frame ended (an interval still open included), or null when nobody has been voiced. */
  lastVoicedEndMs(): number | null {
    let last: number | null = null;
    for (const u of this.users.values()) {
      const end = u.open?.endMs ?? u.closed.at(-1)?.endMs;
      if (end !== undefined && (last === null || end > last)) last = end;
    }
    return last;
  }

  /** Drop what ended more than `retainMs` before the newest audio seen. */
  private trim(): void {
    const floor = this.latestMs - this.retainMs;
    for (const u of this.users.values()) u.closed = u.closed.filter((i) => i.endMs >= floor);
  }
}

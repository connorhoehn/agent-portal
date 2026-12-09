// The mock world's voice (ledger M-7): a SpeechBackend that makes a quiet tone for a line, its length from the line's words, with no
// provider and no spend. Picked only by meeting-assistant/orchestrator.ts `mockHandsfree` (the mock world without
// MEETING_ASSISTANT_LIVE), never in production. It echoes the exact text through `onInput`, so Speak's spoken-equals-logged check holds.
import type { SpeechBackend, SpeechOpts, SpeechResult } from './speech.js';

const RATE = 24_000;
/**
 * About how long a spoken word takes; a line is at least half a second and at most thirty. The ceiling was eight, which cut every
 * long answer short in the mock world, so a dry run could not show one spoken whole (E-8); Decide's ANSWER_MAX_CHARS (400, about
 * seventy words, about 21 s here) now always fits.
 */
const MS_PER_WORD = 300;
const MIN_MS = 500;
const MAX_MS = 30_000;
/** 100 ms of audio per chunk, as a provider streams it. */
const CHUNK_SAMPLES = RATE / 10;

export function scriptedSpeech(): SpeechBackend {
  return {
    id: 'scripted/tone',
    sampleRate: RATE,
    async speak(text: string, opts: SpeechOpts): Promise<SpeechResult> {
      const now = opts.now ?? Date.now;
      const t0 = now();
      if (opts.signal?.aborted) throw new Error('aborted');
      opts.onInput(text);
      const words = text.trim().split(/\s+/).filter(Boolean).length;
      const samples = Math.round((Math.min(MAX_MS, Math.max(MIN_MS, words * MS_PER_WORD)) / 1000) * RATE);
      let bytes = 0;
      let first: number | null = null;
      for (let at = 0; at < samples; at += CHUNK_SAMPLES) {
        if (opts.signal?.aborted) throw new Error('aborted');
        const n = Math.min(CHUNK_SAMPLES, samples - at);
        const pcm = Buffer.alloc(n * 2);
        for (let i = 0; i < n; i += 1) pcm.writeInt16LE(Math.round(1200 * Math.sin((2 * Math.PI * 220 * (at + i)) / RATE)), i * 2);
        first ??= now() - t0;
        opts.onAudio(pcm);
        bytes += pcm.length;
      }
      return { firstAudioMs: first, ms: now() - t0, bytes };
    },
  };
}

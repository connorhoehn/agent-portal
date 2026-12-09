// Milo's per-unit meters (ledger M-5, audit F8): transcription seconds, speech characters and Decide tokens.
//
// These rows are what a Milo call costs (no speech-to-speech session runs, so listening itself books nothing; spend.ts). They are
// spent along the way, by the hands-free listening side (one transcription stream per consenting person), Speak (each line sent to
// the text-to-speech model) and Decide (one text-model call per admitted request). Each is booked as its own ledger row after it
// is spent:
//
//   ma:<callId>:transcribe:<key>   streamed seconds, flushed every TRANSCRIBE_FLUSH_MS of audio and when a person's stream or
//                                  the listening side closes
//   ma:<callId>:speech:<key>       the characters of one line sent to the voice
//   ma:<callId>:decide:<key>       one Decide call's tokens
//
// Whose money: the call's payer, exactly as the listening rows (policy.ts `payerOf` on Milo's record): by default the inviter, on
// the call's initiative, under `meeting_assistant`; on an interview call the `interviews` source, where the `ma:<callId>` prefix
// ties the row to its interview (interviews/spend.ts `callOfMeetingSourceId`) and so counts against the interview and opening caps.
//
// A meter never blocks: it is fire-and-forget and a failure is logged. The gates are elsewhere: the invite holds what the call can
// spend to its ceiling at these rates (spend.ts `callHoldUsd`); every turn holds TURN_HOLD_USD before its Decide call and a refused
// turn hold pauses Milo for budget, which also stops the transcription streams (call-lifecycle.ts `budgetPause`, audit C-3); in an
// interview each turn and each line holds against the interview's cap first, and these rows count toward it.
// A call with no Milo record names no payer: the row is skipped.
//
// Rates: lib/model-prices-defaults.ts (MILO_TRANSCRIBE_USD_PER_MINUTE, MILO_TTS_USD_PER_1M_CHARS, the Decide model's row), each an
// estimate, overridable by the env var of the same name (the Decide row through the price table's own SSM override).
import { randomUUID } from 'node:crypto';
import type { SpendSource } from '../../providers/spend-ledger.js';
import { MILO_TRANSCRIBE_USD_PER_MINUTE, MILO_TTS_USD_PER_1M_CHARS } from '../model-prices-defaults.js';

export type MiloMeterKind = 'transcribe' | 'speech' | 'decide';

/** A person's streamed audio is booked in rows of about this much. */
export const TRANSCRIBE_FLUSH_MS = 60_000;

const round6 = (n: number): number => Math.round(n * 1_000_000) / 1_000_000;
function envRate(name: string, fallback: number): number {
  const raw = (process.env[name] ?? '').trim();
  const n = raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export const transcribeUsdPerMinute = (): number => envRate('MILO_TRANSCRIBE_USD_PER_MINUTE', MILO_TRANSCRIBE_USD_PER_MINUTE);
export const ttsUsdPer1MChars = (): number => envRate('MILO_TTS_USD_PER_1M_CHARS', MILO_TTS_USD_PER_1M_CHARS);

/** What `seconds` of one person's streamed audio cost. */
export const transcriptionCostUsd = (seconds: number): number => round6((Math.max(0, seconds) / 60) * transcribeUsdPerMinute());
/** What `chars` characters sent to the voice cost. */
export const speechCostUsd = (chars: number): number => round6((Math.max(0, chars) / 1_000_000) * ttsUsdPer1MChars());
/** What one Decide call cost, from the price table's row for its model; null when the model has no row. */
export async function decideCostUsd(model: string, usage: { input: number; output: number }): Promise<number | null> {
  const { estimateUsageCost } = await import('../model-prices.js');
  return estimateUsageCost(model, { inputTokens: usage.input, outputTokens: usage.output });
}

/** One metered row's source id. The key is unique per row, so a retried write never books twice and a restart never collides. */
export const meterSourceId = (callId: string, kind: MiloMeterKind, key: string): string => `ma:${callId}:${kind}:${key}`;

export interface MeterRow {
  callId: string;
  kind: MiloMeterKind;
  key: string;
  model: string;
  costUsd: number | null;
  /** Seconds, characters, or tokens in and out. */
  seconds?: number;
  chars?: number;
  tokensIn?: number;
  tokensOut?: number;
}

/** Where a metered row goes: the ledger, against the call's payer. Swappable for tests. */
export interface MeterSink { book(row: MeterRow): Promise<void> }

const TRIGGER: Record<MiloMeterKind, string> = {
  transcribe: 'meeting-assistant-transcription', speech: 'meeting-assistant-speech', decide: 'meeting-assistant-decide',
};

export const ledgerSink: MeterSink = {
  async book(row) {
    const [{ assistantStore }, { payerOf }, { recordSpend }] = await Promise.all([
      import('./store-select.js'), import('./policy.js'), import('../../providers/spend-ledger.js'),
    ]);
    const record = await assistantStore().get(row.callId);
    // No record names no payer (a call Milo was never invited to): nothing to charge.
    if (!record) return;
    const payer = payerOf(record);
    const source: SpendSource = payer.source;
    await recordSpend({
      source, sourceId: meterSourceId(row.callId, row.kind, row.key), initiativeId: payer.initiativeId, boxId: null, actorId: payer.actorId,
      trigger: TRIGGER[row.kind], model: row.model, costUsd: row.costUsd, costBasis: row.costUsd == null ? 'unknown' : 'estimated', provider: 'openai',
      ...(row.costUsd != null ? { estimatedCostUsd: row.costUsd } : {}),
      ...(row.tokensIn !== undefined ? { inputTokens: row.tokensIn } : {}), ...(row.tokensOut !== undefined ? { outputTokens: row.tokensOut } : {}),
    });
    // The row is real spend the call's envelope set aside: drawn down from it, so the budget never counts it twice (spent and held).
    if (row.costUsd != null && row.costUsd > 0) {
      const [{ drawDownEnvelope }, { sourceIdFor, envelopePrefixes }] = await Promise.all([import('../../providers/spend-holds.js'), import('./spend.js')]);
      await drawDownEnvelope(source, sourceIdFor(row.callId), envelopePrefixes(row.callId), row.costUsd);
    }
  },
};

let sink: MeterSink = ledgerSink;
export function setMeterSink(next: MeterSink | null): void { sink = next ?? ledgerSink; }

/** Every booking started and not yet finished, so a test (or a shutdown) can wait for them. */
const inflight = new Set<Promise<void>>();
export async function meterSettled(): Promise<void> { await Promise.allSettled([...inflight]); }

const newKey = (): string => randomUUID().replace(/-/g, '').slice(0, 16);

function book(row: MeterRow): void {
  const p = sink.book(row).catch((e: unknown) => { console.warn(`[meeting-assistant] ${row.kind} meter failed for ${row.callId}: ${(e as Error).message}`); });
  inflight.add(p);
  void p.finally(() => inflight.delete(p));
}

/** Book one line sent to the voice. */
export function meterSpeech(callId: string, chars: number, model: string): void {
  if (!(chars > 0)) return;
  book({ callId, kind: 'speech', key: newKey(), model, costUsd: speechCostUsd(chars), chars });
}

/** Book one Decide call. A reply with no usage block books an unknown cost, never a guessed one. */
export function meterDecide(callId: string, model: string, usage: { input: number; output: number } | null): void {
  const key = newKey();
  const p = (async () => {
    const costUsd = usage ? await decideCostUsd(model, usage) : null;
    await sink.book({ callId, kind: 'decide', key, model, costUsd, ...(usage ? { tokensIn: usage.input, tokensOut: usage.output } : {}) });
  })().catch((e: unknown) => { console.warn(`[meeting-assistant] decide meter failed for ${callId}: ${(e as Error).message}`); });
  inflight.add(p);
  void p.finally(() => inflight.delete(p));
}

export const TRANSCRIBE_MODEL_DEFAULT = 'gpt-live-transcribe';

/** One call's transcription meter: streamed audio accumulates and is booked in rows of TRANSCRIBE_FLUSH_MS, and on `flush`. */
export interface TranscriptionMeter {
  streamed(ms: number): void;
  flush(): void;
}

export function transcriptionMeter(callId: string, model: string = (process.env['TRANSCRIBE_MODEL'] ?? '').trim() || TRANSCRIBE_MODEL_DEFAULT): TranscriptionMeter {
  let pendingMs = 0;
  const flush = (): void => {
    if (pendingMs <= 0) return;
    const seconds = pendingMs / 1000;
    pendingMs = 0;
    book({ callId, kind: 'transcribe', key: newKey(), model, costUsd: transcriptionCostUsd(seconds), seconds });
  };
  return {
    streamed(ms) { if (ms > 0) { pendingMs += ms; if (pendingMs >= TRANSCRIBE_FLUSH_MS) flush(); } },
    flush,
  };
}

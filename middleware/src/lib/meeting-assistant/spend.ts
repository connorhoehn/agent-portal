// What a Milo call costs (docs/meeting-assistant-design.md, decision 10; ledger M-6). The spend source is `meeting_assistant`.
//
// A call opens no speech-to-speech session (turn/owner-session.ts): what it really spends is booked as it is spent, one ledger
// row per real cost, by usage-meter.ts (transcription seconds per consenting person, each Decide call's tokens, each line's speech
// characters) and by the decision watcher and the minutes below. Listening itself costs nothing and is never booked.
//
//   invite   reserve what the call can spend up to its ceiling, at the meters' own rates (`callHoldUsd`: the ceiling's
//            transcription for the people seated at the invite, plus one turn hold for every request the cap allows), against
//            the payer (lib/spend-holds.ts reserveSpend, the same chokepoint voice uses). Refused: the invite fails with the
//            refusal voice would give, and Milo does not join.
//   extend   reserve the added minutes the same way, under a second source id.
//   settle   when Milo leaves, every listening hold is released (the invite's by its source id, the extensions by id): no row is
//            booked for the hold, because the meter rows already carry the call's real cost.
//
// Each turn also holds TURN_HOLD_USD before Decide (`turnSpend`, below); a payer whose budget cannot cover it pauses Milo for
// budget (call-lifecycle.ts `budgetPause`).
//
// Whose money it is comes from the call's policy (policy.ts `payer`): by default the inviter's, on the call's initiative, under
// `meeting_assistant`. The callers pass the payer's person as `inviterId` and its source as `source`; settling reads it from the record.
import type { SpendSource } from '../../providers/spend-ledger.js';
import { transcriptionCostUsd } from './usage-meter.js';
import { payerOf } from './policy.js';
import { assistantStore } from './store-select.js';
import { periodOf, sessionOf, type AssistantRecord } from './types.js';
import { envelopePrefixes, envelopeSourceId } from './source-ids.js';
import { refusedAsOf } from '../spend-refusal.js';
import type { TurnHold } from './turn/types.js';

export interface SpendRefusal { status: number; body: unknown; headers?: Record<string, string> }
export type ReserveOutcome = { ok: true; holdId: string | null } | { ok: false; refusal: SpendRefusal };

export interface ReserveInput {
  callId: string;
  tenant: string;
  inviterId: string;
  initiativeId: string | null;
  /** Listening seconds this hold covers. */
  seconds: number;
  /** 0 for the invite's own hold, then 1, 2 ... for extensions. */
  part: number;
  confirmOverUserBudget?: boolean;
  /** The spend source the call's policy charges (policy.ts `payer`); `meeting_assistant` when absent. */
  source?: SpendSource;
  /** How many people's speech is transcribed over those seconds (at least 1). */
  people?: number;
  /** How many requests the hold also covers, a turn hold each (0 for an extension). */
  requests?: number;
  /** A hold for people who joined after the invite: its number (`ma:<callId>:join<n>`), in place of `part`. */
  join?: number;
}

export interface SettleInput {
  record: AssistantRecord;
  /** The ledger part to settle (0, or the part of the fresh hold a resume after a settlement reserved). */
  part?: number;
}

export interface AssistantSpend {
  reserve(input: ReserveInput): Promise<ReserveOutcome>;
  release(holdIds: readonly string[]): Promise<void>;
  settle(input: SettleInput): Promise<void>;
}

export const sourceIdFor = (callId: string, part = 0): string => envelopeSourceId(callId, part === 0 ? { kind: 'invite' } : { kind: 'extension', n: part });

/** A hold is open this long past the ceiling: pauses do not count against the ceiling but the wall clock runs. */
const HOLD_EXTRA_MS = 2 * 60 * 60_000;

export const realSpend: AssistantSpend = {
  async reserve(i) {
    const { reserveSpend, HOLD_GRACE_MS, spendRefusalResponse } = await import('../spend-holds.js');
    const p75 = callHoldUsd(i.seconds, i.people ?? 1, i.requests ?? 0);
    const forecast = { costUsdP75: p75, costUsdP25: Math.round((p75 / 4) * 10_000) / 10_000, confidence: 'prior' as const };
    const held = await reserveSpend({
      initiativeId: i.initiativeId, actorId: i.inviterId, source: i.source ?? 'meeting_assistant', sourceId: i.join ? envelopeSourceId(i.callId, { kind: 'join', n: i.join }) : sourceIdFor(i.callId, i.part), forecast,
      expiresInMs: i.seconds * 1000 + HOLD_EXTRA_MS + HOLD_GRACE_MS, tenant: i.tenant,
      ...(i.confirmOverUserBudget ? { confirmed: { userBudget: true } } : {}),
    });
    if (held.kind === 'held') return { ok: true, holdId: held.holdId };
    // The listening time being bought rides along, so the over-budget ask can say what it holds and for how long.
    const out = spendRefusalResponse(held, { reason: 'budget', estimateUsd: p75, listeningSeconds: i.seconds });
    return { ok: false, refusal: { status: out.status, body: out.body, ...(out.headers ? { headers: out.headers as Record<string, string> } : {}) } };
  },

  async release(holdIds) {
    if (!holdIds.length) return;
    const { releaseHold } = await import('../../providers/spend-holds.js');
    for (const id of holdIds) { try { await releaseHold(id); } catch (e) { console.warn('[meeting-assistant] hold release failed', (e as Error).message); } }
  },

  async settle(i) {
    // Nothing is booked: the call's real spend is already in its meter rows. The invite's (or a fresh resume's) hold, which no row
    // settles, is released so it stops counting against the payer.
    // The whole envelope (invite, extensions, late joiners) by the call's source ids, with a read that throws (review 2): a failure
    // gives the settlement's claim back for a later pass, never leaves a join or extension hold standing until it expires.
    const { releaseEnvelope } = await import('../../providers/spend-holds.js');
    await releaseEnvelope(payerOf(i.record).source, sourceIdFor(i.record.callId), envelopePrefixes(i.record.callId));
  },
};

/**
 * What a call can spend over `seconds` of listening, at the rates its meter rows book (usage-meter.ts): every person's speech
 * transcribed for the whole time, and one turn hold for each request the cap allows. Rounded up to the cent.
 */
export function callHoldUsd(seconds: number, people: number, requests: number): number {
  const usd = transcriptionCostUsd(Math.max(0, seconds)) * Math.max(1, Math.floor(people)) + Math.max(0, Math.floor(requests)) * TURN_HOLD_USD;
  return Math.ceil(usd * 100) / 100;
}

let spend: AssistantSpend = realSpend;
export function assistantSpend(): AssistantSpend { return spend; }
export function setAssistantSpend(next: AssistantSpend | null): void { spend = next ?? realSpend; }

/** Listening seconds of the current ledger period as of `now`: its closed periods plus the open one. */
export function currentListeningSecondsOf(record: Pick<AssistantRecord, 'session'>, now: number): number {
  const s = sessionOf(record);
  return s.listeningSeconds + (s.listeningSince != null ? Math.max(0, (now - s.listeningSince) / 1000) : 0);
}

/** Listening seconds of the whole call as of `now`: settled periods plus the current one. The ceiling, its warning and the state view use this. */
export function listeningSecondsOf(record: Pick<AssistantRecord, 'session'>, now: number): number {
  return sessionOf(record).settledListeningSeconds + currentListeningSecondsOf(record, now);
}

/**
 * Milo left: release the call's listening holds, once (`session.settled`). Called by the runtime when a
 * call's run ends. A failure is logged and leaves `settled` false; the hold then expires on its own. `period` is the period the run
 * served: once the record has moved to a newer one (Milo was invited back), this settles nothing, so a late stop never books an
 * earlier period's figures under the newer period's part (the invitation back settled the earlier one from the record).
 */
export async function settleFinished(e: { callId: string; period?: number }, _now: number = Date.now()): Promise<void> {
  const store = assistantStore();
  const record = await store.get(e.callId);
  if (!record) return;
  const when = e.period !== undefined ? { period: e.period } : undefined;
  if (when && periodOf(record) !== when.period) return;
  const s = sessionOf(record);
  if (s.settled) return;
  // Claim the settlement first so two stops cannot book twice; give it back if the ledger write fails. The claim holds only while the
  // record is still in the run's period.
  if (!(await store.patchSession(e.callId, { settled: true }, when))) return;
  try {
    await assistantSpend().settle({ record, part: s.ledgerPart ?? 0 });
    await assistantSpend().release(s.holds);
  } catch (err) {
    await store.patchSession(e.callId, { settled: false }, when);
    console.warn('[meeting-assistant] spend settlement failed', (err as Error).message);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The minutes (package 5): one text request, booked under `ma:<callId>:minutes` against the INVITER and the call's
// initiative, through the same chokepoints as listening (reserveSpend, then a ledger row that settles its hold).
// The ledger books once per source id, so every writer run books under its own: the first write's first run keeps
// `ma:<callId>:minutes` (rows already booked stay valid); every other run is `ma:<callId>:minutes:<addition>:<attempt>`
// (addition 0 for the first write, then 1, 2 ... for each addition; attempt 1 for its first run, then one more per retry).

export const minutesSourceId = (callId: string, addition = 0, attempt = 1): string =>
  addition === 0 && attempt <= 1 ? `${sourceIdFor(callId)}:minutes` : `${sourceIdFor(callId)}:minutes:${addition}:${attempt}`;

export interface MinutesSpend {
  /** Hold the estimated cost; a refusal means no model minutes (the record then carries a plain note). `sourceId` is the run's (`minutesSourceId`). */
  reserve(input: { callId: string; sourceId: string; tenant: string; inviterId: string; initiativeId: string | null; estimateUsd: number; source?: SpendSource }): Promise<ReserveOutcome>;
  release(holdIds: readonly string[]): Promise<void>;
  /** Book what the minutes cost, under the run's `sourceId` (the same as its hold's, so the row settles it). `reported` only when the provider's own token counts priced it. */
  record(input: { callId: string; sourceId: string; inviterId: string; initiativeId: string | null; tenant: string; model: string; costUsd: number | null; basis: 'reported' | 'estimated' | 'unknown'; tokensIn?: number; tokensOut?: number; source?: SpendSource }): Promise<void>;
}

/** What a scripted (mock-world) minutes entry books: a small estimate, so the mock ledger shows the line. */
export const SCRIPTED_MINUTES_USD = 0.001;

export const realMinutesSpend: MinutesSpend = {
  async reserve(i) {
    const { reserveSpend, HOLD_GRACE_MS, spendRefusalResponse } = await import('../spend-holds.js');
    const forecast = { costUsdP75: i.estimateUsd, costUsdP25: Math.round((i.estimateUsd / 4) * 10_000) / 10_000, confidence: 'prior' as const };
    const held = await reserveSpend({
      initiativeId: i.initiativeId, actorId: i.inviterId, source: i.source ?? 'meeting_assistant', sourceId: i.sourceId, forecast,
      expiresInMs: 10 * 60_000 + HOLD_GRACE_MS, tenant: i.tenant,
    });
    if (held.kind === 'held') return { ok: true, holdId: held.holdId };
    const out = spendRefusalResponse(held, { reason: 'budget', estimateUsd: i.estimateUsd });
    return { ok: false, refusal: { status: out.status, body: out.body, ...(out.headers ? { headers: out.headers as Record<string, string> } : {}) } };
  },
  release: (ids) => realSpend.release(ids),
  async record(i) {
    const { recordSpend } = await import('../../providers/spend-ledger.js');
    await recordSpend({
      source: i.source ?? 'meeting_assistant', sourceId: i.sourceId, initiativeId: i.initiativeId, boxId: null, actorId: i.inviterId,
      trigger: 'meeting-assistant-minutes', model: i.model, costUsd: i.costUsd, costBasis: i.basis, provider: 'openai',
      ...(i.tokensIn !== undefined ? { inputTokens: i.tokensIn } : {}), ...(i.tokensOut !== undefined ? { outputTokens: i.tokensOut } : {}),
      ...(i.costUsd !== null ? { estimatedCostUsd: i.costUsd } : {}),
    });
  },
};

let minutesSpendImpl: MinutesSpend = realMinutesSpend;
export function minutesSpend(): MinutesSpend { return minutesSpendImpl; }
export function setMinutesSpend(next: MinutesSpend | null): void { minutesSpendImpl = next ?? realMinutesSpend; }

// ---------------------------------------------------------------------------------------------------------------
// The decision watcher (docs/meeting-consent-design.md, "Detection", package 5): each model check is one ledger row against the
// INVITER and the call's initiative under the same source, keyed `ma:<callId>:watch:<n>` so a retried write never books twice.
// A check is not made once the call's listening hold is used up (the ceiling reached) or the call's spend has been settled.

export const watcherSourceId = (callId: string, n: number): string => `${sourceIdFor(callId)}:watch:${n}`;

export interface WatcherSpend {
  /** May a check be made now? False once the listening hold is exhausted or the call is settled. */
  allowed(record: AssistantRecord, now: number): boolean;
  /** Book one check. `reported` only when the provider's own token counts priced it. */
  record(input: { callId: string; inviterId: string; initiativeId: string | null; n: number; model: string; costUsd: number | null; basis: 'reported' | 'estimated' | 'unknown'; tokensIn: number; tokensOut: number; source?: SpendSource }): Promise<void>;
}

export function watcherBudgetLeft(record: AssistantRecord, now: number): boolean {
  const s = sessionOf(record);
  if (s.settled) return false;
  return listeningSecondsOf(record, now) < s.ceilingSeconds;
}

export const realWatcherSpend: WatcherSpend = {
  allowed: watcherBudgetLeft,
  async record(i) {
    const { recordSpend } = await import('../../providers/spend-ledger.js');
    await recordSpend({
      source: i.source ?? 'meeting_assistant', sourceId: watcherSourceId(i.callId, i.n), initiativeId: i.initiativeId, boxId: null, actorId: i.inviterId,
      trigger: 'meeting-assistant-decision-check', model: i.model, costUsd: i.costUsd, costBasis: i.basis, provider: 'bedrock',
      inputTokens: i.tokensIn, outputTokens: i.tokensOut, ...(i.costUsd !== null ? { estimatedCostUsd: i.costUsd } : {}),
    });
  },
};

let watcherSpendImpl: WatcherSpend = realWatcherSpend;
export function watcherSpend(): WatcherSpend { return watcherSpendImpl; }
export function setWatcherSpend(next: WatcherSpend | null): void { watcherSpendImpl = next ?? realWatcherSpend; }

// ---------------------------------------------------------------------------------------------------------------
// A turn's hold (ledger M-6, 2C; audit C-3): on a Work or Social call every turn first holds TURN_HOLD_USD against the call's payer
// (policy.ts `payerOf`, the same person, initiative and source the per-unit meters book against), keyed `ma:<callId>:turn:<key>`,
// before its Decide call and for as long as its line is said; a turn that ends without a line releases it too. The turn's Decide
// tokens and speech characters are booked by usage-meter.ts, and those rows are its settlement. A refused hold (the payer's
// budget, a brake, the initiative's allocation) decides nothing: Milo pauses for budget (call-lifecycle.ts `budgetPause`) until the
// payer confirms past their budget (`confirmed`, the confirm band every Milo hold uses) or the budget returns.

/** What one turn holds from before its Decide call until its line ends: one Decide call and one short line of speech, rounded up. */
export const TURN_HOLD_USD = 0.01;
/** How long a turn hold lives if nothing releases it (as SPEECH_HOLD_TTL_MS: the longest say, twice). */
export const TURN_HOLD_TTL_MS = 180_000;

export const turnHoldSourceId = (callId: string, key: string): string => `${sourceIdFor(callId)}:turn:${key}`;

export type TurnHoldOutcome = { ok: true; release: () => Promise<void> } | { ok: false; refusal: SpendRefusal | null };

export interface TurnSpend {
  /** Hold one turn's money against the call's payer: its release, or the refusal and its kind (`error` when no record names a payer). */
  hold(callId: string, key: string, opts?: { confirmed?: boolean }): Promise<TurnHold>;
}

/**
 * The call's envelope (the review's M1): the invite's hold, its extensions and the holds for people who joined later. Real costs
 * draw it down as their meter rows are booked (usage-meter.ts), so the payer's budget counts each dollar once.
 */
export { envelopePrefixes };
export async function callEnvelope(record: AssistantRecord): Promise<import('../../providers/spend-holds.js').Envelope> {
  const { openEnvelope } = await import('../../providers/spend-holds.js');
  return openEnvelope(payerOf(record).source, sourceIdFor(record.callId), envelopePrefixes(record.callId));
}
/** Does what is left of the call's envelope cover one more turn? Then the turn takes no hold of its own. */
export async function envelopeCoversTurn(callId: string): Promise<boolean> {
  const record = await assistantStore().get(callId);
  return !!record && (await callEnvelope(record)).leftUsd >= TURN_HOLD_USD;
}

/**
 * A brake set after the invite (a fleet-wide or the payer's initiative's spending pause, fleet-switches.ts) stops Milo even while
 * the envelope still covers him (review 2): every turn inside the envelope reads it. The refusal the chokepoint would give (423,
 * with the brake's own words), or null. Unreadable: refused as an error when budget state fails closed, else not braked.
 */
export async function brakeRefusal(record: AssistantRecord): Promise<SpendRefusal | null> {
  const [{ pauseFor, pauseMessage }, { spendRefusalResponse, BUDGET_STATE_REASON }, { budgetFailClosed }] = await Promise.all([
    import('../fleet-switches.js'), import('../spend-holds.js'), import('../budget-decisions.js'),
  ]);
  try {
    const hit = await pauseFor(payerOf(record).initiativeId);
    return hit ? spendRefusalResponse({ kind: 'paused', scope: hit.scope, reason: pauseMessage(hit) }) : null;
  } catch (e) {
    console.warn('[meeting-assistant] the spending brakes could not be read', (e as Error).message);
    return budgetFailClosed() ? spendRefusalResponse({ kind: 'unavailable', gate: 'budget-state', reason: BUDGET_STATE_REASON }) : null;
  }
}

/** A turn inside the envelope: covered (nothing more is held) unless a brake refuses it; or not covered (the turn holds its own). */
export async function envelopeTurn(callId: string): Promise<{ covered: false } | { covered: true; brake: SpendRefusal | null }> {
  const record = await assistantStore().get(callId);
  if (!record || (await callEnvelope(record)).leftUsd < TURN_HOLD_USD) return { covered: false };
  return { covered: true, brake: await brakeRefusal(record) };
}

/**
 * One turn's money, with the refusal the spend chokepoint gave (null: no record, or a broken money door). While the call's envelope
 * still covers a turn nothing more is held (the turn's rows draw the envelope down); past it the turn holds TURN_HOLD_USD against
 * the payer, with their confirmation when they gave one at the invite, an extension or a resume (an envelope hold `confirmed_over`).
 */
export async function reserveTurn(callId: string, key: string, opts?: { confirmed?: boolean }): Promise<TurnHoldOutcome> {
  try {
    const record = await assistantStore().get(callId);
    if (!record) return { ok: false, refusal: null };
    const payer = payerOf(record);
    const env = await callEnvelope(record);
    if (env.leftUsd >= TURN_HOLD_USD) {
      const brake = await brakeRefusal(record);
      return brake ? { ok: false, refusal: brake } : { ok: true, release: async () => {} };
    }
    if (env.confirmed) opts = { ...opts, confirmed: true };
    const { reserveSpend, HOLD_GRACE_MS, spendRefusalResponse } = await import('../spend-holds.js');
    const forecast = { costUsdP75: TURN_HOLD_USD, costUsdP25: Math.round((TURN_HOLD_USD / 4) * 10_000) / 10_000, confidence: 'prior' as const };
    const held = await reserveSpend({
      initiativeId: payer.initiativeId, actorId: payer.actorId, source: payer.source, sourceId: turnHoldSourceId(callId, key), forecast,
      expiresInMs: TURN_HOLD_TTL_MS + HOLD_GRACE_MS, tenant: record.tenant,
      // The payer's own go-ahead past their budget (the confirm band); a brake or the initiative's allocation still refuses.
      ...(opts?.confirmed ? { confirmed: { userBudget: true } } : {}),
    });
    if (held.kind !== 'held') {
      const out = spendRefusalResponse(held, { reason: 'budget', estimateUsd: TURN_HOLD_USD });
      return { ok: false, refusal: { status: out.status, body: out.body, ...(out.headers ? { headers: out.headers as Record<string, string> } : {}) } };
    }
    const holdId = held.holdId;
    return { ok: true, release: async () => { if (holdId) await realSpend.release([holdId]); } };
  } catch (e) {
    // Still a refusal (nothing is decided without the hold), but a broken money door is told apart from a reached budget here.
    console.warn('[meeting-assistant] turn hold failed', (e as Error)?.name ?? 'error', (e as Error)?.message ?? '');
    return { ok: false, refusal: null };
  }
}

export const realTurnSpend: TurnSpend = {
  async hold(callId, key, opts) {
    const out = await reserveTurn(callId, key, opts);
    return out.ok ? { release: out.release } : { refused: refusedAsOf(out.refusal), refusal: out.refusal };
  },
};

let turnSpendImpl: TurnSpend = realTurnSpend;
export function turnSpend(): TurnSpend { return turnSpendImpl; }
export function setTurnSpend(next: TurnSpend | null): void { turnSpendImpl = next ?? realTurnSpend; }

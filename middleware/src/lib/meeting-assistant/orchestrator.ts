// The meeting assistant's brain (docs/meeting-assistant-design.md decisions 3 to 7, 11). One `CallRun` per listening call
// owns the live session, and `AssistantRuntime` owns the runs. Everything a model says is data; every rule that matters is here:
//
//   * ASKER. Decided by the server. Scripted session: the `askedBy` the server itself passed to `sendText` for the request.
//     Real session: the latest attributed transcript line in the 20 seconds before the call. Nothing the model says names a person.
//   * NAME LOCK. The asker must have said the name (`nameLock`) in those 20 seconds, or the call is refused, counted and not posted.
//   * ROLE. The call's policy (policy.ts) says whether the asker may have the tool run; by default it must be in the voice catalogue
//     for the asker's own tenant and role, and not in MEETING_EXCLUDED_TOOLS.
//   * NEVER EXECUTE. The server runs no tool. A call becomes a `turn` for the asker's browser: a read runs at once there, a write
//     waits behind a card only the asker can confirm. The result comes back through submitResult, and is handed to the session as
//     data, never posted raw and never read as an instruction.
//   * ONE ANSWER. Every tool call the session raises is answered exactly once, by `answer()`: it flips the call from 'open' to
//     'answered' BEFORE it sends, so a late result, an expiry and a refusal can race and only one is sent. A call is left open on
//     purpose only for a read turn, and then the turn's result, its expiry, or the session closing settles it (an unanswered call
//     stalls the session). The `finally` of `onToolCall` answers anything still open that no turn holds.
//   * PAUSE. While paused the session is closed (it does not bill) and nothing is sent anywhere; resume opens a new session
//     carrying the last minutes of the transcript. An unexpected close is replaced the same way, at most 3 times per call.
//   * DEAF. A session can stay open and hear nothing: the tap stops posting, or audio flows and no transcript ever comes back. While
//     people who may be heard hold seats, a minute of either is one stall: the tap is armed again or the session replaced (through
//     the paths above, a transcript stall on its own budget, never the dropped-socket one), the call is told once in words that
//     name which it was, and a stall the recovery does not end leaves through giveUp (`checkHearing`).
import { type PolicyCall } from './policy.js';
import { assistantAudio } from './audio-select.js';
import { assistantIntake } from './intake-select.js';
import { assistantStore } from './store-select.js';
import { finishMinutes } from './minutes-service.js';
import { settleFinished } from './spend.js';
import { liveForced } from './live-flag.js';
import { mockTranscriptEnabled, theMockTranscriptSource } from './transcript-source.js';
import { createScriptedListeningSide } from './turn/scripted-listening.js';
import { SCRIPTED_DECIDE_MODEL, scriptedDecideRequest } from './turn/scripted-decide.js';
import { scriptedSpeech } from '../voice/scripted-speech.js';
import { canSpeakOnRecord } from './intake.js';
import type { TurnSides } from './call-run.js';
import { voiceProviderConfigured } from '../voice/openai.js';
import { onProposalConsented } from './proposals.js';
import { hookProposalNotices } from './proposal-notify.js';
import { DecisionWatcher, defaultWatcherDeps } from './decision-watcher.js';
import { createListeningSide } from './turn/listening.js';
import { transcriptionMeter } from './usage-meter.js';
import { openAiTranscriberFactory } from '../voice/openai-transcribe.js';
import { type HandsfreeClock } from './turn/listening-types.js';
import { defaultRolesOf } from './runtime-defaults.js';
import { CallWatch } from './call-watch.js';

export { READ_TURN_TTL_MS, WRITE_TURN_TTL_MS, TYPED_PAUSED_REPLY, addressesAssistant, MAX_STALL_REPLACEMENTS, REPLACEMENT_RETRY_MS, DEAF_AFTER_MS, DEAF_VOICED_MS, MAX_ARGS_BYTES, MAX_RESULT_BYTES, type AssistantFloorFrame, type StartContext, requestLimitNotice, requestsLeftNotice, RunStillStopping, type RuntimeDeps, type FinishedEvent, ATTENDANCE_EVERY_MS, HANDSFREE_SEATS_EVERY_MS, HEARTBEAT_EVERY_MS } from './call-run.js';
export { type ExpiryCause, type StopReason, EXPIRY_WORDS, NOT_PERMITTED_PRIVATE, PRIVATE_FALLBACK, PRIVATE_FAILED, PRIVATE_SAY_MAX, privatelyAnswered, OWNER_READ_WAIT_MS, OWNER_SAY_MAX, OWNER_NOTHING_TO_SAY, classifyCall, describeCall, recordWords, callOffsets } from './call-words.js';
export { defaultRolesOf } from './runtime-defaults.js';
export { NOT_PERMITTED_PUBLIC } from './work-turn.js';

/** The meeting assistant runtime: one `CallRun` per listening call. Its behaviour is the class chain this extends. */
export class AssistantRuntime extends CallWatch {}

let runtime: AssistantRuntime | null = null;
let proposalHook: (() => void) | null = null;
/** Consented proposals run through the process's runtime, whichever it is now; subscribed once, when a runtime first exists. */
function hookProposals(): void {
  proposalHook ??= onProposalConsented(async (p) => { await runtime?.startProposal(p.callId, p.id); });
  hookProposalNotices();
}
/**
 * The process's listening side for one turn-owner call: lane A's per-person transcription over the provider's stream. It asks the
 * audio intake's gate (the record's acknowledgements) per speaker at every lane open and every placed frame, so it drops audio for
 * anyone not acknowledged, on its own, and stops at once when an acknowledgement goes; the turn owner asks the role at every turn.
 */
export function productionHandsfree(call: PolicyCall, clock: HandsfreeClock, _roster: () => readonly string[], hears: (callId: string, userId: string) => boolean = (c, u) => assistantAudio().hears(c, u)): TurnSides {
  return {
    listening: createListeningSide({ callId: call.callId, transcriber: openAiTranscriberFactory(), clock, consented: (userId) => hears(call.callId, userId), meter: transcriptionMeter(call.callId) }),
  };
}
/**
 * The mock world's sides for one call (ledger M-7): the turn owner hears the lines the dev injector delivers, Decide answers from the
 * rule table (turn/scripted-decide.ts) and the voice is a quiet tone. No provider, no key, no spend. Only when the mock world is on and
 * MEETING_ASSISTANT_LIVE is not; `mockTranscriptEnabled()` is false in production, so production never reaches it.
 */
export function mockHandsfree(call: PolicyCall, clock: HandsfreeClock): TurnSides {
  return {
    listening: createScriptedListeningSide({
      callId: call.callId, clock, source: theMockTranscriptSource(),
      consented: async (userId) => { const r = await assistantStore().get(call.callId); return !!r && canSpeakOnRecord(r, userId); },
    }),
    decide: { request: (req) => scriptedDecideRequest(req), model: SCRIPTED_DECIDE_MODEL },
    voice: scriptedSpeech(),
  };
}
/**
 * Can the turn owner hear and answer a call in this process? The mock world scripts its listening and its Decide (unless
 * MEETING_ASSISTANT_LIVE=1 asks for the real ones); otherwise the per-person transcriber needs the voice provider's key. The invite,
 * invitation back and resume check it before they reserve money.
 */
export function turnOwnerAvailable(): boolean {
  return (mockTranscriptEnabled() && !liveForced()) || voiceProviderConfigured();
}

export function assistantRuntime(): AssistantRuntime {
  hookProposals();
  if (runtime) return runtime;
  const watcher = new DecisionWatcher(defaultWatcherDeps({
    store: assistantStore, clock: Date.now,
    assistantAnswering: (callId) => runtime?.assistantAnswering(callId) ?? false,
  }));
  return (runtime = new AssistantRuntime({
    store: assistantStore, intake: assistantIntake, clock: Date.now, rolesOf: defaultRolesOf, onFinished: async (e) => { await settleFinished(e); void finishMinutes(e.callId); },
    audio: assistantAudio(), watcher,
    handsfree: mockTranscriptEnabled() && !liveForced() ? mockHandsfree : productionHandsfree,
    // As the restart reconcile does: only a process with the media settings has taps of its own to arm again.
    taps: async () => { const media = await import('./media.js'); return media.mediaConfig() ? media.tapArmer() : null; },
  }));
}
/**
 * The turn expiry sweep for a running server: every `everyMs`, expire what is due in any call, live run or not. Unref'd, like the
 * retention sweep. `timers` is injectable for tests. Returns the stopper.
 */
export function startTurnSweep(everyMs = 30_000, runtimeOf: () => AssistantRuntime = assistantRuntime, timers: { set: typeof setInterval; clear: typeof clearInterval } = { set: setInterval, clear: clearInterval }): () => void {
  // A deployment that never ran the migration has no tables: say so once, not every 30 seconds.
  let logged = false;
  const timer = timers.set(() => { void runtimeOf().sweepTurns().catch((e: unknown) => { if (logged) return; logged = true; console.warn('[meeting-assistant] turn sweep failed (will keep trying quietly)', (e as Error).message); }); }, everyMs);
  (timer as { unref?: () => void }).unref?.();
  return () => timers.clear(timer);
}
/** The process's runtime if one was ever made; never makes one (shutdown must not create what it is about to stop). */
export function peekAssistantRuntime(): AssistantRuntime | null { return runtime; }
export function setAssistantRuntime(next: AssistantRuntime | null): void { void runtime?.dispose(); runtime = next; if (next) hookProposals(); }


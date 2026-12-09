// One call's live state (`CallRun`), what starts a run, the runtime's injected sides, and the limits the runtime holds to.
// Split out of orchestrator.ts (M-7); the runtime itself is the class chain call-lifecycle → call-lines → tool-turns → call-watch.
import type { RefusedAs } from '../spend-refusal.js';
import { listUsers } from '../../providers/identity.js';
import { ASSISTANT_NAME } from './chat-types.js';
import { type MeetingAssistantPolicy, type PolicyCall } from './policy.js';
import { TurnOwner } from './turn/turn-owner.js';
import { VoicedTimeline } from './voiced.js';
import { AssistantSpeech, VoiceRelay, type VoiceSink } from './voice.js';
import { type FloorView } from './turn/surface.js';
import type { AudioIntake } from './audio-intake.js';
import type { TapArmer } from './media.js';
import { findAddress, NAME_ALTERNATION } from './name.js';
import { REQUESTS_WARNING_LEFT, assistantLimits } from './limits.js';
import type { AssistantStore } from './store.js';
import type { LineIntake } from './intake.js';
import type { RosterEntry } from './minutes.js';
import { type ProposalRunDeps } from './proposal-run.js';
import { DecisionWatcher } from './decision-watcher.js';
import { type LiveMeetingSession, type ProviderErrorInfo } from './session.js';
import { type HandsfreeClock, type ListeningSide } from './turn/listening-types.js';
import type { DecideDeps } from './turn/decide.js';
import type { SpeechBackend } from '../voice/speech.js';
import { periodOf } from './types.js';

/** What hears a call for the turn owner, and (in the mock world only) what decides and speaks in place of the provider. */
export interface TurnSides { listening: ListeningSide; decide?: DecideDeps; voice?: SpeechBackend }

export const READ_TURN_TTL_MS = 90_000;
export const WRITE_TURN_TTL_MS = 10 * 60_000;
/** How far back from a tool call the asker is looked for and the name lock reads (decision 3); the voice gate's prompt window too. */
/** A typed request while Milo is paused: said once per person per pause. */
export const TYPED_PAUSED_REPLY = `${ASSISTANT_NAME} is paused and did not take that. Ask again once it is listening.`;
export const TYPED_MENTION = new RegExp(`(^|[^\\w])@(?:${NAME_ALTERNATION})\\b`, 'i');
/**
 * A call chat message that addresses the assistant: an @Milo mention, or the name as speech addresses it (name.ts `findAddress`),
 * so the typed path and the spoken one share one rule ("Milo grain prices are up" typed is not a request; "Hey Milo, ..." is).
 */
export const addressesAssistant = (text: string): boolean => TYPED_MENTION.test(text) || findAddress(text) !== null;
/** Replacements for a transcript stall (`checkHearing`) per call: their own budget, so a stall never spends a dropped socket's. */
export const MAX_STALL_REPLACEMENTS = 2;
/** A failed replacement is retried after each of these delays; when they are spent Milo leaves (audit B9). */
export const REPLACEMENT_RETRY_MS: readonly number[] = [1000, 3000, 9000];
/**
 * How long Milo may go without hearing anyone, while people who may be heard hold seats, before it counts as deaf (`checkHearing`).
 * The tap armer's own give-up (media.ts TAP_GIVE_UP_MS): the same minute after which a call is told Milo cannot hear it. Also how long
 * a recovery has to end the stall before Milo leaves.
 */
export const DEAF_AFTER_MS = 60_000;
/**
 * Audio flowing but no transcript for that minute: deaf only when the minute also held this much VOICED audio (attribution.ts
 * VoicedTimeline). Half of it: a session that hears gives a transcript at each pause in speech, so half a minute of voice with none
 * is a conversation going unheard, not a cough, a keyboard or one long sentence.
 */
export const DEAF_VOICED_MS = DEAF_AFTER_MS / 2;
/** Voiced milliseconds, anyone's, on a session's timeline after `fromMs` (session milliseconds). */
export const voicedSince = (timeline: VoicedTimeline, fromMs: number): number =>
  timeline.intervals().reduce((sum, i) => sum + Math.max(0, i.endMs - Math.max(i.startMs, fromMs)), 0);
/** The most a tool call's arguments may weigh, as JSON, and the most a browser's result may weigh. */
export const MAX_ARGS_BYTES = 4096;
export const MAX_RESULT_BYTES = 16 * 1024;
/** While paused for budget, the budget is tried again this often (call-watch.ts `retryBudget`). */
export const BUDGET_RETRY_MS = 60_000;
export const RECENT_TRANSCRIPT_MS = 5 * 60_000;
export const RECENT_TRANSCRIPT_LINES = 60;

/** The gateway's in-process hand-off for a transient frame (lib/social-chat.ts); loaded on first use so a unit test needs no gateway. */
export const defaultVoiceSink: VoiceSink = async (channel, frame) => (await import('../social-chat.js')).sendThreadFrame(channel, frame);
/** The hands-free floor as the call's viewers receive it (the shape of realtime-modules 0.150 `AssistantFloorFrame`). */
export interface AssistantFloorFrame { type: 'assistant-floor'; channel: string; handsfree: boolean; floor: FloorView['floor'] }
export const defaultFloorSink = async (channel: string, frame: AssistantFloorFrame): Promise<boolean> => (await import('../social-chat.js')).sendThreadFrame(channel, frame);

export interface StartContext {
  callId: string;
  tenant: string;
  inviterId: string;
  /** Display names in the call. */
  roster: readonly string[];
  /** The call's record name (an initiative's name), or null. */
  recordName: string | null;
  /** The call's lobby, which picks its policy (policy.ts). Absent: the record's lobby, read when the run starts. */
  lobby?: string | null;
  /** Milo was invited back: lines before this one belong to an earlier period and are never taken as a request of this one. */
  fromSeq?: number;
  /**
   * Which period of Milo in this call the run serves (types.ts `periodOf`; 1 for the first). An invitation back passes the new one; absent,
   * it is the record's period (1 when no record exists yet). What the run writes on the record when it stops counts only for this period.
   */
  period?: number;
}

/** Said once a period when its requests pass the cap: "for this call" in the first period, "since it was invited back" in later ones. */
export const requestLimitNotice = (period: number): string =>
  `${ASSISTANT_NAME} has reached its limit of ${assistantLimits().maxRequests} requests ${period > 1 ? 'since it was invited back' : 'for this call'} and will not answer more.`;
/** Said once a period, a few requests before its cap. */
export const requestsLeftNotice = (period: number): string =>
  `${ASSISTANT_NAME} can answer ${REQUESTS_WARNING_LEFT} more requests ${period > 1 ? 'before it stops answering' : 'in this call, then it stops answering'}.`;

/**
 * `start` found a run for the call that is stopping (or one of an earlier period that has yet to stop): the new run cannot start until it
 * is gone, or the old one's stop would close and settle the new period (`AssistantRuntime.settled` waits for it).
 */
export class RunStillStopping extends Error {
  constructor(readonly callId: string) { super('the previous run of this call is still stopping'); this.name = 'RunStillStopping'; }
}

export interface RuntimeDeps {
  store: () => AssistantStore;
  intake: () => LineIntake;
  clock: () => number;
  /** The asker's roles in `tenant` (their grants), for the per-asker catalogue check. */
  rolesOf: (userId: string, tenant: string) => Promise<string[]>;
  /** Called when a call's run ends (dismissed, left or abandoned), with what the sessions reported. Spend settles here. */
  onFinished?: (event: FinishedEvent) => Promise<void>;
  /** The audio side (audio-intake.ts): told when a session opens and closes. Absent in tests that do not care. */
  audio?: Pick<AudioIntake, 'attach' | 'suspend' | 'detach'> & Partial<Pick<AudioIntake, 'forget'>>;
  /** Where Milo's voice frames go (the gateway's in-process sink); false from it means no gateway runs here. Default: lib/social-chat.ts `sendThreadFrame`. */
  voiceSink?: VoiceSink;
  /** Where the hands-free floor frames go (`assistant-floor`, the call's chat channel). Default: lib/social-chat.ts `sendThreadFrame`. */
  floorSink?: (channel: string, frame: AssistantFloorFrame) => Promise<boolean> | boolean;
  /** Sleep for `ms` (replacement retries, the turn sweep's tests); injectable so tests never wait. */
  wait?: (ms: number) => Promise<void>;
  /** May this role take this Cedar action (a create form's gate, for a consented proposal)? Default: lib/authz.ts isAllowed. */
  actionAllowed?: ProposalRunDeps['actionAllowed'];
  /** May this person record a decision as decided on this initiative? Default: lib/decision-authority.ts, over each of their roles. */
  mayDecide?: ProposalRunDeps['mayDecide'];
  /** The decision watcher (decision-watcher.ts): started, paused and stopped with the run, and fed each stored line. Absent: none. */
  watcher?: Pick<DecisionWatcher, 'start' | 'pause' | 'stop' | 'onLine' | 'dispose'>;
  /** The org directory, for a person a write names who never held a seat in the call. Default: providers/identity.ts listUsers. */
  directory?: () => Promise<RosterEntry[]>;
  /** The tap armer (media.ts), when a media server is configured: the deaf watchdog arms a silent call again. Absent or null: no audio watch. */
  taps?: () => Promise<Pick<TapArmer, 'rearm' | 'hearing'> | null>;
  /** Who holds or held a seat in the call (lib/call-chat.ts `seatedUsers`). Default: the call chat runtime's. */
  seats?: (callId: string) => Promise<Array<{ userId: string; active: boolean }>>;
  /**
   * The per-person listening side for one call (turn/listening.ts), used by the turn owner for a call whose policy has the turn
   * contract. Absent (or null for this call): nothing hears the call, and the invite fails. The mock world's sides (orchestrator.ts
   * `mockHandsfree`) also bring a scripted Decide and voice; absent, the turn owner uses the provider's.
   */
  handsfree?: (call: PolicyCall, clock: HandsfreeClock, roster: () => readonly string[]) => TurnSides | null;
}

export interface FinishedEvent {
  callId: string;
  usageSeconds: number;
  tokens: { input: number; output: number; cached: number };
  /** Which session ran; only the provider's own figures are `reported` in the ledger. */
  sessionKind: 'openai' | 'scripted';
  /** The period the run served: a record that has moved to a newer one is not settled with these figures. */
  period?: number;
}

/** How often the seat roster is read to record who is present while Milo is. */
export const ATTENDANCE_EVERY_MS = 15_000;
/** A hands-free run reads the seats this often: someone who left has their lane (and its paid transcription stream) closed. */
export const HANDSFREE_SEATS_EVERY_MS = 5_000;
/** The process writes "still alive" on each listening record this often (audit M5); a restart closes the listening period there. */
export const HEARTBEAT_EVERY_MS = 30_000;

/** One call's live state. Plain data plus the session; every behaviour is a method of the runtime. */
export interface CallRun {
  ctx: StartContext;
  /** The call as its policy sees it, and that policy (policy.ts): chosen once when the run starts, from the call's lobby. */
  call: PolicyCall;
  policy: MeetingAssistantPolicy;
  /** The period of Milo in the call this run serves (`StartContext.period`). */
  period: number;
  session: LiveMeetingSession | null;
  /** Session timeline start on the wall clock, and a counter that makes caption ids unique across sessions. */
  sessionStartedAt: number;
  /**
   * The call's own timeline start on the wall clock (the record's `invitedAt`, which an invitation back keeps): a stored line's
   * `startMs`/`endMs` are offsets on it, so they never restart at 0 after a pause, a replaced session or a later period.
   */
  callStartedAt: number;
  sessionNo: number;
  pieceNo: number;
  timeline: VoicedTimeline;
  typedPausedNoticed: Set<string>;
  attendanceAt: number;
  /** When the heartbeat (session.lastAliveAt, and the figures to settle) was last written. */
  heartbeatAt: number;
  /**
   * The deaf watchdog (`checkHearing`): when people's audio last reached the session, when the session last gave a transcript, when
   * the current watch began (it starts again whenever the watch does not apply: no session, Milo speaking, nobody to hear), and the
   * stall already acted on (cleared by the next audio or transcript), so one stall gets one recovery and one notice.
   */
  heardAt: number;
  transcribedAt: number;
  watchFrom: number;
  deaf: { kind: 'audio' | 'transcripts'; at: number } | null;
  /** Final usage of the session that just closed; added into the totals once. */
  usageSeconds: number;
  tokens: { input: number; output: number; cached: number };
  totals: { seconds: number; input: number; output: number; cached: number };
  /** Replacements spent on transcript stalls (MAX_STALL_REPLACEMENTS), apart from `replacements`. */
  stallReplacements: number;
  /** Milo speaks aloud in this call (the record's `voice`, cached so a frame does not read the store). */
  voice: boolean;
  /** Set the moment a pause begins and cleared when a session is open again, so no frame is relayed in between. */
  voiceHeld: boolean;
  /** Paused for budget (call-lifecycle.ts `budgetPause`): no turn owner, so nothing is transcribed or decided; the session slot stays. */
  budgetPaused: boolean;
  /** The payer went ahead past their own budget for this run (the confirm band): every turn hold is taken with their confirmation. */
  budgetConfirmed: boolean;
  /** What the budget pause was refused (review 2, M2): the retry and the payer's resume try that same hold again. Null: not paused. */
  pausedFor: PauseCause | null;
  /** No listening side was available: the owner answers typed requests only (call-lifecycle.ts `startTurnOwner`). */
  typedOnly: boolean;
  /** When the budget was last tried while paused for it (the watch tries again every BUDGET_RETRY_MS). */
  budgetTriedAt: number;
  relay: VoiceRelay;
  /** When the last relayed frame ends playing (epoch ms): frames released together after a hold play one after another. 0 when nothing is queued to play. */
  playhead: number;
  speech: AssistantSpeech;
  sessionKind: 'openai' | 'scripted';
  /** Serialises session changes (pause, resume, replacement) so two never overlap. */
  chain: Promise<void>;
  /** Every stored line of this run, in the order it arrived: a tool call is judged only after the lines that came before it are written. */
  lineChain: Promise<void>;
  /** Provider error events across this run's sessions: how many, and the latest few as codes only. */
  providerErrorCount: number;
  /** Transcript pieces judged to be Milo's own voice and not stored. */
  echoLinesDropped: number;
  providerErrors: ProviderErrorInfo[];
  finished: boolean;
  /** The call's policy has the turn contract and a listening side is available: the turn owner hears and answers it. Read once as the run starts. */
  handsfree: boolean;
  /** The open session's turn owner (turn/turn-owner.ts; null when the run is not hands-free or no session is open). */
  owner: TurnOwner | null;
  /** Hands-free turns opened so far (a request, for the per-request call cap, is the asker plus this number). */
  hfTurns: number;
  /** The floor last pushed to the call's channel (its JSON), so an unchanged floor is not sent twice. */
  floorSent: string;
  /** When the seats were last read for leavers, and the people already let go (until they hold a seat again). */
  hfSeatsAt: number;
  hfGone: Set<string>;
  /** The turn owner's catalogue reads waiting on the asker's browser, by turn id: settled by `submitResult`, or by their own bound. */
  ownerWaits: Map<string, (line: string | null) => void>;
}

/**
 * The hold whose refusal paused Milo for budget: a late joiner's (`join`: how many people beyond the held ones, who, for how many
 * seconds, and what was asked) or a turn's; what kind of refusal it was; and the chokepoint's answer, shown to the payer at resume.
 */
export interface PauseCause {
  hold: 'join' | 'turn';
  as: RefusedAs;
  refusal: { status: number; body: unknown; headers?: Record<string, string> } | null;
  people?: number;
  userIds?: string[];
  seconds?: number;
  usd?: number;
}

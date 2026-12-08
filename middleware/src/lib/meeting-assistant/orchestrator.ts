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
import { randomBytes } from 'node:crypto';
import { getUser, listUsers } from '../../providers/identity.js';
import { hashToolArgs, voiceTool } from '../voice/catalogue.js';
import { ASSISTANT_NAME, CANNOT_HEAR_NOTICE, NO_WORDS_NOTICE } from './chat-types.js';
import {
  nameOf, noticeText, postAction, postApprovedAnswer, postNoticeQuietly, postPrivately, postReply, moveAction,
} from './chat.js';
import { isPrivateRead, meetingWrites } from './instructions.js';
import { NOT_PERMITTED_PUBLIC } from './work-turn.js';
import { limitsOfCall, linesForModels, payerOf, policyCallOf, policyForLobby, turnPolicyOf, type MeetingAssistantPolicy, type PolicyCall } from './policy.js';
import { TurnOwner } from './turn/turn-owner.js';
import type { CatalogueRun } from './turn/act.js';
import { OwnerSession } from './turn/owner-session.js';
import type { TurnPolicy } from './turn/types.js';
import { VoicedTimeline } from './voiced.js';
import { OUT_RATE } from './mixer.js';
import { AssistantSpeech, VOICE_FRAME_MS, VoiceRelay, voiceChannel, type VoiceSink } from './voice.js';
import { floorOf, type FloorView } from './handsfree/surface.js';
import type { AudioIntake } from './audio-intake.js';
import type { TapArmer } from './media.js';
import { assistantAudio } from './audio-select.js';
import { findAddress, NAME_ALTERNATION, type DetectorEvent } from './detector.js';
import { assistantIntake } from './intake-select.js';
import { assistantStore } from './store-select.js';
import { callChatRuntime } from '../call-chat.js';
import { CEILING_WARNING_SECONDS, REQUESTS_WARNING_LEFT, assistantLimits } from './limits.js';
import { finishMinutes } from './minutes-service.js';
import { assistantSpend, currentListeningSecondsOf, listeningSecondsOf, settleFinished, type ReserveOutcome } from './spend.js';
import type { AssistantStore } from './store.js';
import type { LineIntake } from './intake.js';
import { canSpeakOnRecord } from './intake.js';
import { liveForced } from './live-flag.js';
import { mockTranscriptEnabled } from './transcript-source.js';
import { voiceProviderConfigured } from '../voice/openai.js';
import { MAX_NAMED, MAX_STATEMENT_CHARS, ProposalInputError, closeProposals, createProposal, onProposalConsented } from './proposals.js';
import { consentStatus, namedStatement, peopleSaid, resolvePeople, updateStatement, type PersonRole } from './named-people.js';
import type { RosterEntry } from './minutes.js';
import { hookProposalNotices, notifyOpenProposals } from './proposal-notify.js';
import { checkBeforeClaim, expireProposalTurn, finishProposal, startProposal, type ProposalRunDeps } from './proposal-run.js';
import { DecisionWatcher, defaultWatcherDeps } from './decision-watcher.js';
import { type LiveMeetingSession, type ProviderErrorInfo, type SayOptions } from './session.js';
import { trace } from './trace.js';
import { createListeningSide } from './handsfree/listening.js';
import { transcriptionMeter } from './usage-meter.js';
import { openAiTranscriberFactory } from '../voice/openai-transcribe.js';
import { type HandsfreeClock, type HandsfreeRun, type HeardLine, type ListeningSide } from './handsfree/types.js';
import { type SayOutcome, type SayResult, type SayWithheldWhy } from './approved-speech.js';
import { periodOf, periodRequests, sessionOf, type AssistantRecord, type AssistantTurn, type TurnKind, type TurnStatus } from './types.js';

export const READ_TURN_TTL_MS = 90_000;
export const WRITE_TURN_TTL_MS = 10 * 60_000;
/** How far back from a tool call the asker is looked for and the name lock reads (decision 3); the voice gate's prompt window too. */
/** A typed request while Milo is paused: said once per person per pause. */
export const TYPED_PAUSED_REPLY = `${ASSISTANT_NAME} is paused and did not take that. Ask again once it is listening.`;
const TYPED_MENTION = new RegExp(`(^|[^\\w])@(?:${NAME_ALTERNATION})\\b`, 'i');
/**
 * A call chat message that addresses the assistant: an @Milo mention, or the name as speech addresses it (detector.ts `findAddress`),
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
const voicedSince = (timeline: VoicedTimeline, fromMs: number): number =>
  timeline.intervals().reduce((sum, i) => sum + Math.max(0, i.endMs - Math.max(i.startMs, fromMs)), 0);
/** The most a tool call's arguments may weigh, as JSON, and the most a browser's result may weigh. */
export const MAX_ARGS_BYTES = 4096;
export const MAX_RESULT_BYTES = 16 * 1024;
const RECENT_TRANSCRIPT_MS = 5 * 60_000;
const RECENT_TRANSCRIPT_LINES = 60;

/** The gateway's in-process hand-off for a transient frame (lib/social-chat.ts); loaded on first use so a unit test needs no gateway. */
const defaultVoiceSink: VoiceSink = async (channel, frame) => (await import('../social-chat.js')).sendThreadFrame(channel, frame);
/** The hands-free floor as the call's viewers receive it (the shape of realtime-modules 0.150 `AssistantFloorFrame`). */
export interface AssistantFloorFrame { type: 'assistant-floor'; channel: string; handsfree: boolean; floor: FloorView['floor'] }
const defaultFloorSink = async (channel: string, frame: AssistantFloorFrame): Promise<boolean> => (await import('../social-chat.js')).sendThreadFrame(channel, frame);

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
   * The per-person listening side for one call (handsfree/listening.ts), used by the turn owner for a call whose policy has the turn
   * contract. Absent (or null for this call): nothing hears the call, and the invite fails.
   */
  handsfree?: (call: PolicyCall, clock: HandsfreeClock, roster: () => readonly string[]) => { listening: ListeningSide } | null;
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
interface CallRun {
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
 * Why a turn waiting on its asker was ended: its time ran out, Milo was paused or its session replaced under it, or Milo left the call
 * (dismissed, its time limit, a lost connection, the call ending) or the service restarted. Each cause has its own words, so nothing
 * that ended because Milo left is ever put on the asker.
 */
export type ExpiryCause = 'timeout' | 'paused' | 'replaced' | 'left' | 'dismissed' | 'limit' | 'lost' | 'restarted';
/** Why Milo's run stopped: the cause its open turns are ended with. */
export type StopReason = Extract<ExpiryCause, 'left' | 'dismissed' | 'limit' | 'lost'>;
export const EXPIRY_WORDS: Readonly<Record<ExpiryCause, { model: string; chat: (name: string) => string; card: string | null }>> = {
  timeout: { model: 'the person who asked is not available', chat: (n) => `${ASSISTANT_NAME} could not finish ${n}'s request because ${n}'s browser did not respond. Ask again.`, card: null },
  paused: { model: `${ASSISTANT_NAME} was paused`, chat: (n) => `${ASSISTANT_NAME} was paused before it could finish ${n}'s request. Ask again once it is listening.`, card: `${ASSISTANT_NAME} was paused before this was done. Ask again once it is listening.` },
  replaced: { model: `${ASSISTANT_NAME}'s session was restarted`, chat: (n) => `${ASSISTANT_NAME}'s session was restarted before it could finish ${n}'s request. Ask again.`, card: `${ASSISTANT_NAME}'s session was restarted before this was done. Ask again.` },
  left: { model: `${ASSISTANT_NAME} has left the call`, chat: (n) => `${ASSISTANT_NAME} left the call before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} left the call before this was done.` },
  dismissed: { model: `${ASSISTANT_NAME} was dismissed`, chat: (n) => `${ASSISTANT_NAME} was dismissed before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} was dismissed before this was done.` },
  limit: { model: `${ASSISTANT_NAME} reached its time limit`, chat: (n) => `${ASSISTANT_NAME} reached its time limit before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} reached its time limit before this was done.` },
  lost: { model: `${ASSISTANT_NAME} lost its connection`, chat: (n) => `${ASSISTANT_NAME} lost its connection before it could finish ${n}'s request.`, card: `${ASSISTANT_NAME} lost its connection before this was done.` },
  restarted: { model: `${ASSISTANT_NAME} was restarted`, chat: (n) => `${ASSISTANT_NAME} was restarted before it could finish ${n}'s request. Ask again once it is listening.`, card: `${ASSISTANT_NAME} was restarted before this ran. Ask again once it is listening.` },
};

/** A request the asker's role does not allow: the call reads the first line, the asker alone the second. */
export { NOT_PERMITTED_PUBLIC };
export const NOT_PERMITTED_PRIVATE = `${ASSISTANT_NAME} did not do that because it needs a permission your role here does not include. Someone who has it can ask ${ASSISTANT_NAME}, or an admin can help.`;
/** What a private read posts when the asker's browser sent no sentence of its own. */
export const PRIVATE_FALLBACK = 'Your answer is in your notifications.';
/** What a private read posts when it did not work. */
export const PRIVATE_FAILED = `${ASSISTANT_NAME} could not get that. Ask again.`;
export const PRIVATE_SAY_MAX = 600;
/** The call chat's line for a private read: who was answered, never what (audit B2). */
export const privatelyAnswered = (name: string): string => `Answered privately for ${name}.`;
/** How long the turn owner waits for the asker's browser to answer a read before it gives the floor back (a later answer is posted). */
export const OWNER_READ_WAIT_MS = 20_000;
/** The longest line the turn owner says for a read: two short sentences. */
export const OWNER_SAY_MAX = 300;
/** A read whose browser sent no sentence. */
export const OWNER_NOTHING_TO_SAY = `${ASSISTANT_NAME} looked it up, but there was nothing to say.`;
/** One plain-text line of at most `max` characters: control characters dropped, whitespace collapsed. */
const plainSentence = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const newId = (): string => randomBytes(5).toString('hex');
const capText = (v: unknown, n: number): string => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * The kind of a tool call. In a meeting every tool that changes anything goes through a card, whatever the voice catalogue's
 * `confirm` / `noConfirm` flags say (they are for one person's own dock): the catalogue marks a read-only tool with `kind: 'read'`,
 * so any other kind is a write. Decision 6's private list is the other exception.
 */
export function classifyCall(name: string, args: unknown): TurnKind | null {
  const tool = voiceTool(name);
  if (!tool) return null;
  if (meetingWrites(tool)) return 'write';
  return isPrivateRead(name, args) ? 'private-read' : 'read';
}

const KIND_LABELS: Readonly<Record<string, string>> = { 'work-item': 'work item', 'saved-search': 'saved search', 'access-request': 'access request' };

/** One argument value in words: scalars as they are, lists joined, nothing cut (the whole call is at most MAX_ARGS_BYTES). */
const argText = (v: unknown): string => (typeof v === 'string' ? v : String(v)).replace(/\s+/g, ' ').trim();

/** Every leaf of the arguments as `path: value`, so the card hides nothing the tool will receive (audit B7). */
function argLines(value: unknown, path: string, out: string[]): void {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    if (value.every((x) => x === null || typeof x !== 'object')) { if (value.length) out.push(`${path}: ${value.map(argText).join(', ')}`); return; }
    value.forEach((x, i) => argLines(x, `${path} ${i + 1}`, out));
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) argLines(v, path ? `${path} ${k}` : k, out);
    return;
  }
  out.push(`${path}: ${argText(value)}`);
}

/**
 * A human line and the detail lines for a write's card. Built from the catalogue's own names and the call's own arguments.
 * The detail lists EVERY argument the tool will receive, nested ones included: the asker confirms what they can read.
 * `title` is the record's own name for the card's headline, and `does` what confirming will do in plain words ("Creates a work item");
 * the card adds where it lands. Neither carries a tool name, an id or a `key: value` row.
 */
export function describeCall(name: string, args: unknown): { summary: string; detail: string[]; title?: string; does?: string } {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const fields = a['fields'] && typeof a['fields'] === 'object' && !Array.isArray(a['fields']) ? a['fields'] as Record<string, unknown> : {};
  const detail: string[] = [];
  // The record's own fields first, under their own names; then every other argument.
  argLines(fields, '', detail);
  for (const [k, v] of Object.entries(a)) if (k !== 'fields') argLines(v, k, detail);
  if (name === 'create') {
    const kind = capText(a['kind'], 40), title = capText(fields['title'] ?? fields['name'], 120);
    const label = KIND_LABELS[kind] ?? (kind || 'record');
    return { summary: `Create a ${label}${title ? ` titled "${title}"` : ''}`, detail, ...(title ? { title } : {}), does: `Creates a ${label}` };
  }
  if (name === 'set_status') {
    const status = capText(a['status'], 20), message = capText(a['message'], 120);
    return { summary: `Set your status to ${status || 'a new value'}${message ? `: ${message}` : ''}`, detail };
  }
  // Every other write is said from its own arguments: what will change, on what, to what. The catalogue's `says` line is a
  // sample sentence for the voice dock ("Approving the request"), so it is never the headline: a reject must read as a reject.
  if (name === 'update') return { summary: updateSummary(a, fields), detail };
  if (name === 'decide') return { summary: decideSummary(a), detail };
  if (name === 'queue_work') return { summary: queueSummary(a), detail };
  if (name === 'message') return { summary: messageSummary(a), detail };
  return { summary: 'Make the change that was asked for', detail };
}

/** A record a write names, in words: a name in quotes, a position as a position, a typed reference by its kind only. */
export function recordWords(ref: unknown): string {
  const r = capText(ref, 120);
  if (!r) return 'a record';
  if (/^\d{1,2}$/.test(r)) return `item ${r} of the last list`;
  if (r === 'report:program') return 'the program report';
  const typed = /^([a-z][a-z-]*):[^\s]+$/i.exec(r);
  if (typed) { const k = typed[1]!.toLowerCase(), label = REF_LABELS[k] ?? k.replace(/-/g, ' '); return `${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label}`; }
  return `"${r}"`;
}
const REF_LABELS: Readonly<Record<string, string>> = { ...KIND_LABELS, 'hitl-approval': 'pending transaction', 'review-item': 'standing grant', 'runbook-proposal': 'runbook proposal', request: 'access request', dm: 'direct message' };
const shortQuote = (v: unknown, n = 80): string => { const t = capText(v, 2000); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const STATUS_WORDS: Readonly<Record<string, string>> = { in_progress: 'in progress', in_review: 'in review' };
const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
function joinClauses(parts: string[]): string {
  const [first, ...rest] = parts;
  if (!first) return '';
  const tail = rest.map(lowerFirst);
  return tail.length ? `${first}${tail.length > 1 ? `, ${tail.slice(0, -1).join(', ')}` : ''} and ${tail.at(-1)}` : first;
}

/** An update in words: "Set "Runbook" to cancelled", "Assign "Runbook" to Ada", "Pause "Nightly digest"". */
function updateSummary(a: Record<string, unknown>, f: Record<string, unknown>): string {
  const what = recordWords(a['ref']);
  const parts: string[] = [];
  const status = capText(f['status'], 20);
  if (status) parts.push(`Set ${what} to ${STATUS_WORDS[status] ?? status.replace(/_/g, ' ')}`);
  const assignee = capText(f['assignee'], 120);
  if (assignee) parts.push(`Assign ${what} to ${/^me$/i.test(assignee) ? 'the person who asked' : assignee}`);
  const sprint = capText(f['sprint'], 80);
  if (sprint) parts.push(/^none$/i.test(sprint) ? `Take ${what} out of its sprint` : `Move ${what} to ${/^this$/i.test(sprint) ? 'the current sprint' : /^next$/i.test(sprint) ? 'the next sprint' : `the sprint "${sprint}"`}`);
  if (typeof f['paused'] === 'boolean') parts.push(`${f['paused'] ? 'Pause' : 'Resume'} ${what}`);
  const reviewed = capText(f['reviewed'], 10);
  if (reviewed) parts.push(`${reviewed === 'reject' ? 'Reject' : 'Accept'} the result of ${what}`);
  if (f['requeued'] === true) parts.push(`Run ${what} again`);
  if (typeof f['member'] === 'boolean') parts.push(`${f['member'] ? 'Join' : 'Leave'} ${what}`);
  if (f['read'] === true) parts.push(`Mark ${what} read`);
  if (f['publish'] === true) parts.push(`Publish ${what}`);
  if (capText(f['response'], 10) && !status) parts.push(`Answer ${what}`);
  return joinClauses(parts) || `Change ${what}`;
}

const DECIDE_VERBS: Readonly<Record<string, string>> = { approve: 'Approve', reject: 'Reject', accept: 'Accept', discard: 'Discard', deliver: 'Deliver', resolve: 'Resolve' };
/** A decision in words, the decision first: "Reject an access request" never reads as an approval. */
function decideSummary(a: Record<string, unknown>): string {
  const what = recordWords(a['ref']);
  const decision = capText(a['decision'], 20).toLowerCase();
  const option = capText(a['option'], 120);
  // A standing grant in an access review: approve keeps it, reject revokes it.
  const grant = /^review-item:/i.test(capText(a['ref'], 120));
  const verb = grant && decision === 'approve' ? 'Keep' : grant && decision === 'reject' ? 'Revoke' : DECIDE_VERBS[decision];
  if (!verb) return `Decide on ${what}`;
  return `${verb} ${what}${option ? ` with the option "${option}"` : ''}`;
}

const QUEUE_WORDS: Readonly<Record<string, (t: string) => string>> = {
  sweep: (t) => `Run the sweep ${t} now`,
  'bot-run': (t) => `Run the bot ${t} now`,
  pipeline: (t) => `Dry-run the runbook ${t}`,
  job: (t) => `Queue the job ${t}`,
  dispatch: (t) => `Dispatch ${t} to an agent`,
  'finding-promote': (t) => `Turn the finding ${t} into a job`,
  'finding-analyze': (t) => `Analyse the finding ${t}`,
  'change-rereview': (t) => `Review the change ${t} again`,
  'change-address': (t) => `Have an agent address the review comments on ${t}`,
  deck: (t) => `Build a status deck on ${t}`,
  summarize: (t) => `Summarise ${t}`,
  diagram: (t) => `Draw a diagram of ${t}`,
  doc: (t) => `Write a document from ${t}`,
  'assessment-run': (t) => `Score the dimensions of ${t}`,
  'draft-evidence': (t) => `Draft an evidence summary for ${t}`,
  'draft-followups': (t) => `Draft follow-ups for ${t}`,
};
/** Queued work in words, by what is queued and on what: "Build a status deck on "Payments"", never the sample sweep. */
function queueSummary(a: Record<string, unknown>): string {
  const kind = capText(a['kind'], 40);
  const rows = Array.isArray(a['rows']) ? a['rows'].filter((n): n is number => typeof n === 'number').slice(0, 10) : [];
  const target = rows.length && a['scope'] === 'this-page' ? `${rows.length === 1 ? 'row' : 'rows'} ${rows.join(', ')} of the page in view` : recordWords(a['target']);
  const base = (QUEUE_WORDS[kind] ?? ((t: string) => `Queue work on ${t}`))(target);
  const model = kind === 'dispatch' ? capText(a['model'], 40) : '';
  const focus = kind === 'deck' ? capText(a['focus'], 120) : '';
  return `${base}${model ? ` on ${model}` : ''}${focus ? `, covering ${focus}` : ''}`;
}

/** A message in words: where it goes and its first words. */
function messageSummary(a: Record<string, unknown>): string {
  const text = shortQuote(a['text']);
  const said = text ? `: "${text}"` : '';
  if (capText(a['thread'], 200)) return `Reply in the thread${said}`;
  const t = a['target'] && typeof a['target'] === 'object' && !Array.isArray(a['target']) ? a['target'] as Record<string, unknown> : {};
  const kind = capText(t['kind'], 10), to = capText(t['name'], 120);
  if (kind === 'dm' && to) return `Send ${to} a direct message${said}`;
  if (kind === 'team' && to) return `Post to the team ${to}${said}`;
  if (to) return `Post in #${to.replace(/^#/, '')}${said}`;
  return `Send a message${said}`;
}

/** A piece's session-relative times as offsets on the call's own timeline (CallRun.callStartedAt), never below 0. */
export function callOffsets(run: { sessionStartedAt: number; callStartedAt: number }, e: { startMs: number; endMs: number }): { startMs: number; endMs: number } {
  const shift = run.sessionStartedAt - run.callStartedAt;
  const startMs = Math.max(0, e.startMs + shift);
  return { startMs, endMs: Math.max(startMs, e.endMs + shift) };
}


export class AssistantRuntime {
  private readonly runs = new Map<string, CallRun>();
  /** Per call, the stops and leaves still finishing (a run's `stop`, a dismissal's follow-up): `settled` waits for them. */
  private readonly stopping = new Map<string, Set<Promise<void>>>();
  private readonly extending = new Map<string, Promise<void>>();
  private subscribedTo: LineIntake | null = null;
  private unsubscribeIntake: (() => void) | null = null;
  private unsubscribeLines: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(readonly deps: RuntimeDeps, private readonly opts: { tickMs?: number } = {}) {}

  private get store(): AssistantStore { return this.deps.store(); }
  get proposalDeps(): ProposalRunDeps {
    return {
      store: this.store, now: () => this.now(), rolesOf: this.deps.rolesOf, nameOf,
      actionAllowed: this.deps.actionAllowed ?? defaultActionAllowed, mayDecide: this.deps.mayDecide ?? defaultMayDecide,
    };
  }

  /** A proposal of the call became consented (or was taken over): make the executor's turn (proposal-run.ts). */
  async startProposal(callId: string, proposalId: string): Promise<AssistantTurn | null> {
    return startProposal(this.proposalDeps, callId, proposalId);
  }
  private now(): number { return this.deps.clock(); }
  private wait(ms: number): Promise<void> {
    return this.deps.wait ? this.deps.wait(ms) : new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });
  }

  isRunning(callId: string): boolean { const r = this.runs.get(callId); return !!r && !r.finished; }

  /**
   * Resolves true once the call has no run in this process, live or stopping, and no leave still finishing (its settlement and its audio
   * released); false when that takes longer than `timeoutMs` (wall clock). An invitation back waits for this before it books anything.
   * With `period`, a live run already serving that period or a later one does not count: it is a concurrent invitation back's, not one
   * that is leaving.
   */
  async settled(callId: string, timeoutMs: number, period?: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const pause = (ms: number) => new Promise<void>((resolve) => { const t = setTimeout(resolve, Math.max(0, ms)); t.unref?.(); });
    for (;;) {
      const pending = this.stopping.get(callId);
      const run = this.runs.get(callId);
      const leaving = !!run && (run.finished || period === undefined || run.period < period);
      if (!leaving && !pending?.size) return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      // A stop in flight is awaited; a live run whose record already left (its stop not begun yet) is looked at again shortly.
      await Promise.race([pending?.size ? Promise.allSettled([...pending]).then(() => undefined) : pause(25), pause(left)]);
    }
  }

  /** Without waiting: whether an earlier period's run (or its leave) is still finishing, as `settled` would wait for. The bar then says so. */
  stillLeaving(callId: string, period?: number): boolean {
    const run = this.runs.get(callId);
    return (!!run && (run.finished || period === undefined || run.period < period)) || !!this.stopping.get(callId)?.size;
  }

  /** Track `work` as a stop or leave of the call that is still finishing, until it ends (whatever the outcome). */
  private holdStopping(callId: string, work: Promise<void>): Promise<void> {
    let set = this.stopping.get(callId);
    if (!set) { set = new Set(); this.stopping.set(callId, set); }
    const tracked: Promise<void> = work.finally(() => {
      const current = this.stopping.get(callId);
      current?.delete(tracked);
      if (current && !current.size) this.stopping.delete(callId);
    });
    set.add(tracked);
    return tracked;
  }
  hasSession(callId: string): boolean { return !!this.runs.get(callId)?.session; }
  /** Tests and the dev route: the scripted session of a call, if that is what it has. */
  sessionOf(callId: string): LiveMeetingSession | null { return this.runs.get(callId)?.session ?? null; }

  // -------------------------------------------------------------------------------------------------------------
  // Lifecycle

  /**
   * Start the live session for a call. Throws when the session cannot start; nothing is left running then. A live run of the same period
   * makes this a no-op; a run that is stopping, one of another period, or a leave still finishing throws `RunStillStopping`.
   */
  async start(ctx: StartContext): Promise<void> {
    const existing = this.runs.get(ctx.callId);
    if (existing && !existing.finished && !this.stopping.get(ctx.callId)?.size && (ctx.period === undefined || ctx.period === existing.period)) return;
    if (existing || this.stopping.get(ctx.callId)?.size) throw new RunStillStopping(ctx.callId);
    this.watchIntake();
    const call: PolicyCall = { callId: ctx.callId, lobby: ctx.lobby ?? null, tenant: ctx.tenant };
    const run: CallRun = {
      ctx, call, policy: policyForLobby(call.lobby), period: ctx.period ?? 1, session: null, sessionStartedAt: 0, callStartedAt: this.now(), sessionNo: 0, pieceNo: 0, timeline: new VoicedTimeline(),
      typedPausedNoticed: new Set(), attendanceAt: -Infinity, heartbeatAt: -Infinity,
      heardAt: -Infinity, transcribedAt: -Infinity, watchFrom: this.now(), deaf: null, usageSeconds: 0, tokens: { input: 0, output: 0, cached: 0 },
      totals: { seconds: 0, input: 0, output: 0, cached: 0 }, stallReplacements: 0, voice: false, voiceHeld: false,
      relay: new VoiceRelay(ctx.callId, voiceChannel(ctx.callId), () => this.deps.voiceSink ?? defaultVoiceSink), playhead: 0, speech: new AssistantSpeech(), sessionKind: 'scripted', chain: Promise.resolve(), lineChain: Promise.resolve(), providerErrorCount: 0, echoLinesDropped: 0, providerErrors: [], finished: false,
      handsfree: false, owner: null, hfTurns: 0, floorSent: '', hfSeatsAt: -Infinity, hfGone: new Set(), ownerWaits: new Map(),
    };
    this.runs.set(ctx.callId, run);
    // The record's switch (a restarted call keeps it) and its period; read after the run is registered so two invites never both start.
    try {
      const record = await this.store.get(ctx.callId);
      run.voice = record?.voice === true;
      if (record) run.callStartedAt = record.invitedAt;
      if (record && ctx.lobby === undefined) { run.call = { ...call, lobby: record.lobby }; run.policy = policyForLobby(record.lobby); }
      if (ctx.period === undefined && record) run.period = periodOf(record);
    } catch { /* off, period 1 */ }
    // The call's policy is settled now: one with the turn contract is heard and answered by the turn owner for the run's whole life.
    run.handsfree = !!this.deps.handsfree && turnPolicyOf(run.policy) !== null;
    try { await this.openSession(run, []); } catch (e) { this.runs.delete(ctx.callId); throw e; }
    await this.openListening(ctx.callId);
    this.deps.watcher?.start(ctx.callId);
    this.armTimer();
  }

  /** A listening period begins (a no-op when one is open, or when there is no record yet: the invite writes it with the period open). */
  private async openListening(callId: string): Promise<void> {
    const record = await this.store.get(callId);
    if (record && record.state === 'listening' && sessionOf(record).listeningSince == null) await this.store.patchSession(callId, { listeningSince: this.now() });
  }

  /** The open listening period ends: its seconds join the total. With `period`, only while the record is still in that period. */
  private async closeListening(callId: string, period?: number): Promise<void> {
    const record = await this.store.get(callId);
    if (!record) return;
    if (period !== undefined && periodOf(record) !== period) return;
    const s = sessionOf(record);
    if (s.listeningSince == null) return;
    await this.store.patchSession(callId, { listeningSeconds: currentListeningSecondsOf(record, this.now()), listeningSince: null }, period !== undefined ? { period } : undefined);
  }

  async pause(callId: string): Promise<void> {
    const run = this.runs.get(callId);
    if (!run || run.finished) return;
    run.voiceHeld = true; this.dropVoice(run, true); // nothing is relayed (or held) from the moment a pause begins
    this.deps.watcher?.pause(callId); // no wait or check carries across a pause
    await this.serial(run, async () => { await this.closeSession(run, 'pause'); });
    await this.closeListening(callId, run.period);
  }

  async resume(callId: string): Promise<void> {
    const run = this.runs.get(callId);
    if (!run || run.finished) return;
    run.typedPausedNoticed.clear(); // a new listening stretch: each person is told again, once
    await this.serial(run, async () => {
      if (run.session) return;
      await this.openSession(run, await this.recentLines(callId));
    });
    run.voiceHeld = false;
    await this.openListening(callId);
  }

  /**
   * Dismissed or left: close the session, expire what is open (each with the words for `reason`), tell the spend settlement.
   * Idempotent; the first call's reason is the one used. Until it has finished (the settlement included) the call counts as stopping
   * (`settled`, `start`). What it writes on the record (the closed clock, the usage, the settlement) holds only while the record is still in
   * the run's period, so even a stop that ends after Milo was invited back cannot touch the newer period.
   */
  async stop(callId: string, reason: StopReason = 'left'): Promise<void> {
    const run = this.runs.get(callId);
    if (!run || run.finished) return;
    run.finished = true; this.dropVoice(run, true);
    this.deps.watcher?.stop(callId);
    // Whatever a step before it throws, the audio and the tap are released and the settlement is told: money is booked once, here.
    const guarded = async (step: () => Promise<void>): Promise<void> => {
      try { await step(); } catch (e) { console.warn('[meeting-assistant] stop step failed', (e as Error).message); }
    };
    await this.holdStopping(callId, (async () => {
      try {
        await guarded(() => this.serial(run, async () => { await this.closeSession(run, 'stop'); }));
        await guarded(() => this.expireOpenTurns(run, false, reason));
        await guarded(() => this.closeListening(callId, run.period));
      } finally {
        this.deps.audio?.detach(callId);
        if (this.runs.get(callId) === run) this.runs.delete(callId);
        if (!this.runs.size) this.disarmTimer();
        await this.deps.onFinished?.({
          callId, usageSeconds: run.totals.seconds, tokens: { input: run.totals.input, output: run.totals.output, cached: run.totals.cached }, sessionKind: run.sessionKind, period: run.period,
        });
      }
    })());
  }

  /**
   * What follows a pause or a dismiss, whoever caused it: the Pause or Dismiss button (the route) or "Milo, pause" / "Milo, leave"
   * said in the call (the intake moved the record). One path for both, so they cannot drift: the named notice in the chat, and for a
   * dismiss the open proposals closed and moved to the meeting page, the people they still need who are absent told, the run stopped
   * (its open requests ended as "dismissed"), the used minutes settled and the audio bindings dropped. `record` is the moved record.
   */
  async afterMove(callId: string, to: 'paused' | 'left', record: AssistantRecord, by: { userId: string; name?: string }): Promise<void> {
    const who = await nameOf(by.userId, by.name);
    if (to === 'paused') {
      await this.pause(callId);
      await postNoticeQuietly(callId, noticeText.paused(who));
      return;
    }
    // The whole leave counts as stopping until its last step: an invitation back waits for it (`settled`), so none of these steps runs
    // against the newer period; and each step that writes is conditional on the period that left anyway.
    const period = periodOf(record);
    await this.holdStopping(callId, (async () => {
      await postNoticeQuietly(callId, noticeText.dismissed(who, record.linesStored === 0), { leaving: true });
      await closeProposals(this.store, callId, record.leftAt ?? this.now()).catch(() => 0); // open proposals wait 72 hours on the meeting page
      await notifyOpenProposals(this.store, callId).catch(() => 0); // the people they still need who are not in the call are told, without the statement
      this.deps.intake().stop(callId);
      await this.stop(callId, 'dismissed');
      // No run in this process (it died): the used minutes are booked from the record. A settled record is left alone.
      await (await import('./reconcile.js')).settleFromRecord(callId, { store: () => this.store, clock: () => this.now(), period });
      const now = await this.store.get(callId).catch(() => null);
      if (!now || (now.state === 'left' && periodOf(now) === period)) this.deps.audio?.forget?.(callId);
    })());
  }

  async dispose(): Promise<void> {
    this.disarmTimer();
    this.unsubscribeIntake?.(); this.unsubscribeIntake = null; this.unsubscribeLines?.(); this.unsubscribeLines = null; this.subscribedTo = null;
    this.deps.watcher?.dispose();
    for (const id of [...this.runs.keys()]) {
      const run = this.runs.get(id)!;
      run.finished = true;
      try { await this.closeSession(run, 'stop'); } catch { /* shutting down */ }
      this.runs.delete(id);
    }
  }

  private serial(run: CallRun, fn: () => Promise<void>): Promise<void> {
    const next = run.chain.then(fn, fn);
    run.chain = next.catch(() => undefined);
    return next;
  }

  private watchIntake(): void {
    const intake = this.deps.intake();
    if (this.subscribedTo === intake) return;
    this.unsubscribeIntake?.();
    this.subscribedTo = intake;
    const offEvents = intake.onEvents((callId, events, applied) => this.onDetector(callId, events, applied));
    // A spoken dismiss: whoever holds a seat is recorded as present before the record becomes `left` (as the Dismiss button does).
    const offLeave = intake.onBeforeDismiss(async (callId) => { if (this.isRunning(callId)) await this.snapshotAttendance(callId); });
    // The call's family knows some requests whole by their words (its fixed phrases): those need no wait for more words.
    const offWhole = intake.onWholeRequest(async (callId, request) => {
      const run = this.runs.get(callId);
      return !!run && !run.finished && !!run.policy.wholeRequest && (await run.policy.wholeRequest(run.call, request));
    });
    this.unsubscribeIntake = () => { offEvents(); offLeave(); offWhole(); };
    this.unsubscribeLines?.();
    this.unsubscribeLines = this.deps.watcher ? intake.onStored((line) => { if (this.isRunning(line.callId)) this.deps.watcher?.onLine(line); }) : null;
  }

  private armTimer(): void {
    const ms = this.opts.tickMs ?? 1000;
    if (this.timer || ms <= 0) return;
    this.timer = setInterval(() => { void this.tick().catch((e: unknown) => console.warn('[meeting-assistant] tick failed', (e as Error).message)); }, ms);
    this.timer.unref?.();
  }
  private disarmTimer(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  // -------------------------------------------------------------------------------------------------------------
  // The session

  private async recentLines(callId: string) {
    const record = await this.store.get(callId);
    if (!record) return [];
    const lines = await this.store.lines(callId, Math.max(0, record.nextSeq - 1 - RECENT_TRANSCRIPT_LINES), RECENT_TRANSCRIPT_LINES);
    const floor = this.now() - RECENT_TRANSCRIPT_MS;
    // The context shows people by display name, whatever the source put in `speakerName`; only lines the policy lets models read.
    const recent = await linesForModels(record, lines.filter((l) => l.at >= floor));
    return Promise.all(recent.map(async (l) => (l.userId && (!l.speakerName || l.speakerName === l.userId) ? { ...l, speakerName: await nameOf(l.userId) } : l)));
  }

  private async openSession(run: CallRun, recent: Awaited<ReturnType<AssistantRuntime['recentLines']>>): Promise<void> {
    // Every call is heard and answered by the turn owner, which needs no speech-to-speech session: its slot holds a session that
    // opens nothing with the provider (turn/owner-session.ts), so nothing is kept alive or billed.
    const turnPolicy = run.handsfree ? turnPolicyOf(run.policy) : null;
    if (!turnPolicy) throw new Error('this call has no turn owner: its policy has no turn contract or no listening side is available');
    if (run.owner) await this.endHandsfree(run);
    const session: LiveMeetingSession = new OwnerSession();
    run.sessionNo += 1; run.pieceNo = 0; run.timeline = new VoicedTimeline();
    run.usageSeconds = 0; run.tokens = { input: 0, output: 0, cached: 0 };
    this.dropVoice(run, false);
    run.sessionKind = session.kind;
    run.session = session;
    run.sessionStartedAt = this.now();
    run.heartbeatAt = -Infinity; // the first tick writes one at once
    run.watchFrom = run.sessionStartedAt; // a new session is given its own minute
    const owner = turnPolicy ? this.startTurnOwner(run, turnPolicy) : null;
    // The mixer's clock starts with the session's: its frames are the provider's audio timeline, and the timeline below is fed on it.
    this.deps.audio?.attach(run.ctx.callId, {
      // The turn owner hears per person (the listening side); otherwise the room mix is what the session hears.
      append: (pcm) => { try { if (owner) owner.sink.append(pcm); else run.session?.appendAudio(pcm); } catch { /* the close handler reports it */ } },
      placed: (userId, pcm, atMs) => {
        run.heardAt = this.now();
        if (run.deaf?.kind === 'audio') run.deaf = null;
        run.timeline.feed(userId, pcm, OUT_RATE, atMs);
        owner?.sink.placed(userId, pcm, atMs);
      },
    });
  }

  /** Stop the turn owner and close its listening side (the session slot is closed by its own path). */
  private endHandsfree(run: CallRun): Promise<void> {
    const owner = run.owner;
    run.owner = null;
    if (owner) void this.pushFloor(run);
    return owner ? owner.close() : Promise.resolve();
  }

  /**
   * The turn owner for a session just opened (turn/turn-owner.ts): the per-person listening side, the call's relay, chat and stored
   * lines, and what "stop listening" and "leave" do (the same steps as the buttons). Null when no listening side is available.
   */
  private startTurnOwner(run: CallRun, policy: TurnPolicy): TurnOwner | null {
    const callId = run.ctx.callId;
    const clock: HandsfreeClock = {
      nowMs: () => this.now() - run.sessionStartedAt,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
    const sides = this.deps.handsfree?.(run.call, clock, () => run.ctx.roster) ?? null;
    if (!sides) { console.warn('[meeting-assistant] the turn owner is on but no listening side is available: nothing is heard'); return null; }
    const moved = async (to: 'paused' | 'left', by: string): Promise<void> => {
      if (to === 'left') await this.snapshotAttendance(callId);
      const change = to === 'paused' ? { from: ['listening'] as const, to } : { from: ['invited', 'listening', 'paused'] as const, to };
      const record = await this.store.transition(callId, { ...change, by, at: this.now() });
      if (record) await this.afterMove(callId, to, record, { userId: by });
    };
    const quietly = (p: Promise<void>): void => { void p.catch((err: unknown) => console.warn('[meeting-assistant] turn owner step failed', (err as Error).message)); };
    const owner = new TurnOwner({
      call: run.call, policy, clock, listening: sides.listening,
      relay: {
        push: (pcm, last) => this.sendVoice(run, pcm, last),
        clear: () => { run.relay.clear(); run.playhead = 0; run.speech.forgetUnheard(); },
      },
      voiceOn: () => run.voice && !run.voiceHeld && !run.finished,
      post: async (line) => { await postApprovedAnswer(callId, line.text, {}, line.askedBy ? { askedBy: line.askedBy, askedByName: await this.nameIn(run, line.askedBy) } : undefined); },
      onLine: (l) => { void this.onHeardLine(run, l); },
      nameOf: (userId) => nameOf(userId),
      onPause: (by) => quietly(moved('paused', by)),
      onLeave: (by) => quietly(moved('left', by)),
      act: { runCatalogue: (_c, by, name, args) => this.runCatalogueTurn(run, by, name, args) },
      // The request cap stops every turn before Decide is paid for, not only a catalogue tool's (ledger M-6, seam 6).
      admit: async () => !(await this.pastRequestCap(callId)),
      trace: (event, data) => trace(event, data as Parameters<typeof trace>[1]),
    });
    owner.on('state', () => { void this.pushFloor(run); });
    run.owner = owner;
    void this.pushFloor(run);
    return owner;
  }

  /**
   * Who has Milo's ear, pushed to every viewer of the call on its chat channel (realtime-modules `useAssistantFloor` applies it), only
   * when it changed. The channel guard decides who gets it: the call's admitted seats, and a candidate only on their own interview's call.
   * The floor routes (GET …/assistant/floor, the candidate's /milo/floor) stay the first read.
   */
  private async pushFloor(run: CallRun): Promise<void> {
    const view = await floorOf(run.finished ? null : run.owner, (id) => nameOf(id));
    const key = JSON.stringify(view);
    if (key === run.floorSent) return;
    run.floorSent = key;
    const frame: AssistantFloorFrame = { type: 'assistant-floor', channel: voiceChannel(run.ctx.callId), handsfree: view.handsfree, floor: view.floor };
    try { await (this.deps.floorSink ?? defaultFloorSink)(frame.channel, frame); } catch { /* the next change sends the whole floor again */ }
  }

  /** One frame of Milo's voice out to the call (the relay), with its playout and the echo guard's record. */
  private sendVoice(run: CallRun, pcm: Buffer, last: boolean): void {
    if (!run.voice || run.voiceHeld || run.finished || !run.session) return;
    // Playout: a frame plays once the frames before it have (a released burst plays over its length, not at the instant it went).
    const playAt = Math.max(this.now(), run.playhead);
    run.speech.noteFrame(playAt);
    run.playhead = playAt + VOICE_FRAME_MS;
    run.relay.push(pcm, last);
  }

  /**
   * A hands-free heard line (exact speaker, session ms): stored like a live piece, behind the earlier ones. Its caption id is unique
   * only within its listening side, which is new with every session (a pause, a replacement, an invitation back), so it is scoped to
   * the period and session here; the store keeps one row per caption id across the whole call (review 1, item 3).
   */
  private onHeardLine(run: CallRun, l: HeardLine): Promise<void> {
    run.transcribedAt = this.now(); run.deaf = null;
    const scope = `${run.period}.${run.sessionNo}`;
    const next = run.lineChain.then(async () => {
      run.pieceNo += 1;
      const outcome = await this.deps.intake().handle(run.ctx.callId, {
        userId: l.userId, text: l.text, at: l.at, ...callOffsets(run, l), captionId: l.captionId ? `${l.captionId}@${scope}` : `hf:${scope}:${run.pieceNo}`,
        ...(l.participantId ? { participantId: l.participantId } : {}), ...(l.speakerName ? { speakerName: l.speakerName } : {}),
      });
      trace('line', { piece: `hf:${run.sessionNo}:${run.pieceNo}`, seq: outcome.stored?.seq ?? null, userId: l.userId, startMs: l.startMs, endMs: l.endMs, stored: outcome.stored !== null, hf: true });
    });
    run.lineChain = next.catch((err: unknown) => { console.warn('[meeting-assistant] heard line failed', (err as Error).message); });
    return next;
  }

  /** Close the current session on purpose; fold its usage into the totals; expire reads that were waiting on it. */
  private async closeSession(run: CallRun, why: 'pause' | 'stop'): Promise<void> {
    // Paused or left: the audio token dies with the session, before anything else. Also with no session open (a replacement
    // under way when the ceiling is reached), so a tap never outlives the call's stop.
    this.deps.audio?.detach(run.ctx.callId);
    run.deaf = null; // a resume arms a new tap and opens a new session: any stall is watched afresh
    if (run.owner) await this.endHandsfree(run);
    const session = run.session;
    if (!session) return;
    run.session = null;
    try { await session.close(); } catch (e) { console.warn('[meeting-assistant] session close failed', (e as Error).message); }
    this.foldUsage(run);
    // A read waiting on its asker has no session to answer now; a write behind its card does not need one.
    if (why === 'pause') await this.expireOpenTurns(run, true, 'paused');
  }

  private foldUsage(run: CallRun): void {
    run.totals.seconds += run.usageSeconds; run.totals.input += run.tokens.input; run.totals.output += run.tokens.output; run.totals.cached += run.tokens.cached;
    run.usageSeconds = 0; run.tokens = { input: 0, output: 0, cached: 0 };
    void this.store.patchSession(run.ctx.callId, { sessionKind: run.sessionKind, usageSeconds: run.totals.seconds, tokensIn: run.totals.input, tokensOut: run.totals.output, tokensCached: run.totals.cached }, { period: run.period }).catch(() => undefined);
  }



  /**
   * The deaf watch replaced Milo's turn owner and the call still wants one: open a new one, counted on MAX_STALL_REPLACEMENTS.
   * A spent budget leaves through giveUp.
   */
  private async reopen(run: CallRun, reason: string): Promise<void> {
    const record = await this.store.get(run.ctx.callId);
    if (!record || record.state !== 'listening') return;
    if (run.stallReplacements >= MAX_STALL_REPLACEMENTS) { await this.giveUp(run); return; }
    run.stallReplacements += 1;
    console.warn(`[meeting-assistant] replacing session for ${run.ctx.callId} (${reason}), stall replacement ${run.stallReplacements}`);
    // The first attempt is at once; a failed one is retried after 1, 3 and 9 seconds (audit B9). The waits run OUTSIDE the
    // serial chain, so a pause or a dismiss is never held up behind them, and each attempt re-checks that it is still wanted.
    for (let attempt = 0; attempt <= REPLACEMENT_RETRY_MS.length; attempt += 1) {
      if (attempt > 0) await this.wait(REPLACEMENT_RETRY_MS[attempt - 1]!);
      if (run.finished || run.session) return;
      const now = await this.store.get(run.ctx.callId);
      if (!now || now.state !== 'listening') return;
      let opened = false;
      await this.serial(run, async () => {
        if (run.finished) return;
        if (run.session) { opened = true; return; }
        try { await this.openSession(run, await this.recentLines(run.ctx.callId)); opened = true; } catch (e) {
          console.warn('[meeting-assistant] replacement failed', (e as Error).message);
        }
      });
      if (opened || run.finished) return;
    }
    await this.giveUp(run);
  }

  /**
   * Close the turn owner on purpose and open a fresh one (a deaf call, `checkHearing`). Waiting reads expire, as for a pause. It is
   * counted on the stall budget, so a call that keeps coming back deaf ends in giveUp.
   */
  private async replaceSession(run: CallRun, reason: string): Promise<void> {
    let closed = false;
    await this.serial(run, async () => {
      const session = run.session;
      if (!session || run.finished) return;
      closed = true;
      run.session = null;
      this.deps.audio?.suspend(run.ctx.callId); // the tap stays; its audio waits for the new session
      try { await session.close(); } catch (e) { console.warn('[meeting-assistant] session close failed', (e as Error).message); }
      this.foldUsage(run);
      await this.expireOpenTurns(run, true, 'replaced');
    });
    if (closed && !run.finished) await this.reopen(run, reason);
  }

  /** Milo has no session and cannot get one: leave with a notice, stop intake and audio, settle spend and write the minutes (once). */
  private async giveUp(run: CallRun): Promise<void> {
    const callId = run.ctx.callId;
    await this.snapshotAttendance(callId);
    const done = await this.store.transition(callId, { from: ['listening'], to: 'left', by: 'system', at: this.now() });
    if (!done) return;
    await postNoticeQuietly(callId, `${ASSISTANT_NAME} lost its connection and has left this call.`, { leaving: true });
    this.deps.intake().stop(callId);
    this.deps.audio?.detach(callId);
    await this.stop(callId, 'lost');
  }

  // -------------------------------------------------------------------------------------------------------------
  // Milo's voice (package 7a)

  /** The call's voice switch changed (the route wrote the record first). Turning it off drops what is queued. */
  setVoice(callId: string, on: boolean): void {
    const run = this.runs.get(callId);
    if (!run) return;
    run.voice = on;
    if (!on) this.dropVoice(run, true);
  }

  /** What the voice relay did on this run: frames handed to the gateway, and frames dropped (no gateway, a burst, a pause). Zeros when no run. */
  /** Counts the people who hold a seat may see: provider errors this run has had (codes are never shown). */
  callStats(callId: string): { providerErrors: number; echoLinesDropped: number } {
    const run = this.runs.get(callId);
    return { providerErrors: run?.providerErrorCount ?? 0, echoLinesDropped: run?.echoLinesDropped ?? 0 };
  }

  /** Read-only, for the state view: true while this call's run has an open session, false while it is between sessions (a reconnect), null with no run here. */
  sessionOpen(callId: string): boolean | null {
    const run = this.runs.get(callId);
    if (!run || run.finished) return null;
    return run.session !== null;
  }

  voiceStats(callId: string): { voiceFramesRelayed: number; voiceFramesDropped: number } {
    const run = this.runs.get(callId);
    return { voiceFramesRelayed: run?.relay.relayed ?? 0, voiceFramesDropped: run?.relay.dropped ?? 0 };
  }



  /** Forget what Milo was about to say; with `relay`, also what is queued to go out (and its playout). */
  private dropVoice(run: CallRun, relay: boolean): void {
    if (relay) { run.relay.clear(); run.playhead = 0; }
    run.speech.forgetUnheard();
  }



  /**
   * Say words the SERVER holds aloud in this call through the turn owner's own mouth (interviews decision 9): an approved question,
   * a repeat of it, the time left, the one fixed refusal. The caller has already logged the words and posted them in the call chat.
   * `spoken` only when frames were relayed; `posted` (chat only) when the voice is off, Milo is paused or the line was not relayed;
   * `no-call` when Milo has no run in this call. Never throws.
   */
  async sayHeldText(callId: string, text: string, by: string): Promise<SayOutcome> {
    return (await this.sayHeldTextWhy(callId, text, by)).outcome;
  }

  /** `sayHeldText` with why the words were not relayed, for a caller that tells the asker (interviews' "Have Milo ask" receipt). */
  /** The call's hands-free run (hold press / release / cancel, the floor for the surface), or null when the call is not hands-free now. */
  handsfreeRun(callId: string): HandsfreeRun | null {
    const run = this.runs.get(callId);
    return run && !run.finished ? run.owner : null;
  }

  async sayHeldTextWhy(callId: string, text: string, by: string, _opts?: SayOptions): Promise<SayResult> {
    const run = this.runs.get(callId);
    if (!run || run.finished) return { outcome: 'no-call', why: null };
    const words = text.trim().slice(0, 1500);
    // The turn owner says server-held words through its own mouth (the caller has logged and posted them). With no turn owner
    // (paused, or between sessions) nothing can be said: paused says so.
    const off: SayWithheldWhy | null = !words ? 'empty' : !run.voice ? 'voice-off' : run.voiceHeld || !run.owner ? 'paused' : null;
    if (off || !run.owner) { trace('voice.approved', { decision: 'chat', why: off ?? 'paused' }); return { outcome: 'posted', why: off ?? 'paused' }; }
    const said = await run.owner.sayLine(words, by);
    return said.outcome === 'spoken' ? { outcome: 'spoken', why: null } : { outcome: 'posted', why: said.why === 'no-hold' ? 'refused' : said.why === 'stopped' ? 'not-relayed' : 'no-audio' };
  }

  /** A person's name in Milo's chat: the call family's own name for someone the directory does not know, else the directory's. */
  private async nameIn(run: CallRun, userId: string): Promise<string> {
    const own = run.policy.displayName ? await run.policy.displayName(run.call, userId).catch(() => null) : null;
    return own ?? nameOf(userId);
  }

  /**
   * Silent context for the call's live session (a pad's language or text changed: interviews/milo-tools `notePadChange`): what
   * its background agent works from next. Not news to speak about (no gate poke). False when Milo has no session in the call.
   */
  /** Is Milo answering in this call: its voice going out now? (The watcher waits while it is.) */
  assistantAnswering(callId: string): boolean {
    const run = this.runs.get(callId);
    return !!run && !run.finished && run.speech.speakingAt(this.now());
  }

  addSessionContext(callId: string, text: string): boolean {
    const run = this.runs.get(callId);
    if (!run || run.finished || !run.session) return false;
    return run.session.appendContext(text.slice(0, 6000));
  }




  // -------------------------------------------------------------------------------------------------------------
  // What the session says













  // -------------------------------------------------------------------------------------------------------------
  // The detector's requests (and pause or dismiss spoken in the call)

  private async onDetector(callId: string, events: DetectorEvent[], applied: ReadonlySet<DetectorEvent> = new Set()): Promise<void> {
    const run = this.runs.get(callId);
    if (!run) return;
    for (const e of events) {
      if (e.type === 'request') {
        // Hands-free: the rules judged this sentence as it was said (handsfree/rules.ts: a held answer is a `fixed` verdict, a
        // request is routed to the model), so the stored line's detector answers nothing; it still counts toward the cap below.
        await this.noticeRequestCap(callId);
      } else if (e.type === 'command') {
        // Only a command that moved the record is followed up (a repeat changes nothing and says nothing), through the same steps
        // as the buttons.
        if (!applied.has(e)) continue;
        const to = e.command === 'pause' ? 'paused' : 'left';
        const record = await this.store.get(callId);
        if (!record || record.state !== to) continue;
        await this.afterMove(callId, to, record, { userId: e.by });
      }
    }
  }

  /**
   * Past the cap Milo says so once and ignores further requests (the cap counts what the detector found); true when it is past. The
   * cap is per listening period, as each is paid for on its own: an invitation back starts a fresh count, and its notices can be said
   * again. A few requests before the cap is said once a period (the count only rises, so it equals that once).
   */
  private async noticeRequestCap(callId: string): Promise<boolean> {
    const record = await this.store.get(callId);
    if (!record) return false;
    if (await this.pastRequestCap(callId, record)) return true;
    if (periodRequests(record) === assistantLimits().maxRequests - REQUESTS_WARNING_LEFT) await postNoticeQuietly(callId, requestsLeftNotice(periodOf(record)));
    return false;
  }

  /** Is the call past its request cap this period? Past it, the cap notice is posted once (no "requests left" warning here). */
  private async pastRequestCap(callId: string, known?: AssistantRecord): Promise<boolean> {
    const record = known ?? await this.store.get(callId);
    if (!record || periodRequests(record) <= assistantLimits().maxRequests) return false;
    if (!sessionOf(record).limitNoticed) {
      await this.store.patchSession(callId, { limitNoticed: true });
      await postNoticeQuietly(callId, requestLimitNotice(periodOf(record)));
    }
    return true;
  }

  // -------------------------------------------------------------------------------------------------------------
  // A typed request in the call chat (after the message is stored; the caller never waits for this)

  /**
   * A seated person typed a message to Milo. On the turn owner it is the person's finished sentence. A session that takes text (the scripted one) gets it as the person's own
   * line, so the detector and the name lock treat it like speech; one that cannot (the real one) is told once per person
   * per listening stretch (again after a resume or an invitation back), in chat, that only spoken requests are heard. While
   * Milo is paused the person is told so, once per pause.
   */
  async onTypedMessage(callId: string, userId: string, text: string): Promise<void> {
    const run = this.runs.get(callId);
    if (!run || run.finished || !addressesAssistant(text)) return;
    const record = await this.store.get(callId);
    if (!record) return;
    if (record.state === 'paused') {
      if (run.typedPausedNoticed.has(userId)) return;
      run.typedPausedNoticed.add(userId);
      await postReply(callId, { text: TYPED_PAUSED_REPLY, askedBy: userId, askedByName: await this.nameIn(run, userId) });
      return;
    }
    if (!run.session || record.state !== 'listening') return;
    // The turn owner takes a typed request as the person's own finished sentence: the same role, name and Decide rules as speech,
    // and the answer is posted and said like any other line (ledger M-6 (c)).
    if (!run.owner) return;
    const atMs = this.now() - run.sessionStartedAt;
    await run.owner.sentence({ userId, sentenceId: `typed:${userId}:${atMs}`, text, startMs: atMs, endMs: atMs });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Tool calls






  /**
   * A catalogue tool the turn owner's Act chose (Work, Social), run as the meeting turn in the asker's browser: the same checks, turn
   * and card as a live session's call, with no session to answer. A write offers its card and says nothing (the card says what was
   * done once the asker confirms); a write that names someone else becomes a proposal; a private read goes to the asker's
   * notifications; a read waits up to OWNER_READ_WAIT_MS for the browser's sentence, which is the line Milo says. A read that comes
   * back later is posted to the chat instead.
   */
  private async runCatalogueTurn(run: CallRun, asker: string, name: string, args: Record<string, unknown>): Promise<CatalogueRun | null> {
    const { callId } = run.ctx;
    const record = await this.store.get(callId);
    if (!record || record.state !== 'listening' || !canSpeakOnRecord(record, asker)) return null;
    if (await this.pastRequestCap(callId, record)) return null;
    if (Buffer.byteLength(JSON.stringify(args)) > MAX_ARGS_BYTES) return null;
    const kind = classifyCall(name, args);
    if (!kind) return null;
    const askerName = await nameOf(asker);
    if (kind === 'write') {
      const said = peopleSaid(name, args);
      if (said === null) return null;
      if (said.length) {
        const found = await resolvePeople(said, asker, await this.rosterOf(record), this.deps.directory ?? defaultDirectory);
        // Nobody, or more than one person, by that name: refused, and counted like any refused call (ledger M-6, seam 7).
        if (!found.ok) { await this.store.bumpRefused(callId); return null; }
        if (found.others.length) return this.proposeNamedFor(run, asker, name, args, found.others);
      }
    }
    const now = this.now();
    const turnId = `t-${newId()}`;
    const actionId = kind === 'write' ? `a-${turnId}` : undefined;
    const turn: AssistantTurn = {
      turnId, callId, askedBy: asker, tool: { name, args }, kind, status: 'pending', ...(actionId ? { actionId } : {}),
      createdAt: now, expiresAt: now + (kind === 'write' ? WRITE_TURN_TTL_MS : READ_TURN_TTL_MS),
    };
    await this.store.createTurn(turn);
    trace('call.turn', { call: turnId, turn: turnId, kind, private: kind === 'private-read' });
    if (kind === 'write') {
      const { summary, detail, title, does } = describeCall(name, args);
      const posted = await postAction(callId, { actionId: actionId!, askedBy: asker, askedByName: askerName, summary, ...(title ? { title } : {}), ...(does ? { does } : {}), ...(detail.length ? { detail } : {}), tool: { name, argsDigest: hashToolArgs(args) } });
      if (posted) return { line: null };
      await this.store.moveTurn(callId, turnId, { from: ['pending'], to: 'expired' });
      return { line: `${ASSISTANT_NAME} could not offer that action.` };
    }
    return new Promise<CatalogueRun | null>((resolve) => {
      const timer = setTimeout(() => { if (run.ownerWaits.delete(turnId)) resolve({ line: null }); }, OWNER_READ_WAIT_MS);
      (timer as { unref?: () => void }).unref?.();
      run.ownerWaits.set(turnId, (line) => { clearTimeout(timer); run.ownerWaits.delete(turnId); resolve({ line }); });
    });
  }

  /** A turn owner's write that names someone other than the asker: their consent first, as a proposal (named-people.ts). */
  private async proposeNamedFor(run: CallRun, asker: string, name: string, args: Record<string, unknown>, others: ReadonlyArray<RosterEntry & { role: PersonRole }>): Promise<CatalogueRun | null> {
    if (others.length > MAX_NAMED) return { line: `${ASSISTANT_NAME} can ask at most ${MAX_NAMED} people at once.` };
    const people = await Promise.all(others.map(async (o) => ({ ...o, name: o.name && o.name !== o.userId ? o.name : await nameOf(o.userId) })));
    const base = name === 'update' ? updateStatement(args) : describeCall(name, args).summary;
    try {
      await createProposal(this.store, {
        callId: run.ctx.callId, tenant: run.ctx.tenant, statement: namedStatement(base, people, MAX_STATEMENT_CHARS),
        outcome: { kind: 'tool', name, args }, named: people.map((p) => p.userId), executor: asker, source: 'asked', askedBy: asker, at: this.now(),
      });
    } catch (err) {
      if (!(err instanceof ProposalInputError)) throw err;
      return { line: `${ASSISTANT_NAME} could not offer that.` };
    }
    return { line: consentStatus(people.map((p) => p.name)) };
  }

  /** Everyone who held a seat while Milo was in the call, everyone seated now and the inviter, by display name. */
  private async rosterOf(record: AssistantRecord): Promise<RosterEntry[]> {
    let seated: string[] = [];
    try { seated = (await callChatRuntime().seatedUsers(record.callId)).filter((u) => u.active).map((u) => u.userId); } catch { /* the seat roster is best effort here */ }
    const ids = [...new Set([...record.attendees, ...seated, record.invitedBy])];
    return Promise.all(ids.map(async (userId) => ({ userId, name: await nameOf(userId).catch(() => userId) })));
  }


  // -------------------------------------------------------------------------------------------------------------
  // The asker's browser: turns, results, card decisions

  /** The turns the browser of `userId` should run now: pending reads and running writes that have not expired and nobody has claimed. */
  async turnsFor(callId: string, userId: string): Promise<AssistantTurn[]> {
    const now = this.now();
    return (await this.store.listTurns(callId, { askedBy: userId, statuses: ['pending', 'running'] }))
      .filter((t) => t.expiresAt > now && t.claimId === undefined && ((t.kind === 'write') === (t.status === 'running')));
  }

  /**
   * One of the asker's browsers claims a turn before running it (audit B6): exactly one claim per turn, and only the asker may
   * make it. Null when the turn is not the caller's or unknown (a 404); `{ conflict }` when it is not runnable now, expired or
   * already claimed (a 409). The result must carry the returned `claimId`.
   */
  async claimTurn(callId: string, turnId: string, userId: string): Promise<{ turn: AssistantTurn } | { conflict: string } | null> {
    const turn = await this.store.getTurn(callId, turnId);
    if (!turn || turn.askedBy !== userId) return null;
    if (turn.proposalId && turn.status === 'running' && turn.claimId === undefined && turn.expiresAt > this.now()) {
      // A consented proposal: the executor's rights are checked again now, as they run it (and it must still be running this turn).
      const check = await checkBeforeClaim(this.proposalDeps, turn);
      if (!check.ok) {
        await this.store.moveTurn(callId, turnId, { from: ['running'], to: check.why === 'gone' ? 'expired' : 'declined' });
        return { conflict: check.why === 'gone' ? 'expired' : 'not allowed' };
      }
    }
    const claimed = await this.store.claimTurn(callId, turnId, { claimId: randomBytes(12).toString('hex'), claimedAt: this.now() }, this.now());
    if (claimed) return { turn: claimed };
    const now = (await this.store.getTurn(callId, turnId)) ?? turn;
    return { conflict: now.claimId !== undefined ? 'claimed' : now.expiresAt <= this.now() ? 'expired' : now.status === 'pending' && now.kind === 'write' ? 'waiting for confirmation' : now.status };
  }

  /**
   * The asker's browser finished a turn. `result.output` is already size-checked by the route. Null when the turn is not
   * the caller's, unknown, or no longer waiting for a result (answered once: a second result is a conflict).
   */
  async submitResult(callId: string, turnId: string, userId: string, result: { ok: boolean; claimId: string; output?: unknown; error?: string }):
    Promise<{ turn: AssistantTurn } | { conflict: TurnStatus | 'claim' } | null> {
    const turn = await this.store.getTurn(callId, turnId);
    if (!turn || turn.askedBy !== userId) return null;
    // Only the browser that claimed the turn can finish it (audit B6): no claim, or another claim, is a conflict.
    if (turn.claimId === undefined || turn.claimId !== result.claimId) return { conflict: 'claim' };
    const waiting: TurnStatus = turn.kind === 'write' ? 'running' : 'pending';
    if (turn.status !== waiting || turn.expiresAt <= this.now()) return { conflict: turn.status === waiting ? 'expired' : turn.status };
    const moved = await this.store.moveTurn(callId, turnId, { from: [waiting], to: result.ok ? 'done' : 'failed' });
    if (!moved) return { conflict: (await this.store.getTurn(callId, turnId))?.status ?? 'expired' };
    const run = this.runs.get(callId);
    if (turn.proposalId) {
      // A consented proposal: its card reads the proposal; nothing is said in the call or told to the session.
      await finishProposal(this.proposalDeps, turn, result);
      return { turn: moved };
    }
    if (turn.kind === 'write') {
      const text = result.ok ? capText((result.output as { say?: unknown } | null)?.say ?? 'Done.', 300) : capText(result.error ?? 'It did not work.', 300);
      if (turn.actionId) await moveAction(callId, turn.actionId, { from: ['waiting', 'confirmed'], to: result.ok ? 'done' : 'failed', by: userId, resultText: text }).catch(() => null);
      return { turn: moved };
    }
    // A read: its sentence is the line Milo says (a private one goes to the asker's notifications, unsaid). With nobody waiting on
    // it any more (its wait ran out, or Milo was paused), the line is posted for the asker instead.
    const ownerWait = run?.ownerWaits.get(turnId);
    const say = result.ok ? plainSentence((result.output as { say?: unknown } | null)?.say, turn.kind === 'private-read' ? PRIVATE_SAY_MAX : OWNER_SAY_MAX) : '';
    if (turn.kind === 'private-read') {
      // Decision 6, audit B2: the asker gets their own sentence privately; the call sees only that it was answered, never what.
      await postPrivately(callId, userId, { text: result.ok ? (say || PRIVATE_FALLBACK) : PRIVATE_FAILED }).catch(() => false);
      if (result.ok) await postReply(callId, { text: privatelyAnswered(await nameOf(userId)), askedBy: userId, askedByName: await nameOf(userId) }).catch(() => null);
      ownerWait?.(null);
      return { turn: moved };
    }
    const line = result.ok ? (say || OWNER_NOTHING_TO_SAY) : PRIVATE_FAILED;
    if (ownerWait) ownerWait(line);
    else await postReply(callId, { text: line, askedBy: userId, askedByName: await nameOf(userId) }).catch(() => null);
    return { turn: moved };
  }

  /** The asker confirmed or declined an action card (the decision route calls this after it moved the card). */
  async onDecision(callId: string, actionId: string, decision: 'confirm' | 'decline'): Promise<void> {
    const turn = (await this.store.listTurns(callId, { statuses: ['pending'] })).find((t) => t.actionId === actionId);
    if (!turn) return;
    if (decision === 'confirm') { await this.store.moveTurn(callId, turn.turnId, { from: ['pending'], to: 'running' }); return; }
    await this.store.moveTurn(callId, turn.turnId, { from: ['pending'], to: 'declined' });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Time

  /**
   * Expire every turn in any call whose time is up, whether or not a run is live in this process: after Milo left (the minutes'
   * `m-` cards) and after a restart there is no run, and the cards must still settle (audit M9).
   */
  async sweepTurns(limit = 200): Promise<number> {
    const due = await this.store.dueTurns(this.now(), limit);
    for (const t of due) await this.expireTurn(this.runs.get(t.callId) ?? null, t);
    return due.length;
  }

  /** Expire turns whose time is up; answers the reads that were waiting. Tests call this with a moved clock. */
  async tick(): Promise<void> {
    const now = this.now();
    for (const run of [...this.runs.values()]) {
      // One run's error is its own: the others still get their heartbeat, ceiling and expiry.
      try { await this.tickRun(run, now); } catch (e) { console.warn('[meeting-assistant] tick failed', (e as Error).message); }
    }
  }

  private async tickRun(run: CallRun, now: number): Promise<void> {
    if (run.finished) return;
    if (now - run.attendanceAt >= ATTENDANCE_EVERY_MS) { run.attendanceAt = now; await this.snapshotAttendance(run.ctx.callId); }
    if (run.owner && now - run.hfSeatsAt >= HANDSFREE_SEATS_EVERY_MS) { run.hfSeatsAt = now; await this.letLeaversGo(run); }
    if (now - run.heartbeatAt >= HEARTBEAT_EVERY_MS) await this.heartbeat(run);
    await this.checkCeiling(run);
    if (run.finished) return;
    await this.checkHearing(run, now);
    if (run.finished) return;
    const due = (await this.store.listTurns(run.ctx.callId, { statuses: ['pending', 'running'] })).filter((t) => t.expiresAt <= now);
    for (const t of due) await this.expireTurn(run, t);
  }

  /**
   * The deaf watchdog. Milo can sit in a call `listening` and hear nothing, silent and invisible: the tap stopped posting (its token
   * died, the media server dropped it), or audio flows and the session never gives a transcript of it. The watch applies only while a
   * session is open on real audio, Milo is not speaking, and someone who may be heard (the inviter, or a person who acknowledged)
   * holds an active seat; otherwise its minute starts again. A minute with no audio while the armer says the tap is up arms it again
   * (media.ts `rearm`; a tap still being made is the armer's own to report, after its own minute); a minute with no transcript that
   * held DEAF_VOICED_MS of voice replaces the session, counted on its own budget (MAX_STALL_REPLACEMENTS, never the dropped-socket
   * one), so a session that keeps coming back deaf ends in giveUp through `reopen`. The call is told once per stall, in words that
   * say which: audio not arriving (CANNOT_HEAR_NOTICE), or audio arriving with no words from it (NO_WORDS_NOTICE).
   *
   * "Voice" is the energy timeline (attribution.ts VoicedTimeline: frames over a slowly moving noise floor), not a speech detector:
   * steady loud non-speech can count. No real speech signal is available here: the Live API sends no
   * speech-started event (docs/voice/live-events.jsonl), and the media server's tap API reports no producer or voice activity.
   * A client-muted microphone sends silent frames (the hangout disables the track), which keep `heardAt` fresh and add no voice. A tap that still cannot be made a minute after it was armed again leaves
   * through giveUp; a tap that exists and carries nothing is a quiet room (every microphone off), and Milo stays.
   */
  private async checkHearing(run: CallRun, now: number): Promise<void> {
    const callId = run.ctx.callId;
    if (!run.session || !this.deps.audio || run.speech.speakingAt(now)) { run.watchFrom = now; return; }
    const audioDue = now - Math.max(run.heardAt, run.watchFrom) >= DEAF_AFTER_MS;
    const transcriptsDue = now - Math.max(run.transcribedAt, run.watchFrom) >= DEAF_AFTER_MS
      && voicedSince(run.timeline, now - DEAF_AFTER_MS - run.sessionStartedAt) >= DEAF_VOICED_MS;
    if (!audioDue && !transcriptsDue) return;
    const taps = audioDue ? await (this.deps.taps?.() ?? Promise.resolve(null)).catch(() => null) : null;
    if (audioDue && run.deaf?.kind === 'audio') {
      // Armed again a while ago and still nothing: leave once the tap could not be made for a whole minute and people wait to be heard.
      if (now - run.deaf.at >= DEAF_AFTER_MS && taps && taps.hearing(callId) !== 'ok' && await this.anyoneToHear(callId)) await this.giveUp(run);
      return;
    }
    // A tap the armer is still making (or has already said it cannot make) is the armer's to report: the watch starts once it says the tap is up.
    if (audioDue && taps && taps.hearing(callId) !== 'ok') { run.watchFrom = now; return; }
    const kind = audioDue && taps ? 'audio' : transcriptsDue ? 'transcripts' : null;
    if (kind === null) return;
    if (!(await this.anyoneToHear(callId))) { run.watchFrom = now; return; }
    if (run.finished || !run.session) return;
    run.watchFrom = now; // one recovery per stall: a tick that runs alongside this one does not act on it again
    const told = run.deaf !== null;
    if (kind === 'audio') {
      // Not armed against a media server here, or the media server still lists the tap (a quiet room, media.ts rearm): Milo stays as he is.
      if (!(await taps!.rearm(callId))) return;
      console.warn(`[meeting-assistant] no audio has reached ${callId} for a minute; arming its tap again`);
      run.deaf = { kind, at: now };
      if (!told) await postNoticeQuietly(callId, CANNOT_HEAR_NOTICE);
      return;
    }
    run.deaf = { kind, at: now };
    if (!told) await postNoticeQuietly(callId, NO_WORDS_NOTICE);
    await this.replaceSession(run, 'no transcript of the voices it hears');
  }

  /** Does someone Milo may hear (the inviter, or a person who acknowledged) hold an active seat? False when the record is not listening or the roster cannot be read. */
  private async anyoneToHear(callId: string): Promise<boolean> {
    const record = await this.store.get(callId);
    if (!record || record.state !== 'listening') return false;
    try {
      return (await this.seatsOf(callId)).some((u) => u.active && (u.userId === record.invitedBy || record.acked.includes(u.userId)));
    } catch { return false; }
  }

  private seatsOf(callId: string): Promise<Array<{ userId: string; active: boolean }>> {
    return this.deps.seats ? this.deps.seats(callId) : callChatRuntime().seatedUsers(callId);
  }

  /**
   * Write "this process was alive now" on the call's record, with the usage so far (the open session's included), so a boot that finds
   * the record still `listening` can close the listening period here and settle what was spent (audit M5). Best effort.
   */
  private async heartbeat(run: CallRun): Promise<void> {
    run.heartbeatAt = this.now();
    try {
      await this.store.patchSession(run.ctx.callId, {
        lastAliveAt: run.heartbeatAt, sessionKind: run.sessionKind,
        usageSeconds: run.totals.seconds + run.usageSeconds, tokensIn: run.totals.input + run.tokens.input,
        tokensOut: run.totals.output + run.tokens.output, tokensCached: run.totals.cached + run.tokens.cached,
      }, { period: run.period });
    } catch (e) { console.warn('[meeting-assistant] heartbeat failed', (e as Error).message); }
  }

  /** Shutdown: one last heartbeat for every live run, so the reconcile that follows closes each period at this moment. */
  async heartbeatAll(): Promise<void> { for (const run of [...this.runs.values()]) if (!run.finished) await this.heartbeat(run); }
  hasRuns(): boolean { return this.runs.size > 0; }
  callIds(): string[] { return [...this.runs.keys()]; }

  /** Everyone who holds an ACTIVE seat right now was present while Milo was (audit M1); departed rows are never counted. */
  /**
   * Hands-free: everyone whose seat is no longer active is let go once (`personLeft`: their transcription stream closes, their ring,
   * floor and queued sentence go). Holding a seat again clears that, and their next audio opens a lane as for anyone new.
   */
  private async letLeaversGo(run: CallRun): Promise<void> {
    let seats: Array<{ userId: string; active: boolean }>;
    try { seats = await this.seatsOf(run.ctx.callId); } catch { return; /* the seat roster is best effort here */ }
    const hf = run.owner;
    if (!hf || run.finished) return;
    for (const u of seats) {
      if (u.active) run.hfGone.delete(u.userId);
      else if (!run.hfGone.has(u.userId)) { run.hfGone.add(u.userId); hf.personLeft(u.userId); }
    }
  }

  private async snapshotAttendance(callId: string): Promise<void> {
    try { for (const u of await this.seatsOf(callId)) if (u.active) await this.store.attend(callId, u.userId); } catch { /* the seat roster is best effort here */ }
  }

  /** Five minutes before the ceiling, say so once; at the ceiling, leave with a notice (the listening time counts, a pause does not). */
  private async checkCeiling(run: CallRun): Promise<void> {
    const callId = run.ctx.callId;
    const record = await this.store.get(callId);
    if (!record || record.state !== 'listening') return;
    const limits = await limitsOfCall(policyCallOf(record));
    const s = sessionOf(record, limits.maxSeconds);
    const left = s.ceilingSeconds - listeningSecondsOf(record, this.now());
    if (left <= 0) {
      await this.snapshotAttendance(callId);
      const done = await this.store.transition(callId, { from: ['listening'], to: 'left', by: 'system', at: this.now() });
      if (!done) return;
      await postNoticeQuietly(callId, `${ASSISTANT_NAME} left because this call reached its ${Math.round(s.ceilingSeconds / 60)}-minute limit.`, { leaving: true });
      this.deps.intake().stop(callId);
      await this.stop(callId, 'limit');
    } else if (left <= CEILING_WARNING_SECONDS && !s.warned) {
      await this.store.patchSession(callId, { warned: true });
      // Said according to whether more time can still be added, and naming the inviter for the people who cannot extend.
      const canExtend = s.ceilingSeconds < limits.hardMaxSeconds;
      await postNoticeQuietly(callId, canExtend
        ? `${ASSISTANT_NAME} leaves in 5 minutes. Anyone who can invite ${ASSISTANT_NAME} can extend its time; if you can't, ask ${await nameOf(record.invitedBy)}.`
        : `${ASSISTANT_NAME} leaves in 5 minutes; this call cannot be extended further.`);
    }
  }

  /**
   * Add the default minutes to the call's ceiling, up to the hard maximum, and hold the money for them. Returns the new
   * ceiling, or why not: the call is over, the maximum is reached, or the inviter's budget refused the hold.
   */
  async extend(callId: string, by: { sub: string }, confirmOverUserBudget = false):
    Promise<{ ok: true; ceilingSeconds: number; addedSeconds: number } | { ok: false; why: 'no-assistant' | 'left' | 'at-maximum' } | { ok: false; why: 'refused'; refusal: Extract<ReserveOutcome, { ok: false }>['refusal'] }> {
    // Two extensions of one call at once would each read the same hold list and the later write would drop the other's hold id.
    const before = this.extending.get(callId) ?? Promise.resolve();
    const mine = before.then(() => this.extendOnce(callId, by, confirmOverUserBudget));
    const tail = mine.then(() => undefined, () => undefined);
    this.extending.set(callId, tail);
    void tail.then(() => { if (this.extending.get(callId) === tail) this.extending.delete(callId); });
    return mine;
  }

  private async extendOnce(callId: string, by: { sub: string }, confirmOverUserBudget: boolean):
    Promise<{ ok: true; ceilingSeconds: number; addedSeconds: number } | { ok: false; why: 'no-assistant' | 'left' | 'at-maximum' } | { ok: false; why: 'refused'; refusal: Extract<ReserveOutcome, { ok: false }>['refusal'] }> {
    const record = await this.store.get(callId);
    if (!record) return { ok: false, why: 'no-assistant' };
    if (record.state === 'left') return { ok: false, why: 'left' };
    const limits = await limitsOfCall(policyCallOf(record));
    const s = sessionOf(record, limits.maxSeconds);
    const next = Math.min(limits.hardMaxSeconds, s.ceilingSeconds + limits.maxSeconds);
    const added = next - s.ceilingSeconds;
    if (added <= 0) return { ok: false, why: 'at-maximum' };
    const payer = payerOf(record);
    const held = await assistantSpend().reserve({
      callId, tenant: record.tenant, inviterId: payer.actorId, initiativeId: payer.initiativeId, source: payer.source, seconds: added, part: s.extensions + 1,
      // Going past a budget is the budget owner's choice: only the person the hold is against (the inviter) can confirm it (audit M6).
      ...(confirmOverUserBudget && by.sub === payer.actorId ? { confirmOverUserBudget: true } : {}),
    });
    if (!held.ok) return { ok: false, why: 'refused', refusal: held.refusal };
    await this.store.patchSession(callId, { ceilingSeconds: next, warned: false, extensions: s.extensions + 1, holds: held.holdId ? [...s.holds, held.holdId] : s.holds });
    await postNoticeQuietly(callId, `${await nameOf(by.sub)} extended ${ASSISTANT_NAME}'s time by ${Math.round(added / 60)} minutes.`);
    return { ok: true, ceilingSeconds: next, addedSeconds: added };
  }

  private async expireOpenTurns(run: CallRun, readsOnly: boolean, cause: ExpiryCause): Promise<void> {
    for (const t of await this.store.listTurns(run.ctx.callId, { statuses: ['pending', 'running'] })) {
      if (!readsOnly || t.kind !== 'write') await this.expireTurn(run, t, cause);
    }
  }

  /**
   * Expire one turn and update its card. `run` is the call's live run, or null when there is none (Milo has left, or the server
   * restarted): the card is still settled, there is just no session to tell and no model call to answer (audit M9).
   */
  private async expireTurn(run: CallRun | null, turn: AssistantTurn, given: ExpiryCause = 'timeout'): Promise<void> {
    const callId = turn.callId;
    const moved = await this.store.moveTurn(callId, turn.turnId, { from: ['pending', 'running'], to: 'expired' });
    if (!moved) return;
    // A consented proposal's turn hands the proposal back to `consented`: its card says why; nothing is said in the call.
    if (turn.proposalId) { await expireProposalTurn(this.proposalDeps, turn); return; }
    const cause = run ? given : await this.causeWithoutRun(turn, given);
    const askerName = await nameOf(turn.askedBy);
    const why = EXPIRY_WORDS[cause];
    if (turn.kind === 'write') {
      if (turn.actionId) {
        // Claimed but no result: it may or may not have run, so the card must not say it did not (audit B6). Ended because Milo
        // left, was dismissed, hit its limit, lost its connection or was restarted: that cause, never the asker. Otherwise
        // confirmed but never claimed: the asker's browser was not there; never confirmed: nobody decided in time.
        const resultText = turn.claimId !== undefined ? `${ASSISTANT_NAME} could not confirm whether this was done. Check before trying again.`
          : why.card ?? (turn.status === 'running' ? `${askerName} confirmed this, but their browser was not available to run it.` : `${askerName} did not confirm this in time.`);
        await moveAction(callId, turn.actionId, { from: ['waiting', 'confirmed'], to: 'expired', by: 'system', resultText }).catch(() => null);
      }
      return;
    }
    // Posted even when Milo has just left (the record is already `left` by the time the run stops): the asker is told.
    await postReply(callId, { text: why.chat(askerName), askedBy: turn.askedBy, askedByName: askerName }, { leaving: true }).catch(() => null);
  }

  /**
   * A turn found due with no live run in this process: Milo left the call before it ended (a turn made before the leave), or the
   * service restarted under a call that is still on. A card offered after Milo left (the minutes' cards) keeps its own cause.
   */
  private async causeWithoutRun(turn: AssistantTurn, given: ExpiryCause): Promise<ExpiryCause> {
    if (given !== 'timeout') return given;
    const record = await this.store.get(turn.callId).catch(() => null);
    if (!record) return given;
    if (record.state === 'left') return turn.createdAt < (record.leftAt ?? Infinity) ? 'left' : given;
    return 'restarted';
  }

  // -------------------------------------------------------------------------------------------------------------
  // Mock-only: a tool call attributed by the caller (the dev route). Goes through every check above.

}

// -----------------------------------------------------------------------------------------------------------------

/** The org directory by display name, for a named person who never held a seat; empty when it cannot be read. */
async function defaultDirectory(): Promise<RosterEntry[]> {
  try { return (await listUsers()).map((u) => ({ userId: u.id, name: u.displayName })); } catch { return []; }
}

export async function defaultRolesOf(userId: string, tenant: string): Promise<string[]> {
  try { return (await getUser(userId))?.grants?.[tenant] ?? []; } catch { return []; }
}

async function defaultActionAllowed(userId: string, role: string, tenant: string, action: string): Promise<boolean> {
  const { isAllowed } = await import('../authz.js');
  return isAllowed({ sub: userId, role, tenant }, action);
}

/** The decide rule asked of the initiative for each of the person's roles; any one that may decide (and Cedar agrees) is enough. */
async function defaultMayDecide(userId: string, tenant: string, initiativeId: string): Promise<boolean> {
  const [{ mayDecideDecision }, { isAllowed }] = await Promise.all([import('../decision-authority.js'), import('../authz.js')]);
  for (const role of await defaultRolesOf(userId, tenant)) {
    const session = { sub: userId, role, tenant, grants: {}, iat: 0 } as unknown as Parameters<typeof mayDecideDecision>[0];
    const verdict = await mayDecideDecision(session, { projectId: initiativeId, participants: [] });
    if (verdict.ok && await isAllowed({ sub: userId, role, tenant }, 'DecideDecision', { decidesThis: verdict.decidesThis })) return true;
  }
  return false;
}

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
export function productionHandsfree(call: PolicyCall, clock: HandsfreeClock, _roster: () => readonly string[], hears: (callId: string, userId: string) => boolean = (c, u) => assistantAudio().hears(c, u)): { listening: ListeningSide } {
  return {
    listening: createListeningSide({ callId: call.callId, transcriber: openAiTranscriberFactory(), clock, consented: (userId) => hears(call.callId, userId), meter: transcriptionMeter(call.callId) }),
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
    handsfree: productionHandsfree,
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


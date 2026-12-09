// Shapes shared by the meeting assistant's store, intake and detector
// (docs/meeting-assistant-design.md). Words are stored, audio never is.

/**
 * invited -> listening <-> paused -> left. `left` is not final: anyone who may invite Milo can invite it back (left -> listening, one
 * conditional step, `AssistantStore.rejoin`), which starts another listening period on the same record (`session.periods`).
 */
export type AssistantState = 'invited' | 'listening' | 'paused' | 'left';

/** One finished caption, attributed to a person. `seq` is the call's own line counter, from 1. */
export interface TranscriptLine {
  callId: string;
  seq: number;
  /** The person heard; null when nobody's audio was voiced for the piece (unattributed: never used for the name lock). */
  userId: string | null;
  /** The media server's per-join participant id; the person is `userId`. */
  participantId: string;
  speakerName: string;
  text: string;
  /** Epoch milliseconds the caption ended (or arrived, when the source gave no time). */
  at: number;
  captionId: string;
  /** Offsets in ms within the call session, when the source knows them. */
  startMs?: number;
  endMs?: number;
  /** Everyone heard in this line when speech overlapped; `userId` is the primary speaker. Absent: just `userId`. */
  speakers?: string[];
}

/** A request the detector found, waiting for the brain (package 4). */
export interface PendingRequest {
  id: string;
  askedBy: string;
  text: string;
  lines: number[];
  startedAt: number;
  endedAt: number;
}

/** Why Milo left (AssistantRecord `leftReason`). */
export type LeftReason = 'call-ended';

export interface AssistantRecord {
  callId: string;
  tenant: string;
  /** The call's lobby name, from the call store (e.g. `orgiq:initiative:p-auth`). */
  lobby: string;
  /** Set when the lobby is an initiative page. */
  initiativeId: string | null;
  state: AssistantState;
  invitedBy: string;
  invitedAt: number;
  pausedBy: string | null;
  leftAt: number | null;
  leftBy: string | null;
  /**
   * Why Milo left, where its leaving says more than who: `call-ended` is the call ending under it (minutes-service `onCallEnded`,
   * `leftBy` 'system'), so a room can say "Milo left when the call dropped" instead of guessing. Null for any other leave, and
   * absent on a record written before it.
   */
  leftReason?: LeftReason | null;
  /** People who have acknowledged the transcription notice (the inviter does by inviting). */
  acked: string[];
  /** Everyone who held a seat while the assistant was in the call; the transcript is theirs. */
  attendees: string[];
  /** Seat holders at the moment of the invite: the people who still owe an ack. */
  presentAtInvite: string[];
  requests: number;
  linesStored: number;
  /** The next transcript line number. */
  nextSeq: number;
  pendingRequests: PendingRequest[];
  /** Milo speaks aloud in this call (package 7a). Off by default; a record written before it reads as off. */
  voice?: boolean;
  /** The live session's bookkeeping (package 4a); absent on a record written before it, read as the defaults. */
  session?: AssistantSession;
}

/** What the live session and its money need to survive a restart; one JSONB column. Reads fill any missing field. */
export interface AssistantSession {
  /** Tool calls the server refused (no asker, name not said, not allowed for the asker). */
  refusedCalls: number;
  /**
   * Milo is paused for budget (audit C-3): the payer's money could not cover the next turn, so nothing is decided and nobody's speech
   * is transcribed until the payer goes ahead past their budget or the budget returns. Absent: no.
   */
  budgetPaused?: boolean;
  /** How many people the call's envelope covers the transcription of (the invite's seated people, plus any later holds). Absent: `presentAtInvite`. */
  heldPeople?: number;
  /** How many holds were taken for people who joined after the invite; names the next one (`ma:<callId>:join<n>`). */
  joinHolds?: number;
  /** Listening seconds in finished listening periods; the open one is `listeningSince`. */
  listeningSeconds: number;
  /** Listening seconds of earlier settled periods of this call (a restart settled them and a resume started again); the ceiling counts them. */
  settledListeningSeconds: number;
  /** Epoch ms the current listening period began; null while paused, invited or left. */
  listeningSince: number | null;
  /** Listening time allowed for this call, extended by `extend`. */
  ceilingSeconds: number;
  /** The five-minute warning went out for the current ceiling. */
  warned: boolean;
  /** The request cap notice went out in the current period (an invitation back clears it: the cap counts per period). */
  limitNoticed: boolean;
  /** The call's request count when the current period began (each period's requests are capped on their own; `requests` stays the call's total). */
  requestsBefore?: number;
  /** Sessions started after the first because one closed unexpectedly or Milo resumed. */
  replacements: number;
  /** Spend hold ids of the extensions (the invite's own hold is settled by the ledger row and needs no id here). */
  holds: string[];
  /** How many times the ceiling was extended; names the next extension's hold. */
  extensions: number;
  /** Provider seconds and backend tokens from finished sessions, for the settlement. */
  usageSeconds: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  /** The ledger has been written. */
  settled: boolean;
  /** SHA-256 (base64url) of the live audio sink token while one is valid; null when dead. The plain token is never stored. */
  sinkTokenHash?: string | null;
  /** The last moment this process was known to be alive while the call listened (the orchestrator's tick, at most every 30 s); the boot reconcile closes an open listening period here (audit M5). */
  lastAliveAt?: number;
  /** The media channel the call's tap was armed on, so a later boot can delete a tap that outlived the process. Empty once deleted. */
  channelArn?: string;
  /** Which ledger part the current settlement books under: 0 for the invite's own hold, then the part of the fresh hold a resume after a settlement reserved. */
  ledgerPart?: number;
  /** Which kind of session ran, persisted so a settlement after a restart prices the figures the way the live one would. */
  sessionKind?: 'openai' | 'scripted';
  /** Media participant ids people bound to themselves (id -> user id). */
  participants?: Record<string, string>;
  /** Audio chunks dropped because their participant id is bound to nobody, or their person had not acknowledged, or arrived late. */
  unmappedChunks?: number;
  unackedChunks?: number;
  lateChunks?: number;
  /** When the current period began: absent for the first (it began at `invitedAt`), set by each rejoin. */
  periodFrom?: number;
  /** The earlier periods of this call, oldest first: who invited Milo, when it came and when it left, and who dismissed it ('system' for its own leaving). */
  periods?: AssistantPeriod[];
  /** The ledger part the current period began on (absent for the first: part 0); each rejoin sets it, and the closed period keeps it as `part`. */
  periodPart?: number;
  /** Everyone who acknowledged in an earlier period of this call: an invitation back starts `acked` again, never this (absent until then). */
  ackedEver?: string[];
  /** When the call's words were erased (the inviter's delete, or retention): the record is never joined again. Written in the erase's own step. */
  erasedAt?: number;
}

/** One closed period of Milo in a call, kept when it is invited back (the record's own fields then describe the new period). */
export interface AssistantPeriod {
  invitedBy: string; from: number; leftAt: number; leftBy: string | null;
  /** The ledger part the period began on (its listening rows book under it and any later part until the next period's); absent on older records. */
  part?: number;
  /** Who acknowledged in that period (its inviter did by inviting); absent on periods closed before this was kept. */
  acked?: string[];
}

export const newAssistantSession = (ceilingSeconds: number): AssistantSession => ({
  refusedCalls: 0, listeningSeconds: 0, settledListeningSeconds: 0, listeningSince: null, ceilingSeconds, warned: false, limitNoticed: false, replacements: 0,
  holds: [], extensions: 0, usageSeconds: 0, tokensIn: 0, tokensOut: 0, tokensCached: 0, settled: false,
  sinkTokenHash: null, participants: {}, unmappedChunks: 0, unackedChunks: 0, lateChunks: 0,
});

/** The record's session bookkeeping with defaults for anything missing. */
export const sessionOf = (record: Pick<AssistantRecord, 'session'>, fallbackCeilingSeconds = 3600): AssistantSession =>
  ({ ...newAssistantSession(fallbackCeilingSeconds), ...(record.session ?? {}) });

/** Requests found in the current period only: the per-call cap counts each listening period on its own, since each is paid for on its own. */
export const periodRequests = (record: Pick<AssistantRecord, 'requests' | 'session'>): number => Math.max(0, record.requests - (record.session?.requestsBefore ?? 0));

/** Whether someone acknowledged Milo in an earlier period of this call (its inviter included). */
export const ackedBefore = (record: Pick<AssistantRecord, 'session'>, userId: string): boolean =>
  (record.session?.periods ?? []).some((p) => p.invitedBy === userId || (p.acked ?? []).includes(userId));

/** Which period of Milo in this call the record describes now: 1 for the first, one more for each invitation back. */
export const periodOf = (record: Pick<AssistantRecord, 'session'>): number => (Array.isArray(record.session?.periods) ? record.session.periods.length : 0) + 1;

export type TurnKind = 'read' | 'write' | 'private-read';
export type TurnStatus = 'pending' | 'running' | 'done' | 'failed' | 'declined' | 'expired';

/**
 * One tool call that became work for the asker's browser. A read waits in `pending` until the asker's browser posts
 * its result. A write waits in `pending` behind its card and becomes `running` only when the asker confirms; the
 * browser runs only `pending` reads and `running` writes.
 */
export interface AssistantTurn {
  turnId: string;
  callId: string;
  askedBy: string;
  tool: { name: string; args: unknown };
  kind: TurnKind;
  status: TurnStatus;
  actionId?: string;
  createdAt: number;
  expiresAt: number;
  /** Set when one of the asker's browsers claimed the turn to run it (audit B6); a claimed turn is not listed again and takes its result only with this id. */
  claimId?: string;
  claimedAt?: number;
  /** Set when the turn runs a consented proposal (proposal-run.ts): its result closes that proposal, and its expiry hands it back to `consented`. */
  proposalId?: string;
}

/** What a transcript source hands the intake. `userId` is already a person; `participantId` may be empty. */
export interface RawLine {
  /** The person; null for a piece nobody's audio was voiced for. */
  userId: string | null;
  text: string;
  at?: number;
  captionId?: string;
  participantId?: string;
  speakerName?: string;
  startMs?: number;
  endMs?: number;
  speakers?: string[];
  /** The live session's provider ended the speaker's turn with this line (never stored; the request detector closes on it). */
  turnEnded?: boolean;
}

/** An action Milo offered in the call chat (package 2 records the decision; running the tool is package 4). */
export interface AssistantAction {
  callId: string;
  actionId: string;
  /** The chat message that carries the card; status changes update that message. */
  messageId: string;
  askedBy: string;
  toolName: string;
  argsDigest: string;
  status: 'waiting' | 'confirmed' | 'declined' | 'expired' | 'done' | 'failed';
  createdAt: number;
  /** Who moved it out of `waiting`, and when (the asker, for confirm and decline). */
  decidedBy: string | null;
  decidedAt: number | null;
  resultText: string | null;
}

/**
 * A proposal (docs/meeting-consent-design.md): something people in the call appear to have agreed, waiting for their explicit consent.
 * open -> consented -> running -> done | failed, or objected, dismissed, expired. The rule is in proposals.ts.
 */
export type ProposalState = 'open' | 'consented' | 'running' | 'done' | 'failed' | 'objected' | 'dismissed' | 'expired';
export type ProposalSource = 'watcher' | 'asked' | 'dev';
/** What runs once consented, frozen at creation: record a decision on the initiative, or one tool call in the executor's browser. */
export type ProposalOutcome =
  | { kind: 'decision'; initiativeId: string | null }
  | { kind: 'tool'; name: string; args: unknown };

/** One person's current answer. Withdrawing removes it. An objection's reason is shown to everyone in the call. */
export interface ProposalResponse {
  userId: string;
  response: 'consent' | 'object';
  /** One line, at most 200 characters; objections only. */
  reason: string | null;
  at: number;
}

/**
 * The latest attempt to run a consented proposal. While `running`, `turnId` is the executor's turn. Done, `title` and `href` name
 * what was made (`href` only for a decision record). Failed, or handed back to `consented` (the executor may not run it, or their
 * browser was not there), `note` is one sentence the card shows.
 */
export interface ProposalRun {
  turnId: string | null;
  /** The executor it ran (or was to run) for. */
  by: string;
  at: number;
  title: string | null;
  href: string | null;
  note: string | null;
  /** A decision record's state as it was made: decided, or waiting for the initiative owner's decision. */
  recordedAs?: 'decided' | 'waiting';
  /** Closed because someone raised it again: the new proposal's id. */
  raisedAs?: string;
}

export interface Proposal {
  id: string;
  callId: string;
  tenant: string;
  /** At most 280 characters. Shown, never executed. */
  statement: string;
  outcome: ProposalOutcome;
  /** sha256 of the outcome as canonical JSON (the action card's digest); the outcome never changes after creation. */
  argsDigest: string;
  /** People the outcome names (assignee, decider): each must consent. */
  named: string[];
  /** The person whose browser runs it: must consent. Another consenter takes it over by consenting again as executor while it is `consented`. */
  executor: string;
  source: ProposalSource;
  /** Who asked Milo for it (an asked write); null when Milo raised it from what it heard. */
  askedBy?: string | null;
  /** Transcript line numbers the proposal rests on. */
  evidence: number[];
  state: ProposalState;
  responses: ProposalResponse[];
  /** Who marked it "Not a decision". */
  dismissedBy: string | null;
  createdAt: number;
  updatedAt: number;
  /** End of the call + 72 hours; null while the call goes on. */
  expiresAt: number | null;
  /** The latest attempt to run it (proposal-run.ts); null until it was first consented. */
  run: ProposalRun | null;
  /** Bumped by every change; a write names the version it read, so two responses at once never lose one. */
  version: number;
}

/** An action item in the minutes. The owner is set only when the SERVER matched a roster display name exactly. */
export interface MinutesActionItem {
  text: string;
  ownerUserId?: string;
  ownerName?: string;
  /** Already done in the call (a write the owner confirmed and ran), so nothing is offered for it. */
  done?: boolean;
  /** The work item made for it from the meeting page (the server created it and stored its id), once; absent on older records. */
  workItemId?: string;
  /** When it is due, in the words the meeting used ("Friday", "the 14th"), or an ISO date; absent when nobody said. */
  due?: string;
}

/** Who wrote the minutes: the scripted rules (mock world), the provider's text model, or nobody (transcript only). */
export type MinutesWriterKind = 'scripted' | 'openai' | 'none';

/**
 * The notes left behind when the assistant leaves (package 5). One per call. `deleted` marks a tombstone: the inviter
 * deleted the record, its content is gone, and the call is never summarised again. Same retention as transcript lines.
 */
export interface MinutesRecord {
  callId: string;
  tenant: string;
  lobby: string;
  initiativeId: string | null;
  callName: string;
  startedAt: number;
  endedAt: number;
  invitedBy: string;
  attendees: string[];
  summary: string;
  decisions: string[];
  actionItems: MinutesActionItem[];
  topics: string[];
  /** Questions the meeting raised and did not settle (absent on older records). */
  openQuestions?: string[];
  /** Someone edited the minutes in place: who and when (the last edit). */
  editedBy?: { userId: string; at: number } | null;
  lineCount: number;
  /** The writer saw only part of the transcript (said plainly in the summary too). */
  truncated: boolean;
  writer: MinutesWriterKind;
  createdAt: number;
  deleted?: { at: number; by: string };
  /** Writer runs made for this call (each may cost model money); absent on an older row, read as 1 when a writer ran. Hard caps in minutes-service.ts. */
  attempts?: number;
  /** No draft, but a writer can run again (it failed or the budget refused it); false when no writer exists in this deployment. */
  retryable?: boolean;
  /** When the attendees were told the minutes are ready (the bell), once per writing; null or absent until then. An addition sets it back to null. */
  notifiedAt?: number | null;
  /** The last transcript line the minutes cover; absent on a record written before it (then the lines up to `endedAt`). */
  throughSeq?: number;
  /** How many times Milo added a later period of the call to these minutes. */
  additions?: number;
  /** A later period's addition failed or its budget refused it: the minutes stand as they are and the addition is tried again. */
  additionOwed?: boolean;
  /** Writer runs made for the owed addition (capped like `attempts`, counted apart from them); 0 or absent when none is owed. */
  additionAttempts?: number;
}

// Opening, pausing, resuming, replacing and stopping a call's run, and its voice and floor.
// One layer of the meeting assistant's runtime, split out of orchestrator.ts (M-7): the class chain is call-lifecycle → call-lines →
// tool-turns → call-watch, and orchestrator.ts's `AssistantRuntime` is the last of it.
import { ASSISTANT_NAME } from './chat-types.js';
import { nameOf, noticeText, postApprovedAnswer, postNoticeQuietly } from './chat.js';
import { linesForModels, payerOf, policyForLobby, turnPolicyOf, type PolicyCall } from './policy.js';
import { TurnOwner } from './turn/turn-owner.js';
import { OwnerSession } from './turn/owner-session.js';
import { refusalOfTurnHold, type TurnHold, type TurnPolicy } from './turn/types.js';
import { VoicedTimeline } from './voiced.js';
import { OUT_RATE } from './mixer.js';
import { AssistantSpeech, VOICE_FRAME_MS, VoiceRelay, voiceChannel } from './voice.js';
import { floorOf } from './turn/surface.js';
import { assistantSpend, currentListeningSecondsOf, listeningSecondsOf, type ReserveOutcome } from './spend.js';
import { refusedAsOf, type RefusedAs } from '../spend-refusal.js';
import { FLEET_SCOPE } from '../fleet-switches.js';
import type { AssistantStore } from './store.js';
import type { LineIntake } from './intake.js';
import { closeProposals } from './proposals.js';
import { notifyOpenProposals } from './proposal-notify.js';
import { startProposal, type ProposalRunDeps } from './proposal-run.js';
import { type LiveMeetingSession, type SayOptions } from './session.js';
import { trace } from './trace.js';
import { deafListening, type HandsfreeClock, type HandsfreeRun, type HeardLine } from './turn/listening-types.js';
import { type SayOutcome, type SayResult, type SayWithheldWhy } from './approved-speech.js';
import { periodOf, sessionOf, type AssistantRecord, type AssistantTurn } from './types.js';
import { MAX_STALL_REPLACEMENTS, REPLACEMENT_RETRY_MS, RECENT_TRANSCRIPT_MS, RECENT_TRANSCRIPT_LINES, defaultVoiceSink, type AssistantFloorFrame, defaultFloorSink, type StartContext, RunStillStopping, type RuntimeDeps, type CallRun, type PauseCause } from './call-run.js';
import { callOffsets, type ExpiryCause, type StopReason } from './call-words.js';
import type { DetectorEvent } from './request-counter.js';
import type { CatalogueRun } from './turn/act.js';
import { defaultActionAllowed, defaultMayDecide } from './runtime-defaults.js';

/** A hold tried again: taken, or refused with its kind, the chokepoint's answer and (a late joiner's) what the pause records. */
export type HoldTry = { ok: true } | { ok: false; as: RefusedAs; refusal: { status: number; body: unknown; headers?: Record<string, string> } | null; cause?: PauseCause };

export abstract class CallLifecycle {
  protected readonly runs = new Map<string, CallRun>();
  /** Per call, the stops and leaves still finishing (a run's `stop`, a dismissal's follow-up): `settled` waits for them. */
  protected readonly stopping = new Map<string, Set<Promise<void>>>();
  protected readonly extending = new Map<string, Promise<void>>();
  protected subscribedTo: LineIntake | null = null;
  protected unsubscribeIntake: (() => void) | null = null;
  protected unsubscribeLines: (() => void) | null = null;
  protected timer: ReturnType<typeof setInterval> | null = null;

  constructor(readonly deps: RuntimeDeps, protected readonly opts: { tickMs?: number } = {}) {}

  protected get store(): AssistantStore { return this.deps.store(); }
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
  protected now(): number { return this.deps.clock(); }
  protected wait(ms: number): Promise<void> {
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
  protected holdStopping(callId: string, work: Promise<void>): Promise<void> {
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
      totals: { seconds: 0, input: 0, output: 0, cached: 0 }, stallReplacements: 0, voice: false, voiceHeld: false, budgetPaused: false, budgetConfirmed: false, pausedFor: null, typedOnly: false, budgetTriedAt: 0,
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
      // A new run starts unpaused for budget (its first refused turn pauses it again): a flag a dead run left is cleared.
      if (record && sessionOf(record).budgetPaused) await this.store.patchSession(ctx.callId, { budgetPaused: false });
    } catch { /* off, period 1 */ }
    // The call's policy is settled now: one with the turn contract is heard and answered by the turn owner for the run's whole life.
    run.handsfree = !!this.deps.handsfree && turnPolicyOf(run.policy) !== null;
    try { await this.openSession(run, []); } catch (e) { this.runs.delete(ctx.callId); throw e; }
    await this.openListening(ctx.callId);
    this.deps.watcher?.start(ctx.callId);
    this.armTimer();
  }

  /** A listening period begins (a no-op when one is open, or when there is no record yet: the invite writes it with the period open). */
  protected async openListening(callId: string): Promise<void> {
    const record = await this.store.get(callId);
    if (record && record.state === 'listening' && sessionOf(record).listeningSince == null) await this.store.patchSession(callId, { listeningSince: this.now() });
  }

  /** The open listening period ends: its seconds join the total. With `period`, only while the record is still in that period. */
  protected async closeListening(callId: string, period?: number): Promise<void> {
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

  protected serial(run: CallRun, fn: () => Promise<void>): Promise<void> {
    const next = run.chain.then(fn, fn);
    run.chain = next.catch(() => undefined);
    return next;
  }

  protected watchIntake(): void {
    const intake = this.deps.intake();
    if (this.subscribedTo === intake) return;
    this.unsubscribeIntake?.();
    this.subscribedTo = intake;
    const offEvents = intake.onEvents((callId, events, applied) => this.onDetector(callId, events, applied));
    // A spoken dismiss: whoever holds a seat is recorded as present before the record becomes `left` (as the Dismiss button does).
    const offLeave = intake.onBeforeDismiss(async (callId) => { if (this.isRunning(callId)) await this.snapshotAttendance(callId); });
    this.unsubscribeIntake = () => { offEvents(); offLeave(); };
    this.unsubscribeLines?.();
    this.unsubscribeLines = this.deps.watcher ? intake.onStored((line) => { if (this.isRunning(line.callId)) this.deps.watcher?.onLine(line); }) : null;
  }

  protected armTimer(): void {
    const ms = this.opts.tickMs ?? 1000;
    if (this.timer || ms <= 0) return;
    this.timer = setInterval(() => { void this.tick().catch((e: unknown) => console.warn('[meeting-assistant] tick failed', (e as Error).message)); }, ms);
    this.timer.unref?.();
  }
  protected disarmTimer(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  // -------------------------------------------------------------------------------------------------------------
  // The session

  protected async recentLines(callId: string) {
    const record = await this.store.get(callId);
    if (!record) return [];
    const lines = await this.store.lines(callId, Math.max(0, record.nextSeq - 1 - RECENT_TRANSCRIPT_LINES), RECENT_TRANSCRIPT_LINES);
    const floor = this.now() - RECENT_TRANSCRIPT_MS;
    // The context shows people by display name, whatever the source put in `speakerName`; only lines the policy lets models read.
    const recent = await linesForModels(record, lines.filter((l) => l.at >= floor));
    return Promise.all(recent.map(async (l) => (l.userId && (!l.speakerName || l.speakerName === l.userId) ? { ...l, speakerName: await nameOf(l.userId) } : l)));
  }

  protected async openSession(run: CallRun, recent: Awaited<ReturnType<CallLifecycle['recentLines']>>): Promise<void> {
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
    // Paused for budget: the session slot opens, but no turn owner (nothing is transcribed or decided) until the budget allows a turn.
    if (!run.budgetPaused) this.attachOwner(run, turnPolicy);
  }

  /** A turn owner for the open session, and the call's audio fed to it per person (the listening side). */
  protected attachOwner(run: CallRun, turnPolicy: TurnPolicy): void {
    const owner = this.startTurnOwner(run, turnPolicy);
    if (!owner) throw new Error('this call has no turn owner: no listening side is available');
    // The mixer's clock starts with the owner's: its frames are the audio timeline, and the timeline below is fed on it.
    this.deps.audio?.attach(run.ctx.callId, {
      append: (pcm) => { try { owner.sink.append(pcm); } catch { /* the close handler reports it */ } },
      placed: (userId, pcm, atMs) => {
        run.heardAt = this.now();
        if (run.deaf?.kind === 'audio') run.deaf = null;
        run.timeline.feed(userId, pcm, OUT_RATE, atMs);
        owner.sink.placed(userId, pcm, atMs);
      },
    });
  }

  /**
   * A hold was refused (audit C-3; review 2): Milo decides nothing and stops paid listening (the turn owner and its per-person
   * transcription close; the audio tap stays armed, and the call's clock runs on), and says so once in the chat, unpaid and not
   * spoken, with the reason (the payer's budget, or a brake's own words). The pause remembers what was refused (`cause`): the watch
   * tries that hold again every BUDGET_RETRY_MS, and the payer's resume tries it with their confirmation. A call whose policy leaves
   * at its cap (an interview's) leaves instead, but only when the refusal is that cap; any other refusal pauses it.
   */
  async budgetPause(callId: string, cause: PauseCause = { hold: 'turn', as: 'budget', refusal: null }): Promise<void> {
    const run = this.runs.get(callId);
    if (!run || run.finished || run.budgetPaused) return;
    if (turnPolicyOf(run.policy)?.atCap === 'leave' && cause.as === 'cap') { await this.leaveAtCap(run); return; }
    run.budgetPaused = true; run.pausedFor = cause; run.budgetTriedAt = this.now();
    await this.serial(run, async () => { if (run.owner) await this.endHandsfree(run); });
    trace('budget.paused', { hold: cause.hold, refused: cause.as });
    if (cause.as === 'error') console.error(`[meeting-assistant] ${callId}: a ${cause.hold} hold could not be taken (not a budget refusal); paused until it can`);
    await this.store.patchSession(callId, { budgetPaused: true }, { period: run.period }).catch(() => null);
    const record = await this.store.get(callId).catch(() => null);
    const payer = record ? payerOf(record).actorId : null;
    // A brake is named by what it covers, never by an id: the whole fleet's spending, or this initiative's.
    const scope = cause.as === 'brake' ? (cause.refusal?.body as { scope?: unknown } | null)?.scope : undefined;
    const brake = scope === undefined ? undefined : scope === FLEET_SCOPE ? 'all agent spending is paused.' : "spending on this call's initiative is paused.";
    await postNoticeQuietly(callId, noticeText.budgetPaused(payer ? await this.nameIn(run, payer) : null, { as: cause.as, ...(typeof brake === 'string' ? { brake } : {}) }));
  }

  /**
   * A cap no confirmation moves (an interview's) was reached: Milo leaves as at its time ceiling (call-watch.ts `checkCeiling`): the
   * attendance is kept, the record moves to left, one notice, the transcript stops as it does at the ceiling, and the run settles.
   */
  protected async leaveAtCap(run: CallRun): Promise<void> {
    const callId = run.ctx.callId;
    await this.snapshotAttendance(callId);
    const done = await this.store.transition(callId, { from: ['listening'], to: 'left', by: 'system', at: this.now() });
    if (!done) return;
    trace('budget.cap-left', {});
    await postNoticeQuietly(callId, noticeText.capLeft(), { leaving: true });
    this.deps.intake().stop(callId);
    await this.stop(callId, 'limit');
  }

  /** Would the payer's money cover a turn now? A turn hold is taken through the call's own policy and given back at once. */
  async budgetTry(callId: string, confirmed = false): Promise<boolean> {
    return (await this.tryTurnHold(callId, confirmed)).ok;
  }

  /** A turn hold through the call's own policy, given back at once: taken, or refused with its kind and the chokepoint's answer. */
  protected async tryTurnHold(callId: string, confirmed: boolean): Promise<HoldTry> {
    const run = this.runs.get(callId);
    if (!run || run.finished) return { ok: false, as: 'error', refusal: null };
    const policy = run.handsfree ? turnPolicyOf(run.policy) : null;
    if (!policy?.holdTurn) return { ok: true };
    const hold = await policy.holdTurn(run.call, { sentenceId: `budget-${this.now().toString(36)}`, askedBy: '' }, { confirmed })
      .catch((): TurnHold => ({ refused: 'error', refusal: null }));
    const refused = refusalOfTurnHold(hold);
    if (refused || !hold || !('release' in hold)) return { ok: false, as: refused ?? 'budget', refusal: hold && 'refusal' in hold ? hold.refusal ?? null : null };
    await hold.release().catch(() => {});
    return { ok: true };
  }

  /**
   * The hold for people who joined after the invite (review M1): the transcription of everyone seated beyond the people already held
   * for, to the ceiling, as one more envelope hold (`ma:<callId>:join<n>`), with the payer's confirmation when given. Taken, the
   * session counts them as held. Null when nobody is beyond them (or nothing of the ceiling is left), so there is nothing to hold.
   */
  protected async takeJoinHold(run: CallRun, record: AssistantRecord, confirmed: boolean): Promise<HoldTry | null> {
    const s = sessionOf(record);
    const covered = s.heldPeople ?? Math.max(1, record.presentAtInvite.length);
    const extra = record.attendees.length - covered;
    if (extra <= 0) return null;
    const seconds = Math.max(0, Math.ceil(s.ceilingSeconds - listeningSecondsOf(record, this.now())));
    if (seconds <= 0) return null;
    const payer = payerOf(record); const join = (s.joinHolds ?? 0) + 1;
    let held: ReserveOutcome;
    try {
      held = await assistantSpend().reserve({
        callId: record.callId, tenant: record.tenant, inviterId: payer.actorId, initiativeId: payer.initiativeId, source: payer.source,
        seconds, part: 0, join, people: extra, requests: 0, ...(confirmed ? { confirmOverUserBudget: true } : {}),
      });
    } catch (e) {
      console.error(`[meeting-assistant] ${record.callId}: the hold for people who joined late could not be taken`, (e as Error).message);
      held = { ok: false, refusal: { status: 503, body: { error: (e as Error).message } } };
    }
    if (!held.ok) {
      const usd = (held.refusal.body as { estimateUsd?: unknown } | null)?.estimateUsd;
      return {
        ok: false, as: refusedAsOf(held.refusal), refusal: held.refusal,
        cause: { hold: 'join', as: refusedAsOf(held.refusal), refusal: held.refusal, people: extra, userIds: record.attendees.slice(covered), seconds, ...(typeof usd === 'number' ? { usd } : {}) },
      };
    }
    await this.store.patchSession(record.callId, { heldPeople: covered + extra, joinHolds: join, holds: held.holdId ? [...s.holds, held.holdId] : s.holds });
    return { ok: true };
  }

  /**
   * Try again the hold whose refusal paused Milo (review 2, M2): a late joiner's, or a turn's, with the payer's confirmation when
   * given. Null when no run of this call is paused here (the caller decides from the payer's own turn hold).
   */
  async budgetRetry(callId: string, confirmed = false): Promise<HoldTry | null> {
    const run = this.runs.get(callId);
    if (!run || run.finished || !run.budgetPaused) return null;
    const ok = confirmed || run.budgetConfirmed;
    if (run.pausedFor?.hold === 'join') {
      const record = await this.store.get(callId);
      if (!record) return { ok: false, as: 'error', refusal: null };
      const joined = await this.takeJoinHold(run, record, ok);
      if (joined && !joined.ok) { if (joined.cause) run.pausedFor = joined.cause; return joined; }
      // Held, or nobody is beyond the held people any more: a turn still has to be covered (the envelope, or its own hold).
    }
    return this.tryTurnHold(callId, ok);
  }

  /**
   * Lift a budget pause: a turn owner listens again. `confirmed`: the payer went ahead past their own budget, so every hold from now on
   * is taken with their confirmation. The caller has retried the refused hold (`budgetRetry`). False when the run is not paused.
   */
  async budgetResume(callId: string, opts: { confirmed?: boolean } = {}): Promise<boolean> {
    const run = this.runs.get(callId);
    if (!run || run.finished || !run.budgetPaused) return false;
    if (opts.confirmed) run.budgetConfirmed = true;
    run.budgetPaused = false; run.pausedFor = null;
    const turnPolicy = run.handsfree ? turnPolicyOf(run.policy) : null;
    await this.serial(run, async () => { if (run.session && !run.owner && turnPolicy) this.attachOwner(run, turnPolicy); });
    trace('budget.resumed', { confirmed: run.budgetConfirmed });
    await this.store.patchSession(callId, { budgetPaused: false }, { period: run.period }).catch(() => null);
    await postNoticeQuietly(callId, noticeText.budgetResumed());
    return true;
  }

  /** Stop the turn owner and close its listening side (the session slot is closed by its own path). */
  protected endHandsfree(run: CallRun): Promise<void> {
    const owner = run.owner;
    run.owner = null;
    if (owner) void this.pushFloor(run);
    return owner ? owner.close() : Promise.resolve();
  }

  /**
   * The turn owner for a session just opened (turn/turn-owner.ts): the per-person listening side, the call's relay, chat and stored
   * lines, and what "stop listening" and "leave" do (the same steps as the buttons). Null when no listening side is available.
   */
  protected startTurnOwner(run: CallRun, policy: TurnPolicy): TurnOwner | null {
    const callId = run.ctx.callId;
    const clock: HandsfreeClock = {
      nowMs: () => this.now() - run.sessionStartedAt,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
    // No listening side: nothing is heard or transcribed, but typed "@Milo" requests still reach the owner and are answered.
    let sides = this.deps.handsfree?.(run.call, clock, () => run.ctx.roster) ?? null;
    if (!sides) { console.warn('[meeting-assistant] no listening side is available: only typed requests are answered'); sides = { listening: deafListening() }; run.typedOnly = true; }
    const moved = async (to: 'paused' | 'left', by: string): Promise<void> => {
      if (to === 'left') await this.snapshotAttendance(callId);
      const change = to === 'paused' ? { from: ['listening'] as const, to } : { from: ['invited', 'listening', 'paused'] as const, to };
      const record = await this.store.transition(callId, { ...change, by, at: this.now() });
      if (record) await this.afterMove(callId, to, record, { userId: by });
    };
    const quietly = (p: Promise<void>): void => { void p.catch((err: unknown) => console.warn('[meeting-assistant] turn owner step failed', (err as Error).message)); };
    const owner = new TurnOwner({
      call: run.call, policy, clock, listening: sides.listening,
      ...(sides.decide ? { decide: sides.decide } : {}), ...(sides.voice ? { voice: sides.voice } : {}),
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
      act: { runCatalogue: (_c, by, name, args) => this.runCatalogueTurn(run, by, name, args), refused: () => { void this.store.bumpRefused(callId).catch(() => undefined); } },
      // Every request is counted and the cap stops it before Decide is paid for, not only a catalogue tool's (ledger M-6; audit C-2).
      admit: (request) => this.admitRequest(callId, request),
      // The payer's money could not cover a turn: nothing was decided, and Milo pauses for budget (audit C-3).
      onBudget: (_who, refused) => quietly(this.budgetPause(callId, { hold: 'turn', as: refused.as, refusal: refused.refusal })),
      budgetConfirmed: () => run.budgetConfirmed,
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
  protected async pushFloor(run: CallRun): Promise<void> {
    const view = await floorOf(run.finished ? null : run.owner, (id) => nameOf(id));
    const key = JSON.stringify(view);
    if (key === run.floorSent) return;
    run.floorSent = key;
    const frame: AssistantFloorFrame = { type: 'assistant-floor', channel: voiceChannel(run.ctx.callId), handsfree: view.handsfree, floor: view.floor };
    try { await (this.deps.floorSink ?? defaultFloorSink)(frame.channel, frame); } catch { /* the next change sends the whole floor again */ }
  }

  /** One frame of Milo's voice out to the call (the relay), with its playout and the echo guard's record. */
  protected sendVoice(run: CallRun, pcm: Buffer, last: boolean): void {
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
  protected onHeardLine(run: CallRun, l: HeardLine): Promise<void> {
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
  protected async closeSession(run: CallRun, why: 'pause' | 'stop'): Promise<void> {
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

  protected foldUsage(run: CallRun): void {
    run.totals.seconds += run.usageSeconds; run.totals.input += run.tokens.input; run.totals.output += run.tokens.output; run.totals.cached += run.tokens.cached;
    run.usageSeconds = 0; run.tokens = { input: 0, output: 0, cached: 0 };
    void this.store.patchSession(run.ctx.callId, { sessionKind: run.sessionKind, usageSeconds: run.totals.seconds, tokensIn: run.totals.input, tokensOut: run.totals.output, tokensCached: run.totals.cached }, { period: run.period }).catch(() => undefined);
  }



  /**
   * The deaf watch replaced Milo's turn owner and the call still wants one: open a new one, counted on MAX_STALL_REPLACEMENTS.
   * A spent budget leaves through giveUp.
   */
  protected async reopen(run: CallRun, reason: string): Promise<void> {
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
  protected async replaceSession(run: CallRun, reason: string): Promise<void> {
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
  protected async giveUp(run: CallRun): Promise<void> {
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
  protected dropVoice(run: CallRun, relay: boolean): void {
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

  /** The call's hands-free run (hold press / release / cancel, the floor for the surface), or null when the call is not hands-free now. */
  handsfreeRun(callId: string): HandsfreeRun | null {
    const run = this.runs.get(callId);
    // A typed-only owner (no listening side) hears nothing, so it offers no hold button and no hands-free floor.
    return run && !run.finished && !run.typedOnly ? run.owner : null;
  }

  /**
   * `sayHeldText` with why the words were not relayed, for a caller that tells the asker (interviews' "Have Milo ask" receipt). The
   * caller holds the words' money before asking (interviews/speak `sayLogged`), so no second hold is taken here (audit C-10).
   */
  async sayHeldTextWhy(callId: string, text: string, by: string, _opts?: SayOptions): Promise<SayResult> {
    const run = this.runs.get(callId);
    if (!run || run.finished) return { outcome: 'no-call', why: null };
    const words = text.trim().slice(0, 1500);
    // The turn owner says server-held words through its own mouth (the caller has logged and posted them). With no turn owner
    // (paused, or between sessions) nothing can be said: paused says so.
    const off: SayWithheldWhy | null = !words ? 'empty' : !run.voice ? 'voice-off' : run.voiceHeld || !run.owner ? 'paused' : null;
    if (off || !run.owner) { trace('voice.approved', { decision: 'chat', why: off ?? 'paused' }); return { outcome: 'posted', why: off ?? 'paused' }; }
    const said = await run.owner.sayLine(words, by, { held: true });
    return said.outcome === 'spoken' ? { outcome: 'spoken', why: null } : { outcome: 'posted', why: said.why === 'no-hold' ? 'refused' : said.why === 'stopped' ? 'not-relayed' : 'no-audio' };
  }

  /** A person's name in Milo's chat: the call family's own name for someone the directory does not know, else the directory's. */
  protected async nameIn(run: CallRun, userId: string): Promise<string> {
    const own = run.policy.displayName ? await run.policy.displayName(run.call, userId).catch(() => null) : null;
    return own ?? nameOf(userId);
  }

  // Defined by the later layers of the chain (call-lines.ts, tool-turns.ts, call-watch.ts) and called from this one.
  protected abstract onDetector(callId: string, events: DetectorEvent[], applied?: ReadonlySet<DetectorEvent>): Promise<void>;
  protected abstract admitRequest(callId: string, request: { who: string; text: string; sentenceId: string; atMs: number }): Promise<boolean>;
  protected abstract runCatalogueTurn(run: CallRun, asker: string, name: string, args: Record<string, unknown>): Promise<CatalogueRun | null>;
  protected abstract expireOpenTurns(run: CallRun, readsOnly: boolean, cause: ExpiryCause): Promise<void>;
  protected abstract snapshotAttendance(callId: string): Promise<void>;
  abstract tick(): Promise<void>;
}

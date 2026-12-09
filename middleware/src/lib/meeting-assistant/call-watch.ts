// The run's clock: the turn sweep, the deaf watchdog, heartbeats, attendance, leavers and the time ceiling.
// One layer of the meeting assistant's runtime, split out of orchestrator.ts (M-7): the class chain is call-lifecycle → call-lines →
// tool-turns → call-watch, and orchestrator.ts's `AssistantRuntime` is the last of it.
import { ASSISTANT_NAME, CANNOT_HEAR_NOTICE, NO_WORDS_NOTICE } from './chat-types.js';
import { nameOf, postNoticeQuietly } from './chat.js';
import { limitsOfCall, payerOf, policyCallOf } from './policy.js';
import { VoicedTimeline } from './voiced.js';
import { callChatRuntime } from '../call-chat.js';
import { CEILING_WARNING_SECONDS } from './limits.js';
import { assistantSpend, callEnvelope, listeningSecondsOf, TURN_HOLD_USD, type ReserveOutcome } from './spend.js';
import { sessionOf } from './types.js';
import { MAX_STALL_REPLACEMENTS, DEAF_AFTER_MS, DEAF_VOICED_MS, voicedSince, ATTENDANCE_EVERY_MS, HANDSFREE_SEATS_EVERY_MS, HEARTBEAT_EVERY_MS, BUDGET_RETRY_MS, type CallRun } from './call-run.js';
import { ToolTurns } from './tool-turns.js';

export abstract class CallWatch extends ToolTurns {
  /** Expire turns whose time is up; answers the reads that were waiting. Tests call this with a moved clock. */
  async tick(): Promise<void> {
    const now = this.now();
    for (const run of [...this.runs.values()]) {
      // One run's error is its own: the others still get their heartbeat, ceiling and expiry.
      try { await this.tickRun(run, now); } catch (e) { console.warn('[meeting-assistant] tick failed', (e as Error).message); }
    }
  }

  protected async tickRun(run: CallRun, now: number): Promise<void> {
    if (run.finished) return;
    if (now - run.attendanceAt >= ATTENDANCE_EVERY_MS) { run.attendanceAt = now; await this.snapshotAttendance(run.ctx.callId); }
    if (run.owner && now - run.hfSeatsAt >= HANDSFREE_SEATS_EVERY_MS) { run.hfSeatsAt = now; await this.letLeaversGo(run); }
    if (now - run.heartbeatAt >= HEARTBEAT_EVERY_MS) await this.heartbeat(run);
    await this.checkCeiling(run);
    if (run.finished) return;
    // Paused for budget nothing is transcribed on purpose, so the deaf watch has nothing to judge; the budget is tried again instead.
    if (run.budgetPaused) await this.retryBudget(run, now);
    else { await this.checkMoney(run, now); if (!run.budgetPaused && !run.finished) await this.checkHearing(run, now); }
    if (run.finished) return;
    const due = (await this.store.listTurns(run.ctx.callId, { statuses: ['pending', 'running'] })).filter((t) => t.expiresAt <= now);
    for (const t of due) await this.expireTurn(run, t);
  }

  /**
   * While listening, every BUDGET_RETRY_MS (review M1): people who joined after the invite get their transcription held to the
   * ceiling (a `join` hold in the call's envelope, with the payer's confirmation when they gave one); and once the envelope is used
   * up, a turn hold is tried, so a payer out of money pauses Milo without waiting for someone to ask him something.
   */
  protected async checkMoney(run: CallRun, now: number): Promise<void> {
    if (!run.handsfree || now - run.budgetTriedAt < BUDGET_RETRY_MS) return;
    run.budgetTriedAt = now;
    const callId = run.ctx.callId;
    const record = await this.store.get(callId);
    if (!record || record.state !== 'listening') return;
    const s = sessionOf(record);
    const env = await callEnvelope(record);
    const confirmed = env.confirmed || run.budgetConfirmed;
    const covered = s.heldPeople ?? Math.max(1, record.presentAtInvite.length);
    const extra = record.attendees.length - covered;
    if (extra > 0) {
      const seconds = Math.max(0, Math.ceil(s.ceilingSeconds - listeningSecondsOf(record, now)));
      const payer = payerOf(record); const join = (s.joinHolds ?? 0) + 1;
      const held = seconds > 0 ? await assistantSpend().reserve({
        callId, tenant: record.tenant, inviterId: payer.actorId, initiativeId: payer.initiativeId, source: payer.source, seconds, part: 0, join, people: extra, requests: 0,
        ...(confirmed ? { confirmOverUserBudget: true } : {}),
      }) : { ok: true as const, holdId: null };
      if (!held.ok) { await this.budgetPause(callId); return; }
      await this.store.patchSession(callId, { heldPeople: covered + extra, joinHolds: join, holds: held.holdId ? [...s.holds, held.holdId] : s.holds });
      return;
    }
    if (env.leftUsd >= TURN_HOLD_USD) return;
    if (!(await this.budgetTry(callId, confirmed))) await this.budgetPause(callId);
  }

  /** Paused for budget: every BUDGET_RETRY_MS a turn hold is tried (and given back); taken, the budget has returned and Milo listens again. */
  protected async retryBudget(run: CallRun, now: number): Promise<void> {
    if (now - run.budgetTriedAt < BUDGET_RETRY_MS) return;
    run.budgetTriedAt = now;
    if (await this.budgetTry(run.ctx.callId, run.budgetConfirmed)) await this.budgetResume(run.ctx.callId);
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
  protected async checkHearing(run: CallRun, now: number): Promise<void> {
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
  protected async anyoneToHear(callId: string): Promise<boolean> {
    const record = await this.store.get(callId);
    if (!record || record.state !== 'listening') return false;
    try {
      return (await this.seatsOf(callId)).some((u) => u.active && (u.userId === record.invitedBy || record.acked.includes(u.userId)));
    } catch { return false; }
  }

  protected seatsOf(callId: string): Promise<Array<{ userId: string; active: boolean }>> {
    return this.deps.seats ? this.deps.seats(callId) : callChatRuntime().seatedUsers(callId);
  }

  /**
   * Write "this process was alive now" on the call's record, with the usage so far (the open session's included), so a boot that finds
   * the record still `listening` can close the listening period here and settle what was spent (audit M5). Best effort.
   */
  protected async heartbeat(run: CallRun): Promise<void> {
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
  protected async letLeaversGo(run: CallRun): Promise<void> {
    let seats: Array<{ userId: string; active: boolean }>;
    try { seats = await this.seatsOf(run.ctx.callId); } catch { return; /* the seat roster is best effort here */ }
    const hf = run.owner;
    if (!hf || run.finished) return;
    for (const u of seats) {
      if (u.active) run.hfGone.delete(u.userId);
      else if (!run.hfGone.has(u.userId)) { run.hfGone.add(u.userId); hf.personLeft(u.userId); }
    }
  }

  protected async snapshotAttendance(callId: string): Promise<void> {
    try { for (const u of await this.seatsOf(callId)) if (u.active) await this.store.attend(callId, u.userId); } catch { /* the seat roster is best effort here */ }
  }

  /** Five minutes before the ceiling, say so once; at the ceiling, leave with a notice (the listening time counts, a pause does not). */
  protected async checkCeiling(run: CallRun): Promise<void> {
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

  protected async extendOnce(callId: string, by: { sub: string }, confirmOverUserBudget: boolean):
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
      callId, tenant: record.tenant, inviterId: payer.actorId, initiativeId: payer.initiativeId, source: payer.source, seconds: added, part: s.extensions + 1, people: Math.max(1, record.attendees.length), requests: 0,
      // Going past a budget is the budget owner's choice: only the person the hold is against (the inviter) can confirm it (audit M6).
      ...(confirmOverUserBudget && by.sub === payer.actorId ? { confirmOverUserBudget: true } : {}),
    });
    if (!held.ok) return { ok: false, why: 'refused', refusal: held.refusal };
    await this.store.patchSession(callId, { ceilingSeconds: next, warned: false, extensions: s.extensions + 1, holds: held.holdId ? [...s.holds, held.holdId] : s.holds });
    await postNoticeQuietly(callId, `${await nameOf(by.sub)} extended ${ASSISTANT_NAME}'s time by ${Math.round(added / 60)} minutes.`);
    return { ok: true, ceilingSeconds: next, addedSeconds: added };
  }
}

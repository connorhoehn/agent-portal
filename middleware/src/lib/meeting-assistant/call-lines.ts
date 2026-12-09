// What the run does with the call's lines: the request counter's events, the request cap and typed @Milo requests.
// One layer of the meeting assistant's runtime, split out of orchestrator.ts (M-7): the class chain is call-lifecycle → call-lines →
// tool-turns → call-watch, and orchestrator.ts's `AssistantRuntime` is the last of it.
import { postNoticeQuietly, postReply } from './chat.js';
import type { DetectorEvent } from './request-counter.js';
import { REQUESTS_WARNING_LEFT, assistantLimits } from './limits.js';
import { periodOf, periodRequests, sessionOf, type AssistantRecord } from './types.js';
import { TYPED_PAUSED_REPLY, addressesAssistant, requestLimitNotice, requestsLeftNotice } from './call-run.js';
import { CallLifecycle } from './call-lifecycle.js';

export abstract class CallLines extends CallLifecycle {
  /** Is Milo answering in this call: its voice going out now? (The watcher waits while it is.) */
  assistantAnswering(callId: string): boolean {
    const run = this.runs.get(callId);
    return !!run && !run.finished && run.speech.speakingAt(this.now());
  }

  // -------------------------------------------------------------------------------------------------------------
  // Pause or dismiss spoken in the call (the detector's commands). Its requests answer nothing and count nothing: the turn owner
  // judges every sentence as it is said, and counts each request when it admits it (`admitRequest`).

  protected async onDetector(callId: string, events: DetectorEvent[], applied: ReadonlySet<DetectorEvent> = new Set()): Promise<void> {
    const run = this.runs.get(callId);
    if (!run) return;
    for (const e of events) {
      if (e.type === 'command') {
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
   * One request reaches the turn owner, however it came (said with the name, typed, a follow-up, held; audit C-2): it is counted here,
   * before anything is paid for, and refused once the period has had `maxRequests` (the cap admits exactly that many, audit C-8).
   * Past it Milo says so once. The cap is per listening period, as each is paid for on its own: an invitation back starts a fresh
   * count, and its notices can be said again. A few requests before the cap is said once a period (the count only rises).
   */
  protected async admitRequest(callId: string, request: { who: string; text: string; sentenceId: string; atMs: number }): Promise<boolean> {
    const record = await this.store.get(callId);
    if (!record) return false;
    const max = assistantLimits().maxRequests;
    if (periodRequests(record) >= max) {
      if (!sessionOf(record).limitNoticed) {
        await this.store.patchSession(callId, { limitNoticed: true });
        await postNoticeQuietly(callId, requestLimitNotice(periodOf(record)));
      }
      return false;
    }
    const at = this.now();
    await this.store.addRequest(callId, { id: `rq-${request.sentenceId}`, askedBy: request.who, text: request.text.slice(0, 500), lines: [], startedAt: at, endedAt: at });
    if (periodRequests(record) + 1 === max - REQUESTS_WARNING_LEFT) await postNoticeQuietly(callId, requestsLeftNotice(periodOf(record)));
    return true;
  }

  /** Has the call admitted more requests than its cap this period (never, through `admitRequest`)? Past it, the cap notice is posted once. */
  protected async pastRequestCap(callId: string, known?: AssistantRecord): Promise<boolean> {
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
   * A seated person typed a message to Milo: the turn owner takes it as the person's finished sentence, so it is admitted, counted
   * against the cap and held for exactly as a spoken one. While Milo is paused the person is told so, once per pause.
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
}

// Catalogue turns run as the asker in their browser: claim, result, decision, proposals and expiry.
// One layer of the meeting assistant's runtime, split out of orchestrator.ts (M-7): the class chain is call-lifecycle → call-lines →
// tool-turns → call-watch, and orchestrator.ts's `AssistantRuntime` is the last of it.
import { randomBytes } from 'node:crypto';
import { hashToolArgs } from '../voice/catalogue.js';
import { ASSISTANT_NAME } from './chat-types.js';
import { nameOf, postAction, postPrivately, postReply, moveAction } from './chat.js';
import type { CatalogueRun } from './turn/act.js';
import { callChatRuntime } from '../call-chat.js';
import { canSpeakOnRecord } from './intake.js';
import { MAX_NAMED, MAX_STATEMENT_CHARS, ProposalInputError, createProposal } from './proposals.js';
import { consentStatus, namedStatement, peopleSaid, resolvePeople, updateStatement, type PersonRole } from './named-people.js';
import type { RosterEntry } from './minutes.js';
import { checkBeforeClaim, expireProposalTurn, finishProposal } from './proposal-run.js';
import { trace } from './trace.js';
import { type AssistantRecord, type AssistantTurn, type TurnStatus } from './types.js';
import { READ_TURN_TTL_MS, WRITE_TURN_TTL_MS, MAX_ARGS_BYTES, type CallRun } from './call-run.js';
import { type ExpiryCause, EXPIRY_WORDS, PRIVATE_FALLBACK, PRIVATE_FAILED, PRIVATE_SAY_MAX, privatelyAnswered, OWNER_READ_WAIT_MS, OWNER_SAY_MAX, OWNER_NOTHING_TO_SAY, plainSentence, newId, capText, classifyCall, describeCall } from './call-words.js';
import { defaultDirectory } from './runtime-defaults.js';
import { CallLines } from './call-lines.js';

export abstract class ToolTurns extends CallLines {
  /**
   * A catalogue tool the turn owner's Act chose (Work, Social), run as the meeting turn in the asker's browser: the same checks, turn
   * and card as a live session's call, with no session to answer. A write offers its card and says nothing (the card says what was
   * done once the asker confirms); a write that names someone else becomes a proposal; a private read goes to the asker's
   * notifications; a read waits up to OWNER_READ_WAIT_MS for the browser's sentence, which is the line Milo says. A read that comes
   * back later is posted to the chat instead.
   */
  protected async runCatalogueTurn(run: CallRun, asker: string, name: string, args: Record<string, unknown>): Promise<CatalogueRun | null> {
    const { callId } = run.ctx;
    const record = await this.store.get(callId);
    if (!record || record.state !== 'listening') return null;
    // Refused calls are counted (`refusedCalls`, the state view; audit C-12): one nobody can be credited with (the asker may not be
    // heard on this record), oversized arguments, a call no rule classifies, and a write naming nobody or several people (below).
    // A tool the asker was not offered or may not use is counted by Act (`refused`).
    const refuse = async (): Promise<null> => { await this.store.bumpRefused(callId).catch(() => undefined); return null; };
    if (!canSpeakOnRecord(record, asker)) return refuse();
    if (await this.pastRequestCap(callId, record)) return null;
    if (Buffer.byteLength(JSON.stringify(args)) > MAX_ARGS_BYTES) return refuse();
    const kind = classifyCall(name, args);
    if (!kind) return refuse();
    const askerName = await nameOf(asker);
    if (kind === 'write') {
      const said = peopleSaid(name, args);
      if (said === null) return null;
      if (said.length) {
        const found = await resolvePeople(said, asker, await this.rosterOf(record), this.deps.directory ?? defaultDirectory);
        // Nobody, or more than one person, by that name: refused, and counted like any refused call (ledger M-6, seam 7).
        if (!found.ok) return refuse();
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
  protected async proposeNamedFor(run: CallRun, asker: string, name: string, args: Record<string, unknown>, others: ReadonlyArray<RosterEntry & { role: PersonRole }>): Promise<CatalogueRun | null> {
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
  protected async rosterOf(record: AssistantRecord): Promise<RosterEntry[]> {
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
      const delivered = await postPrivately(callId, userId, { text: result.ok ? (say || PRIVATE_FALLBACK) : PRIVATE_FAILED }).catch(() => false);
      // The call is told it was answered only when the private answer arrived (audit C-14).
      if (result.ok && delivered) await postReply(callId, { text: privatelyAnswered(await nameOf(userId)), askedBy: userId, askedByName: await nameOf(userId) }).catch(() => null);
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


  protected async expireOpenTurns(run: CallRun, readsOnly: boolean, cause: ExpiryCause): Promise<void> {
    for (const t of await this.store.listTurns(run.ctx.callId, { statuses: ['pending', 'running'] })) {
      if (!readsOnly || t.kind !== 'write') await this.expireTurn(run, t, cause);
    }
  }

  /**
   * Expire one turn and update its card. `run` is the call's live run, or null when there is none (Milo has left, or the server
   * restarted): the card is still settled, there is just no session to tell and no model call to answer (audit M9).
   */
  protected async expireTurn(run: CallRun | null, turn: AssistantTurn, given: ExpiryCause = 'timeout'): Promise<void> {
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
  protected async causeWithoutRun(turn: AssistantTurn, given: ExpiryCause): Promise<ExpiryCause> {
    if (given !== 'timeout') return given;
    const record = await this.store.get(turn.callId).catch(() => null);
    if (!record) return given;
    if (record.state === 'left') return turn.createdAt < (record.leftAt ?? Infinity) ? 'left' : given;
    return 'restarted';
  }

  // -------------------------------------------------------------------------------------------------------------
  // Mock-only: a tool call attributed by the caller (the dev route). Goes through every check above.
}

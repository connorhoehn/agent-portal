// The call assistant's client state: one shared store per call (the call bar, the
// transcription notice and the roster line all read it), refreshed every
// ASSISTANT_POLL_MS while something is watching and straight after each action.
// Nothing here talks while the server flag is off (`useSession().session.meetingAssistant`).
// The call's proposals (docs/meeting-consent-design.md) ride the same tick: they are read while Milo is in the call or has left it, or
// a proposal can still be answered, so a call Milo never joined costs no extra request.

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useSession } from '../lib/auth';
import { useCapabilities } from '../lib/capabilities';
import { writeJson } from './writeJson';
import { budgetConfirmOf } from './voice/client';
import { isAnswerable, parseProposals, type ProposalAnswer, type ProposalView } from './meetingProposals';
import {
  ASSISTANT_NAME, assistantPresent, ASSISTANT_POLL_MS, assistantControls, budgetAskWords, errorStale, ERROR_CLEAR_MS, LOADING_ASSISTANT, NO_ASSISTANT, parseAssistantState,
  type AssistantControls, type AssistantPhase, type AssistantView,
} from './meetingAssistantModel';

export type AssistantAction = 'invite' | 'pause' | 'resume' | 'budget-resume' | 'dismiss' | 'ack' | 'extend';

/** An over-budget refusal the person may confirm past: the action to send again and the sentence that asks. */
export interface BudgetAsk { action: 'invite' | 'extend' | 'resume' | 'budget-resume'; title: string; detail: string }

interface Slot {
  view: AssistantView; error: string | null; ask: BudgetAsk | null; busy: boolean;
  /** "Dismiss Milo for everyone" was chosen and waits for its one confirmation (a deck prompt above the footer row). */
  confirmingDismiss: boolean; proposals: ProposalView[]; watchers: number; timer: ReturnType<typeof setInterval> | null; listeners: Set<() => void>;
  /** When the error was raised and the phase then: a refresh that shows the phase moved on, or ERROR_CLEAR_MS, clears it. */
  errorRaised: { at: number; phase: AssistantPhase } | null;
  errorTimer: ReturnType<typeof setTimeout> | null;
  /** A quicker read while Milo is still leaving (see refreshAssistant). */
  leavingTimer: ReturnType<typeof setTimeout> | null;
}
const slots = new Map<string, Slot>();

const slotOf = (callId: string): Slot => {
  let slot = slots.get(callId);
  if (!slot) { slot = { view: LOADING_ASSISTANT(callId), error: null, ask: null, busy: false, confirmingDismiss: false, proposals: [], watchers: 0, timer: null, listeners: new Set(), errorRaised: null, errorTimer: null, leavingTimer: null }; slots.set(callId, slot); }
  return slot;
};
const publish = (slot: Slot, patch: Partial<Pick<Slot, 'view' | 'error' | 'ask' | 'busy' | 'proposals' | 'confirmingDismiss'>>) => {
  if ('error' in patch) {
    if (slot.errorTimer) { clearTimeout(slot.errorTimer); slot.errorTimer = null; }
    slot.errorRaised = null;
    if (patch.error) {
      const raised = { at: Date.now(), phase: (patch.view ?? slot.view).phase };
      slot.errorRaised = raised;
      slot.errorTimer = setTimeout(() => { if (slot.errorRaised === raised) publish(slot, { error: null }); }, ERROR_CLEAR_MS);
    }
  } else if (patch.view && slot.error && slot.errorRaised && errorStale(slot.errorRaised, Date.now(), patch.view.phase)) {
    // The call moved on since the refusal (someone else resumed Milo, say): the old sentence no longer describes it.
    Object.assign(slot, { error: null, errorRaised: null });
    if (slot.errorTimer) { clearTimeout(slot.errorTimer); slot.errorTimer = null; }
  }
  Object.assign(slot, patch);
  for (const l of slot.listeners) l();
};
const base = (callId: string) => `/api/calls/${encodeURIComponent(callId)}/assistant`;

/** One read of the state; a failure keeps what was last known (a missed poll must not make Milo vanish). */
export async function refreshAssistant(callId: string): Promise<void> {
  const slot = slotOf(callId);
  try {
    const res = await fetch(`${base(callId)}/state`, { credentials: 'include', cache: 'no-store' });
    if (res.status === 404) { publish(slot, { view: NO_ASSISTANT(callId) }); return; }
    if (!res.ok) return;
    publish(slot, { view: parseAssistantState(callId, await res.json().catch(() => null)) });
  } catch { /* offline: keep the last view */ }
  // Milo's earlier period is still finishing: look again in a second, so "Milo is leaving…" does not outstay the leave by a whole poll.
  if (slot.view.phase === 'left' && slot.view.leaving && !slot.leavingTimer) {
    slot.leavingTimer = setTimeout(() => { slot.leavingTimer = null; if (slot.watchers > 0) void refreshAssistant(callId); }, LEAVING_POLL_MS);
  }
  // Proposals are read while Milo is here, and also after it left: they stay answerable in the call (and on the meeting page).
  if (assistantPresent(slot.view) || slot.view.phase === 'left' || slot.proposals.some(isAnswerable)) await refreshProposals(callId);
}

/** How soon the state is read again while Milo's earlier period is still leaving. */
const LEAVING_POLL_MS = 1000;

/** One read of the call's proposals; a 404 means none this person may see. A failure keeps the last list. */
export async function refreshProposals(callId: string): Promise<void> {
  const slot = slotOf(callId);
  try {
    const res = await fetch(`${base(callId)}/proposals`, { credentials: 'include', cache: 'no-store' });
    if (res.status === 404) { publish(slot, { proposals: [] }); return; }
    if (!res.ok) return;
    publish(slot, { proposals: parseProposals(await res.json().catch(() => null)) });
  } catch { /* offline: keep the last list */ }
}

/** One answer to a proposal. The server judges it; the list is read again either way. Resolves to the refusal sentence, or null. */
/** `asExecutor` (a consent only): run it in this person's own browser instead of the executor's. */
export async function answerProposal(callId: string, proposalId: string, answer: ProposalAnswer, reason?: string, opts: { asExecutor?: boolean } = {}): Promise<string | null> {
  const body = { response: answer, ...(reason ? { reason } : {}), ...(opts.asExecutor && answer === 'consent' ? { asExecutor: true } : {}) };
  const result = await writeJson<unknown>(`${base(callId)}/proposals/${encodeURIComponent(proposalId)}/response`, 'POST', body);
  await refreshProposals(callId);
  return result.ok ? null : (result.error ?? 'That answer was not saved.');
}

/** "Raise it again": a blocked or failed proposal becomes a new open one with the same outcome. Null on success, else why not. */
export async function raiseProposalAgain(callId: string, proposalId: string): Promise<string | null> {
  const result = await writeJson<unknown>(`${base(callId)}/proposals/${encodeURIComponent(proposalId)}/raise-again`, 'POST', {});
  await refreshProposals(callId);
  return result.ok ? null : (result.error ?? 'It was not raised again.');
}

/**
 * Runs one action, adopts the state it answers with, and says why when the server refused. A refusal that can be confirmed
 * (the shared spend refusal, `confirmFlag: confirmOverUserBudget`) becomes `ask` instead of an error, when `mayConfirm`
 * (the inviter; the server honours the flag on extend only from them). `confirmOverUserBudget` re-sends past it.
 */
export async function actOnAssistant(callId: string, action: AssistantAction, opts: { confirmOverUserBudget?: boolean; mayConfirm?: boolean } = {}): Promise<boolean> {
  const slot = slotOf(callId);
  publish(slot, { busy: true, error: null, ask: null });
  const result = await writeJson<unknown>(`${base(callId)}/${action}`, 'POST', opts.confirmOverUserBudget ? { confirmOverUserBudget: true } : {});
  if (result.ok) { publish(slot, { busy: false, view: parseAssistantState(callId, result.data) }); return true; }
  const confirm = opts.mayConfirm && !opts.confirmOverUserBudget ? budgetConfirmOf(result.status, result.data) : null;
  if (confirm && (action === 'invite' || action === 'extend' || action === 'resume' || action === 'budget-resume')) {
    // What is being bought and by whom: the hold, its listening time and how far past the budget it goes (the refusal carries them).
    const body = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : {};
    const seconds = typeof body['listeningSeconds'] === 'number' && Number.isFinite(body['listeningSeconds']) ? body['listeningSeconds'] : null;
    const words = budgetAskWords(action, { estimateUsd: confirm.estimateUsd, remainingUsd: confirm.remainingUsd, seconds });
    publish(slot, { busy: false, ask: { action, title: words.title, detail: words.detail } });
  }
  else {
    // The phase the error is raised against is read first, so the refresh that follows does not clear it at once.
    await refreshAssistant(callId);
    publish(slot, { busy: false, error: result.error ?? `${ASSISTANT_NAME} could not do that.` });
  }
  return false;
}

/** Turns Milo's voice on or off for the call (an inviter's action; the server posts the notice in the chat). */
export async function setAssistantVoice(callId: string, on: boolean): Promise<boolean> {
  const slot = slotOf(callId);
  publish(slot, { busy: true, error: null, ask: null });
  const result = await writeJson<unknown>(`${base(callId)}/voice`, 'POST', { on });
  if (result.ok) { publish(slot, { busy: false, view: parseAssistantState(callId, result.data) }); return true; }
  await refreshAssistant(callId);
  publish(slot, { busy: false, error: result.error ?? `${ASSISTANT_NAME} could not do that.` });
  return false;
}

export interface MeetingAssistantHandle {
  /** The server advertises the feature. */
  enabled: boolean;
  view: AssistantView;
  controls: AssistantControls;
  busy: boolean;
  error: string | null;
  /** An over-budget refusal waiting for a yes or a no. */
  ask: BudgetAsk | null;
  /** Yes sends the held action again past the budget; no drops it. */
  answerAsk(yes: boolean): Promise<boolean>;
  /** Puts the refusal sentence away (its deck prompt's OK). */
  clearError(): void;
  invite(): Promise<boolean>;
  pause(): Promise<boolean>;
  resume(): Promise<boolean>;
  /** Resume after a pause for budget (the payer only; over their budget it asks first). */
  budgetResume(): Promise<boolean>;
  dismiss(): Promise<boolean>;
  acknowledge(): Promise<boolean>;
  extend(): Promise<boolean>;
  /** The call's proposals this person may see, oldest first. */
  proposals: ProposalView[];
  /** A dismissal waits for its confirmation (asked once, naming the effect). */
  confirmingDismiss: boolean;
  /** Ask the one question before dismissing; `answerDismiss(true)` dismisses, false drops it. */
  askDismiss(): void;
  answerDismiss(yes: boolean): Promise<boolean>;
  /** The inviter's switch: Milo speaks aloud in this call, or stops. */
  setVoice(on: boolean): Promise<boolean>;
  /** This person may use the voice switch. */
  canSetVoice: boolean;
  /** This person invited Milo into the current period (holds and confirmations past the budget are theirs). */
  youInvited: boolean;
}

const cache = new WeakMap<Slot, { key: string; value: Pick<MeetingAssistantHandle, 'view' | 'busy' | 'error' | 'ask' | 'proposals' | 'confirmingDismiss'> }>();
const snapshotOf = (slot: Slot) => {
  const key = `${slot.busy}|${slot.confirmingDismiss}|${slot.error}|${JSON.stringify(slot.ask)}|${JSON.stringify(slot.view)}|${JSON.stringify(slot.proposals)}`;
  const hit = cache.get(slot);
  if (hit && hit.key === key) return hit.value;
  const value = { view: slot.view, busy: slot.busy, error: slot.error, ask: slot.ask, proposals: slot.proposals, confirmingDismiss: slot.confirmingDismiss };
  cache.set(slot, { key, value });
  return value;
};

const NO_PROPOSALS: ProposalView[] = [];

/** `callId` null (no live call) or the flag off: nothing is read and every control is hidden. */
export function useMeetingAssistant(callId: string | null): MeetingAssistantHandle {
  const { session } = useSession();
  const { can } = useCapabilities();
  const enabled = session?.meetingAssistant === true;
  const active = enabled && !!callId;
  const slot = useMemo(() => slotOf(callId ?? ''), [callId]);

  const subscribe = useCallback((onChange: () => void) => {
    if (!active) return () => undefined;
    slot.listeners.add(onChange);
    if (slot.watchers++ === 0) {
      void refreshAssistant(callId!);
      slot.timer = setInterval(() => void refreshAssistant(callId!), ASSISTANT_POLL_MS);
    }
    return () => {
      slot.listeners.delete(onChange);
      if (--slot.watchers === 0 && slot.timer) { clearInterval(slot.timer); slot.timer = null; }
    };
  }, [active, slot, callId]);
  const snap = useSyncExternalStore(subscribe, () => snapshotOf(slot), () => snapshotOf(slot));

  const mayConfirm = !!session?.sub && snap.view.invitedBy === session.sub;
  // Invite: the person inviting owns the budget. Extend and resume: the hold is the inviter's, so only the inviter is asked to confirm.
  const run = (action: AssistantAction) => (callId && enabled ? actOnAssistant(callId, action, { mayConfirm: action === 'invite' || (action === 'budget-resume' ? snap.view.youPay : mayConfirm) }) : Promise.resolve(false));
  const view = active ? snap.view : NO_ASSISTANT(callId ?? '');
  // The role's capability, or the seat: a hiring manager or recruiter leading this interview round (ledger C-7).
  const mayInvite = can('InviteMeetingAssistant') || view.seatLeadMayInvite === true;
  return {
    enabled, view, busy: snap.busy, error: active ? snap.error : null, ask: active ? snap.ask : null, proposals: active ? snap.proposals : NO_PROPOSALS,
    answerAsk: (yes) => {
      const ask = snap.ask;
      if (!yes || !ask || !callId) { publish(slot, { ask: null }); return Promise.resolve(false); }
      return actOnAssistant(callId, ask.action, { confirmOverUserBudget: true });
    },
    clearError: () => publish(slot, { error: null }),
    controls: assistantControls({ enabled, inCall: !!callId, canInvite: mayInvite, view }),
    invite: () => run('invite'), pause: () => run('pause'), resume: () => run('resume'), budgetResume: () => run('budget-resume'),
    dismiss: () => run('dismiss'),
    confirmingDismiss: active && snap.confirmingDismiss && assistantPresent(view),
    askDismiss: () => publish(slot, { confirmingDismiss: true }),
    answerDismiss: (yes) => { publish(slot, { confirmingDismiss: false }); return yes ? run('dismiss') : Promise.resolve(false); },
    acknowledge: () => run('ack'), extend: () => run('extend'),
    setVoice: (on) => (callId && enabled ? setAssistantVoice(callId, on) : Promise.resolve(false)),
    canSetVoice: mayInvite,
    youInvited: mayConfirm,
  };
}

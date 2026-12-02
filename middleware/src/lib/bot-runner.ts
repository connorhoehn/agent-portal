// Firing a bot — from a trigger to one governed run, with the brakes applied.
//
// Every trigger path (manual, cron, later pr_watch) converges here, so the
// guard ordering cannot drift between them: a disabled or paused bot refuses
// without leaving a run row (there was nothing to skip — the bot is off); a
// run-cap or budget refusal records a `skipped` bot_run, because a trigger
// that fired and was braked is an event the operator should see on the bot
// page, not a silent nothing.
//
// Dispatch reuses the existing machinery wholesale: repo-target bots go
// through dispatchGovernedRun (capture → review → gates → human), initiative
// bots enqueue an agent_jobs row for the fleet dispatcher. A bot adds no new
// way for code to change ungoverned.
//
// The work marketplace (dispatchWorkItem) is the bot-less sibling: a sized
// story or bug is authorized directly into a governed run bound to its work
// item, recorded as a bot_run with bot_id NULL. Same workspace machinery,
// same governance, no bot row.

import { exec } from '../providers/aurora.js';
import { config } from '../config.js';
import {
  getBot, createBotRun, finalizeBotRun, setPausedReason, markBotRan, countRunningRuns,
  dispatchedSpendInWindow, runCostSamples, mockRunBackedSettlements, botIsEssential,
  type BotRun, type Bot,
} from '../providers/bots.js';
import { spendLedgerMode } from '../providers/spend-ledger.js';
// Read-only imports. providers/budgets.ts owns the envelope's ledger shape and
// is not edited from here — the brake consumes listGrants exactly as the
// Budgets page does, so the number an SME is stopped by and the number they see
// come from one query.
import { listGrants, getBudget, type GrantRow } from '../providers/budgets.js';
import { getUser } from '../providers/identity.js';
import {
  getAgentProject, listAgentProjects, markCloned, type AgentProject,
} from '../providers/agent-projects.js';
import { getWorkItem, updateWorkItem, addWorkItemComment, type WorkItem } from '../providers/work-items.js';
import {
  enqueueJob, claimJob, markRunning, completeJob, cancelJob,
} from '../providers/agent-jobs.js';
import { asModelProvider } from './run-cost.js';
import { cutoffMessage } from './run-meter.js';
import { hasColumns } from '../providers/column-probe.js';
import { dispatchGovernedRun } from './sdlc-pipeline.js';
import { cloneIntoBox, CLONE_FAILURE } from './devbox-git.js';
import { hasLifeFor, lifetimePolicy } from './devbox-lifetime.js';
import {
  lifetimePoliciesFor, profileForBox, profileForInitiative, profileStamp, resolveTaskModel, type ModelResolution,
} from './devbox-profile.js';
import { reserveSpend, HOLD_GRACE_MS, type ReserveSpendResult } from './spend-holds.js';
import { bindHoldSource, releaseHold, expireHolds, expireHoldsWithTerminalOwners } from '../providers/spend-holds.js';
import { resolveDevboxArn, devboxDataClient } from './devbox-arn.js';
import { registerBox, getBoxBySession, appendEvent, removeBox, type BoxStatus } from './devbox-fleet.js';
import { currentMockScope } from '../mock/core/scope.js';

/** A workspace in one of these states has someone in it — see ensureWorkspace. */
const BUSY_BOX_STATUSES: ReadonlySet<BoxStatus> = new Set<BoxStatus>(['provisioning', 'running', 'waiting']);
import { playDispatchedRun } from './mock-bot-runner.js';
import { normalizeRuntimeSessionId } from './runtime-session.js';
import type { ForecastConfidence } from './bot-estimate.js';
import { selectDispatchForecast, type ForecastSamples } from './marketplace-estimate.js';
import { type SqlParameter } from '@aws-sdk/client-rds-data';

function s(name: string, value: string): SqlParameter { return { name, value: { stringValue: value } }; }
function toStr(v: unknown, f = ''): string { return typeof v === 'string' ? v : v == null ? f : String(v); }


// ─── The guard, pure ──────────────────────────────────────────────────────────

export interface FireGuardInput {
  enabled: boolean;
  pausedReason: string | null;
  maxRunsPerDay: number;
  budgetPerDayUsd: number | null;
  todayRunCount: number;
  todaySpendUsd: number;
}

export type FireDecision =
  | { kind: 'fire' }
  /** Nothing recorded — the bot is off, so the trigger had nothing to skip. */
  | { kind: 'refuse'; reason: string }
  /** Record a skipped bot_run: a live trigger was braked, which is visible history. */
  | { kind: 'skip'; reason: string }
  /** Record a skipped run AND self-pause — the hard daily-budget brake. */
  | { kind: 'pause'; reason: string };

/**
 * Whether this firing may proceed. Ordering is the contract: off/paused first
 * (cheapest, and any other answer would be misleading for a paused bot), then
 * the run cap (independent of cost, so a mispriced model cannot defeat it),
 * then the budget — which is the only one that flips the bot's own state.
 */
export function decideFire(bot: FireGuardInput): FireDecision {
  if (!bot.enabled) return { kind: 'refuse', reason: 'bot is disabled' };
  if (bot.pausedReason) return { kind: 'refuse', reason: `bot is paused: ${bot.pausedReason}` };
  // 0 is "never fires" — a deliberate off-switch, not a cap that was reached
  // today. Refuse (no run row) rather than skip: there was no live trigger
  // being braked, the bot is configured to never run.
  if (bot.maxRunsPerDay === 0) {
    return { kind: 'refuse', reason: 'maxRunsPerDay is 0 — this bot never fires' };
  }
  if (bot.todayRunCount >= bot.maxRunsPerDay) {
    return { kind: 'skip', reason: `max runs per day reached (${bot.maxRunsPerDay})` };
  }
  if (bot.budgetPerDayUsd != null && bot.todaySpendUsd >= bot.budgetPerDayUsd) {
    return { kind: 'pause', reason: 'daily budget reached' };
  }
  return { kind: 'fire' };
}

// ─── The bot-fire allocation brake, pure — OPT-IN, off by default ─────────────
//
// The doc flags this one as "worth an explicit decision", and the decision is:
// this must NOT be a hard brake, and it is OFF unless someone asks for it.
//
// ── Why not a hard brake, and why off by default ─────────────────────────────
// A cron bot IS the maintenance floor. `v_initiative_maintenance_30d` reads bot
// spend as the baseline cost of keeping an initiative's lights on, and an
// allocation is read *against* that floor — so a firing whose spend pushes the
// initiative past its allocation is the floor doing exactly its job, not a bot
// misbehaving. Braking the floor against the allocation is backwards: it would
// strand scheduled maintenance (dependency bumps, drift checks, evidence
// sweeps) the moment feature work ate the month's money — precisely when the
// repo most needs its lights kept on.
//
// It is also a DIFFERENT shape from the three human-facing soft brakes. Those
// answer 409 + confirmFlag, which only means anything to a human at a keyboard:
// a cron trigger has nobody to click "confirm". So the bot-appropriate outcome
// is not `confirm` but `skip` — the same visible, recorded skipped bot_run the
// run-cap already produces, so the operator sees on the bot page that a firing
// was braked and why, and the *next* trigger re-evaluates cleanly (when the
// monthly allocation resets, firing resumes on its own with no human un-pause).
//
// And it is NOT `pause`. Pausing self-strands: a bot that hit its initiative's
// allocation would stay paused for the rest of the period, killing every later
// maintenance firing until a human intervened — the exact stranding this brake
// exists to avoid. Skip is per-firing; pause is until-someone-notices.
//
// Default OFF (`enforceAllocation: false`) preserves the documented design
// wholesale — bot spend stays the floor, unbraked. An operator who wants a
// specific bot bounded by its initiative's allocation opts that one bot in.

export interface BotFireAllocationInput {
  /** Opt-in. False (the default firing path) → no brake, preserving the design
   *  where bot spend is the maintenance floor an allocation is read against.
   *  An operator turns this on per bot to bound its cron spend by the envelope. */
  enforceAllocation: boolean;
  /** The initiative's allocation this period. Null = unbudgeted, which is NOT
   *  zero — an unfunded initiative's maintenance is never braked, the same
   *  posture decideAllocation takes. */
  allocatedUsd: number | null;
  /** Attributed spend on the initiative so far this period. */
  spentUsd: number;
  /** Pessimistic (p75) projection of THIS firing's cost. */
  projectedCostUsd: number;
}

export type BotFireAllocationDecision =
  | { kind: 'proceed' }
  /** Record a skipped bot_run: a live cron trigger was braked, which is visible
   *  history on the bot page — never a self-pause, which would strand the rest
   *  of the period's maintenance. */
  | { kind: 'skip'; reason: string };

/**
 * Whether an OPT-IN cron firing fits inside its initiative's remaining
 * allocation. Pure, and a no-op unless the bot opted in — see the section note
 * for why this is a per-firing skip, never a hard stop or a self-pause, and why
 * it is off by default.
 */
export function decideBotFireAllocation(i: BotFireAllocationInput): BotFireAllocationDecision {
  if (!i.enforceAllocation || i.allocatedUsd == null) return { kind: 'proceed' };
  const remaining = i.allocatedUsd - i.spentUsd;
  if (i.projectedCostUsd <= remaining) return { kind: 'proceed' };
  if (remaining <= 0) {
    return {
      kind: 'skip',
      reason: `initiative allocation exhausted (${money(i.allocatedUsd)} allocated, ${money(i.spentUsd)} spent) — cron firing skipped while allocation enforcement is on for this bot`,
    };
  }
  return {
    kind: 'skip',
    reason: `projected ${money(i.projectedCostUsd)} would exceed the ${money(remaining)} left of this initiative's ${money(i.allocatedUsd)} allocation — cron firing skipped while allocation enforcement is on for this bot`,
  };
}

/**
 * The pipeline contract appended to EVERY dispatched mission. Capture diffs
 * the working tree (commit-per-capture commits on the agent's behalf), so an
 * agent that commits its own work leaves a clean tree and silently escapes
 * governance — a live audit caught exactly that: a successful run, zero
 * change captured. The contract line is the platform's, not the mission
 * author's, so it cannot be forgotten.
 */
const PIPELINE_CONTRACT =
  'Leave your changes UNCOMMITTED in the working tree — do not run git commit. ' +
  'The platform captures your diff, sends it through independent review and policy gates, and commits it for you.';

/** The written mission plus the operator's one-shot steering, when given. */
export function renderPrompt(promptTemplate: string, instruction?: string): string {
  const mission = instruction ? `${promptTemplate}\n\nFor this run specifically: ${instruction}` : promptTemplate;
  return `${mission}\n\n${PIPELINE_CONTRACT}`;
}

// ─── The concurrency ceiling, pure ────────────────────────────────────────────

/** Global cap on simultaneously-running bot_runs (bot AND marketplace). */
export function botMaxConcurrent(): number {
  const n = Number(process.env['BOT_MAX_CONCURRENT']);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

export type ConcurrencyDecision = { kind: 'proceed' } | { kind: 'refuse'; reason: string };

/**
 * Whether another run may start while `runningCount` are already going. The
 * count is global — every running bot_run, bot-fired or marketplace — because
 * the ceiling protects the shared devbox pool and the shared budget, neither
 * of which cares which trigger started a run.
 */
export function decideConcurrency(runningCount: number, ceiling = botMaxConcurrent()): ConcurrencyDecision {
  if (runningCount >= ceiling) {
    return { kind: 'refuse', reason: `concurrency ceiling (${ceiling}) reached` };
  }
  return { kind: 'proceed' };
}

/** The guard both dispatch paths share: count what runs, judge the ceiling. */
export async function checkConcurrency(): Promise<ConcurrencyDecision> {
  return decideConcurrency(await countRunningRuns());
}

// ─── The per-run budget gate, pure ────────────────────────────────────────────

export type RunBudgetDecision =
  | { kind: 'proceed' }
  /** The estimate exceeds the per-run budget and the operator has not
   *  confirmed — the route answers 409 with the estimate attached. */
  | { kind: 'confirm'; reason: string };

/**
 * Whether a firing may proceed against its per-run budget. The budget is a
 * soft cap: an estimate's p75 over it demands an explicit confirmOverRunBudget
 * from the operator rather than refusing outright — the estimate is a
 * forecast, not a bill.
 *
 * The flag it names is its OWN. Three soft gates can refuse one dispatch (this
 * one, the initiative allocation, the SME's sprint envelope) and each is a
 * different limit set by a different person; a confirmation that answered all
 * three would mean an operator waving through a fence they were never shown.
 */
export function decideRunBudget(
  budgetPerRunUsd: number | null | undefined,
  costUsdP75: number,
  confirmed: boolean,
): RunBudgetDecision {
  if (budgetPerRunUsd == null || costUsdP75 <= budgetPerRunUsd || confirmed) {
    return { kind: 'proceed' };
  }
  return {
    kind: 'confirm',
    reason: `estimated p75 cost $${costUsdP75.toFixed(2)} exceeds the per-run budget $${budgetPerRunUsd.toFixed(2)} — pass confirmOverRunBudget to dispatch anyway`,
  };
}

export interface AllocationState {
  /** The initiative's allocation for the period. Null = none set, which is
   *  "unbudgeted", not "zero" — an initiative nobody has funded yet must not be
   *  frozen by this brake. The Budgets page surfaces it as a blind spot. */
  allocatedUsd: number | null;
  /** Attributed spend so far this period. */
  spentUsd: number;
  /** Money held by dispatches still in flight (DE-34 spend holds). Counted
   *  as spent for the remainder, named separately in the reason. */
  heldUsd?: number;
  /** This period's attributed runs whose cost was never recorded (DE-33).
   *  They are in neither figure above, so while this is non-zero the brake
   *  asks for the same confirmation an overrun would. */
  unknownCostCount?: number;
  /** DE-55: what the maintenance floor takes off the top of the allocation —
   *  max(reserve, essential spend + essential holds). When given, `spentUsd`
   *  and `heldUsd` are the DISCRETIONARY figures, and the brake judges the
   *  discretionary remainder: allocated - floor - spent - held. Absent = 0,
   *  the arithmetic from before the reserve. */
  floorUsd?: number;
}

/** What the brake is asked to judge. A bare number is read as a p75 it may
 *  speak about precisely — the shape from before there was anything weaker
 *  than a per-point forecast to hand it. */
export interface AllocationForecast {
  /** The figure the brake tests against the remainder: the pessimistic end. */
  costUsdP75: number;
  /** The optimistic end, when the range is known. Present or not, the test is
   *  the same; it only changes how certain the refusal is allowed to sound. */
  costUsdP25?: number;
  /** How the forecast was made. Decides the wording, never the verdict. */
  confidence?: ForecastConfidence;
}

/** Like RunBudgetDecision, but a refusal carries the confidence it was made
 *  with — the route hands it to the operator so a bracket is never mistaken
 *  for a measurement. */
export type AllocationDecision =
  | { kind: 'proceed' }
  | { kind: 'confirm'; reason: string; confidence: ForecastConfidence };

const money = (n: number): string => `$${n.toFixed(2)}`;

/** The parenthetical that stops a weak forecast reading like a measurement.
 *  No em dash inside — the reason's first ' — ' is the remedy separator, and
 *  clients split on it. */
const CONFIDENCE_NOTE: Record<ForecastConfidence, string> = {
  scaled: '',
  'run-history': " (run-level history, not scaled to this item's size)",
  prior: ' (no history for this model yet: a deliberately wide prior)',
};

/**
 * Whether an unknown-cost run in the window trips a brake ON ITS OWN (DE-33).
 * Default true. Only a caller that can put a confirmation in front of a
 * person passes it on: the marketplace dispatch (POST /api/bots/dispatch-work,
 * whose deck renders the gate). Box tasks, a manual or cron bot firing, the
 * job dispatcher and a governed run have nobody to confirm "the remainder may
 * be optimistic", so for them unknown cost alone must not refuse; a real
 * overrun of the recorded remainder still does.
 */
export interface UnknownCostOptions {
  unknownCostTrips?: boolean;
}

/**
 * Whether a dispatch fits inside the initiative's remaining allocation.
 *
 * This is what makes a program-manager's allocation a brake rather than a
 * report. It is deliberately the SAME soft-cap shape as the per-run budget: a
 * forecast that overruns demands an explicit confirmation instead of refusing,
 * because the estimate is a forecast and the person dispatching may have good
 * reason to proceed. What it must never do is let a run start over an
 * exhausted allocation *silently*.
 *
 * The daily bot budget stays a HARD brake (it self-pauses the bot); this one
 * is soft, because it gates human-initiated work and a hard stop mid-sprint
 * with no override would strand an SME.
 *
 * ── Where the line sits between noisy and useless ────────────────────────────
 * The brake tests the **p75** of the range against the remainder, whatever the
 * confidence, and never the p25 or a midpoint. Testing p25 ("refuse only when
 * even the cheap outcome does not fit") would have kept this brake asleep for
 * exactly the case it exists for: a first dispatch against a $5 allocation,
 * where a $0.15–$1.50 prior's low end always fits. Testing p75 says "there is a
 * real chance this one run alone eats what is left", which is worth a
 * confirmation even when it is a bracket rather than a measurement — the brake
 * is soft, so a false alarm costs one click while a missed one costs money
 * someone deliberately fenced.
 *
 * The confidence therefore shapes the SENTENCE, not the verdict:
 *   scaled       one number, stated flatly — the range is size-aware evidence.
 *   run-history  the range, hedged as "may not fit", plus the caveat.
 *   prior        the same, plus "no history yet" and a cheaper-model remedy.
 * And when even the p25 is over the remainder the wording escalates to "even
 * the low end", because that overrun is near-certain on any basis. Exhaustion
 * is a fact about the ledger, not a forecast, so it carries no caveat at all.
 */
export function decideAllocation(
  allocation: AllocationState,
  forecast: number | AllocationForecast,
  confirmed: boolean,
  opts: UnknownCostOptions = {},
): AllocationDecision {
  const { allocatedUsd, spentUsd } = allocation;
  if (allocatedUsd == null || confirmed) return { kind: 'proceed' };

  const f: AllocationForecast = typeof forecast === 'number' ? { costUsdP75: forecast } : forecast;
  const heldUsd = allocation.heldUsd ?? 0;
  const unknown = allocation.unknownCostCount ?? 0;

  // Unknown cost is not "spent nothing" (DE-33). A run that reported no figure
  // is in neither sum, so the remainder below is optimistic by an unknown
  // amount; while any such run exists the dispatch asks the same confirmation
  // an overrun would, on its own, whatever the forecast — on a path that can
  // answer it (`unknownCostTrips`, see UnknownCostOptions).
  if (unknown > 0 && opts.unknownCostTrips !== false) {
    return {
      kind: 'confirm',
      reason: `${unknown} run${unknown === 1 ? '' : 's'} in this window ${unknown === 1 ? 'has' : 'have'} no recorded cost, so this initiative's ${money(allocatedUsd)} allocation may be further spent than the ${money(spentUsd)} recorded — record or accept the unknown cost, or pass confirmOverAllocation`,
      confidence: f.confidence ?? 'scaled',
    };
  }

  const floorUsd = allocation.floorUsd ?? 0;
  const remaining = allocatedUsd - floorUsd - spentUsd - heldUsd;
  if (f.costUsdP75 <= remaining) return { kind: 'proceed' };

  const held = heldUsd > 0 ? ` and ${money(heldUsd)} held by runs in flight` : '';
  // Said only when a floor is in play, so the pre-reserve sentences are unchanged.
  const floor = floorUsd > 0 ? `, ${money(floorUsd)} of it kept for maintenance` : '';
  // Exhausted: no forecast could fit, so say nothing about the forecast.
  if (remaining <= 0) {
    return {
      kind: 'confirm',
      reason: `this initiative's ${money(allocatedUsd)} allocation is exhausted (${money(spentUsd)} ${floorUsd > 0 ? 'discretionary ' : ''}spent${held}${floor}) — raise the allocation or pass confirmOverAllocation`,
      confidence: f.confidence ?? 'scaled',
    };
  }

  const confidence = f.confidence ?? 'scaled';
  const left = `the ${money(remaining)} left of this initiative's ${money(allocatedUsd)} allocation${floor}${heldUsd > 0 ? ` (${money(heldUsd)} held by runs in flight)` : ''}`;
  if (confidence === 'scaled' || f.costUsdP25 == null) {
    return {
      kind: 'confirm',
      reason: `estimated ${money(f.costUsdP75)} exceeds ${left} — raise it or pass confirmOverAllocation`,
      confidence,
    };
  }

  const range = `${money(f.costUsdP25)}–${money(f.costUsdP75)}`;
  const claim = f.costUsdP25 > remaining
    ? `even the low end of a ${range} forecast exceeds ${left}`
    : `a ${range} forecast may not fit ${left}`;
  return {
    kind: 'confirm',
    reason: `${claim}${CONFIDENCE_NOTE[confidence]} — raise it, pick a cheaper model, or pass confirmOverAllocation`,
    confidence,
  };
}

// ─── The sprint envelope, pure ────────────────────────────────────────────────
//
// A release manager grants a named SME a spend envelope for a sprint
// (budget_grants). Until now that envelope rendered on the Budgets page and
// nothing checked it — the doc listed enforcement as undone. This is the check,
// and the hard part is honesty about what the data supports.
//
// ── What is and is not claimed about who spent ───────────────────────────────
// bot_runs has never recorded who dispatched a run. The Budgets page is
// deliberate about that: GrantRow.initiativeSpendInWindowUsd is the
// INITIATIVE's spend inside the sprint window, explicitly not called the
// grantee's burn, because attributing initiative-wide spend to one SME would
// be a number nobody can support. That decision stands — this brake does not
// reuse that figure.
//
// Instead attribution starts going forward: bot_runs.dispatched_by records the
// session that authorized each run (schema/agent_run_attribution_schema.sql),
// and the envelope's burn is the sum of ONLY the runs carrying this caller's
// subject. So the number is small and truthful rather than large and invented:
//   - runs dispatched before the column existed count against nobody;
//   - cron firings and other people's dispatches count against nobody's
//     envelope, because nobody authorized them from inside one;
//   - the reason string always says the burn counts only runs recorded as
//     dispatched by this caller, so a small figure is never mistaken for
//     "this SME has barely spent".
// When the column is absent entirely the burn is UNKNOWN, not zero, and the
// brake says so — see attributionAvailable below.

export interface EnvelopeState {
  /** The envelope the release manager granted (budget_grants.allocated_usd). */
  allocatedUsd: number;
  /** Spend on runs this caller is RECORDED as having dispatched, inside the
   *  sprint window and attributed to this initiative. Never the initiative's
   *  window spend — see the section note. */
  attributedSpentUsd: number;
  /** false → bot_runs carries no dispatched_by column here yet, so the burn is
   *  unknown rather than zero. The brake then only fires on a forecast bigger
   *  than the WHOLE envelope, and says why it cannot say more. */
  attributionAvailable: boolean;
  /** Names the envelope in the refusal: 'Sprint 98 — Span metrics'. */
  sprintName?: string | null;
  /** Money held on this grant by the caller's dispatches still in flight
   *  (DE-34). Counted as spent for the remainder. */
  heldUsd?: number;
  /** Finished runs the caller dispatched in the window with no recorded cost
   *  (DE-33): in neither figure, so the brake confirms while non-zero. */
  attributedUnknownCount?: number;
}

export type EnvelopeDecision =
  | { kind: 'proceed' }
  | { kind: 'confirm'; reason: string; confidence: ForecastConfidence };

/** Said every time a burn figure appears, so a small number is never read as
 *  "this SME has hardly spent". No em dash: the first ' — ' is the remedy
 *  separator and clients split on it. */
const ATTRIBUTION_NOTE = ' (counting only runs recorded as dispatched by you)';
/** The same note when the burn is read from the spend ledger (the default
 *  since P-13): it counts everything booked to you on the initiative, your box
 *  tasks and agent chats as well as your dispatches, so "runs dispatched by
 *  you" would understate what the figure holds. */
const LEDGER_ATTRIBUTION_NOTE = ' (counting only spend recorded as yours on this initiative, box tasks and chats included)';
function attributionNote(): string {
  return spendLedgerMode() === 'ledger' ? LEDGER_ATTRIBUTION_NOTE : ATTRIBUTION_NOTE;
}

/**
 * A sprint name, made safe to embed in a reason string.
 *
 * Every reason on this surface is "claim — remedy", and clients (the portal's
 * overAllocationBody among them) split on the FIRST ' — ' to show the claim
 * without an API flag name in it. Sprint names here really do carry em dashes —
 * the seed's are literally 'Sprint 98 — Span metrics + decom' — so embedding
 * one raw lets data forge the delimiter and truncates the claim mid-sentence.
 * The em dash becomes a spaced en dash, which no client splits on and which
 * reads identically.
 */
function safeSprintName(name: string): string {
  return name.replace(/\s*—\s*/g, ' – ');
}

/**
 * Whether a dispatch fits inside the caller's own sprint envelope.
 *
 * Same soft-409 shape as the allocation brake — p75 against the remainder,
 * confidence shapes the sentence and never the verdict — but a DIFFERENT
 * limit, set by a different person, so it carries its own confirm flag. An
 * operator who confirmed "yes, over the initiative's allocation" has said
 * nothing about their personal envelope, and vice versa.
 *
 * No grant means no brake: this fires only for someone spending inside an
 * envelope. A release manager or hr-admin dispatching without one is the
 * allocation brake's business, not this one's.
 */
export function decideEnvelope(
  envelope: EnvelopeState,
  forecast: number | AllocationForecast,
  confirmed: boolean,
  opts: UnknownCostOptions = {},
): EnvelopeDecision {
  if (confirmed) return { kind: 'proceed' };

  const f: AllocationForecast = typeof forecast === 'number' ? { costUsdP75: forecast } : forecast;
  const confidence = f.confidence ?? 'scaled';
  const { allocatedUsd, attributedSpentUsd } = envelope;
  const named = envelope.sprintName
    ? `your ${money(allocatedUsd)} envelope on ${safeSprintName(envelope.sprintName)}`
    : `your ${money(allocatedUsd)} sprint envelope`;

  // Attribution not recorded here: the burn is unknown, so the only claim that
  // survives is about the envelope's SIZE. A forecast that would not fit even
  // an untouched envelope is worth a confirmation; anything smaller cannot be
  // judged without a burn, and inventing one is exactly what this refuses.
  if (!envelope.attributionAvailable) {
    if (f.costUsdP75 <= allocatedUsd) return { kind: 'proceed' };
    return {
      kind: 'confirm',
      reason: `estimated ${money(f.costUsdP75)} exceeds ${named} outright, and no run here is recorded as dispatched by anyone yet, so nothing is counted against it — ask for a larger envelope or pass confirmOverEnvelope`,
      confidence,
    };
  }

  // An unrecorded cost on one of the caller's own runs (DE-33): the burn is
  // understated by an unknown amount, so confirm on its own.
  const unknown = envelope.attributedUnknownCount ?? 0;
  if (unknown > 0 && opts.unknownCostTrips !== false) {
    return {
      kind: 'confirm',
      reason: `${unknown} run${unknown === 1 ? '' : 's'} you dispatched in this window ${unknown === 1 ? 'has' : 'have'} no recorded cost, so ${named} may be further spent than the ${money(attributedSpentUsd)} recorded — record or accept the unknown cost, or pass confirmOverEnvelope`,
      confidence,
    };
  }

  const heldUsd = envelope.heldUsd ?? 0;
  const remaining = allocatedUsd - attributedSpentUsd - heldUsd;
  if (f.costUsdP75 <= remaining) return { kind: 'proceed' };

  const held = heldUsd > 0 ? ` and ${money(heldUsd)} held by your runs in flight` : '';
  // Spent out: no forecast could fit, so say nothing about the forecast.
  if (remaining <= 0) {
    return {
      kind: 'confirm',
      reason: `${named} is spent out (${money(attributedSpentUsd)} ${spendLedgerMode() === 'ledger' ? 'spent' : 'dispatched'} by you${held}) — ask for a larger envelope or pass confirmOverEnvelope`,
      confidence,
    };
  }

  const left = `the ${money(remaining)} left of ${named}${attributionNote()}${heldUsd > 0 ? ` (${money(heldUsd)} held by your runs in flight)` : ''}`;
  if (confidence === 'scaled' || f.costUsdP25 == null) {
    return {
      kind: 'confirm',
      reason: `estimated ${money(f.costUsdP75)} exceeds ${left} — ask for a larger envelope or pass confirmOverEnvelope`,
      confidence,
    };
  }

  const range = `${money(f.costUsdP25)}–${money(f.costUsdP75)}`;
  const claim = f.costUsdP25 > remaining
    ? `even the low end of a ${range} forecast exceeds ${left}`
    : `a ${range} forecast may not fit ${left}`;
  return {
    kind: 'confirm',
    reason: `${claim}${CONFIDENCE_NOTE[confidence]} — ask for a larger envelope, pick a cheaper model, or pass confirmOverEnvelope`,
    confidence,
  };
}

/** The envelope a dispatch is judged against, plus the grant it came from so
 *  the 409 can name it. Null = no active grant for this caller here, which is
 *  "not braked", not "zero envelope". */
export interface ResolvedEnvelope extends EnvelopeState {
  grantId: string;
  sprintId: string | null;
  granteePersonId: string;
  /** Which initiative this envelope is on. Carried so a caller reading ALL of
   *  their envelopes (listActiveEnvelopes) can say where each one applies —
   *  loadEnvelope's own caller already knows, having asked for one initiative. */
  orgProjectId: string;
  orgProjectName: string | null;
  /** The envelope's burn window: the sprint's dates, null-unbounded on either
   *  side. Surfaced so a read of the envelope can say what period the burn
   *  covers rather than leaving it implicit. */
  startsOn: string | null;
  endsOn: string | null;
  sprintStatus: string | null;
  /** DE-36: the grant's stored hard cap; null/absent = allocated x the factor. */
  hardCapUsd?: number | null;
}

/**
 * A grant counts as ACTIVE when its sprint is `active`, or when it has no
 * sprint at all — an initiative-level standing grant is always in force and its
 * burn window is simply unbounded.
 *
 * One predicate, called by loadEnvelope, listActiveEnvelopes and
 * resolveActiveGrant, so the envelope an SME is braked by and the envelope the
 * read surface shows them can never be a different grant.
 */
function isActiveGrant(g: GrantRow): boolean {
  return g.sprintStatus === 'active' || g.sprintId == null;
}

/**
 * One grant → the envelope it defines, with the caller's own burn inside it.
 *
 * The burn is `bot_runs.dispatched_by` summed over this caller's subject only
 * (see the section note); when the attribution column is absent the sum is
 * meaningless and `attributionAvailable` is false, which every consumer must
 * read as UNKNOWN rather than zero.
 */
async function resolveEnvelope(grant: GrantRow, sessionSub: string, personId: string): Promise<ResolvedEnvelope> {
  const burn = await dispatchedSpendInWindow({
    orgProjectId: grant.orgProjectId, dispatchedBy: sessionSub,
    startsOn: grant.startsOn, endsOn: grant.endsOn,
  });
  return {
    grantId: grant.id,
    sprintId: grant.sprintId,
    sprintName: grant.sprintName,
    sprintStatus: grant.sprintStatus,
    granteePersonId: personId,
    orgProjectId: grant.orgProjectId,
    orgProjectName: grant.orgProjectName,
    startsOn: grant.startsOn,
    endsOn: grant.endsOn,
    allocatedUsd: grant.allocatedUsd,
    attributedSpentUsd: burn.spentUsd,
    attributionAvailable: burn.attributionAvailable,
    attributedUnknownCount: burn.unknownCount,
  };
}

/**
 * Every ACTIVE envelope this caller holds, across every initiative — the read
 * side of the brake below.
 *
 * An SME can be refused by decideEnvelope with no way to have seen the number
 * beforehand: the grants table on /admin/budgets is gated to the roles that
 * ALLOCATE money, and it reports the initiative's window spend rather than the
 * caller's own burn, which is a different figure. This resolves exactly what
 * the brake resolves — same grants read, same active predicate, same
 * dispatched_by sum — so "what is left" and "what stopped me" cannot disagree.
 *
 * Empty means no active grant, which is "not braked here", never "zero
 * envelope". Null means the caller cannot be resolved to an SME at all (no
 * session, no linked person, or a grants read that failed) — the same
 * do-not-guess posture loadEnvelope takes, so a read failure never renders as
 * "you have no money".
 */
export async function listActiveEnvelopes(
  sessionSub: string | undefined,
): Promise<ResolvedEnvelope[] | null> {
  if (!sessionSub) return null;
  try {
    const personId = (await getUser(sessionSub))?.personId;
    if (!personId) return null;
    const mine = (await listGrants()).filter((g) => g.granteePersonId === personId && isActiveGrant(g));
    return await Promise.all(mine.map((g) => resolveEnvelope(g, sessionSub, personId)));
  } catch (err) {
    console.warn('[bots] could not list the caller\'s sprint envelopes:', (err as Error).message);
    return null;
  }
}

/**
 * Resolve the caller's own envelope on an initiative: session subject → person
 * → their ACTIVE grant here → the burn of runs they dispatched in its window.
 *
 * Every step that cannot be answered returns null (no brake) rather than
 * guessing: no session, a user with no person_id (a platform operator is not
 * an SME), no grant, or a grants read that fails. A missing envelope must
 * never masquerade as an exhausted one.
 *
 * A grant counts as active when its sprint is `active`, or when it has no
 * sprint at all — an initiative-level standing grant is always in force, and
 * its burn window is simply unbounded. listGrants orders newest sprint first,
 * so with several the freshest window wins.
 */
export async function loadEnvelope(
  orgProjectId: string,
  sessionSub: string | undefined,
): Promise<ResolvedEnvelope | null> {
  const gate = await loadEnvelopeGate(orgProjectId, sessionSub);
  if (gate.kind === 'ok') return gate.envelope;
  if (gate.kind === 'unavailable') {
    // A brake that cannot read its own inputs must not become a refusal — the
    // allocation brake still stands behind it. (reserveSpend reads the gate
    // form and fails closed where BUDGET_FAIL_CLOSED says so, DE-36.)
    console.warn(`[bots] could not resolve the sprint envelope for ${orgProjectId}:`, gate.reason);
  }
  return null;
}

export type EnvelopeGate =
  | { kind: 'ok'; envelope: ResolvedEnvelope }
  /** Not an SME here: no session, no linked person, or no active grant. */
  | { kind: 'none' }
  /** The user, the grants or the burn could not be read. */
  | { kind: 'unavailable'; reason: string; error: unknown };

/**
 * loadEnvelope's tri-state form (DE-36): "not an SME here" and "could not
 * read" are different answers, and a money gate that fails closed must be
 * able to tell them apart.
 */
export async function loadEnvelopeGate(orgProjectId: string, sessionSub: string | undefined): Promise<EnvelopeGate> {
  if (!sessionSub) return { kind: 'none' };
  try {
    const user = await getUser(sessionSub);
    const personId = user?.personId;
    if (!personId) return { kind: 'none' };

    const grants = await listGrants(orgProjectId);
    const grant = grants.find((g) => g.granteePersonId === personId && isActiveGrant(g));
    if (!grant) return { kind: 'none' };
    // Same resolution listActiveEnvelopes uses, so the envelope that brakes a
    // dispatch and the envelope GET /api/sprints/envelopes shows are one row.
    const envelope = await resolveEnvelope(grant, sessionSub, personId);
    return { kind: 'ok', envelope: { ...envelope, hardCapUsd: grant.hardCapUsd ?? null } };
  } catch (error) {
    return { kind: 'unavailable', reason: (error as Error).message, error };
  }
}

// ─── Grant-scoped dispatch authorization, pure ───────────────────────────────
//
// DispatchAgentRun is role-wide: an `sme` holding it can dispatch against ANY
// initiative, not only the ones a release manager put them on. The envelope
// brake above enforces the *money* of a grant, but not the *right to be here* —
// an SME with no grant on an initiative is braked by nothing, because with no
// grant there is no envelope to overrun. This closes that: an SME may dispatch
// only where they hold an active grant.
//
// ── Why here and not in Cedar ────────────────────────────────────────────────
// Cedar decides on the request's principal/action/resource and the policy
// store — it cannot see budget_grants, which is live DB state keyed on
// (person, initiative, sprint). So "condition DispatchAgentRun on holding a
// grant" cannot be a Cedar policy; it is a DB-backed check, shaped like the
// other decide* functions so the route calls one pure verdict.
//
// ── Authorization, not a soft brake ──────────────────────────────────────────
// The three money gates are soft: a forecast is not a bill, and an operator may
// have good reason to spend over a fence, so they answer 409 + a confirmFlag.
// This is different in kind. "You have no grant here" is not a forecast the
// caller can knowingly override — it is a missing authorization, and a
// confirmFlag that waved it through would make grant-scoping cosmetic. So the
// verdict is hard: allow or deny (the route answers 403), no override flag.
//
// ── Who is grant-scoped ──────────────────────────────────────────────────────
// Only `sme`. An SME spends inside an envelope someone else authorized; the
// grant IS that authorization. org-leader / hr-admin / admin allocate and
// administer — they dispatch without a grant by design, so they always pass.
// Every other role never reaches a DispatchAgentRun route at all, and an
// unknown/absent role is not this function's to deny (open-mode demo identity,
// tests) — so anything that is not `sme` passes.

export type DispatchGrantDecision =
  | { kind: 'allow' }
  /** The route answers 403 — a missing grant is missing authorization, not a
   *  forecast, so there is no confirmFlag to override it. */
  | { kind: 'deny'; reason: string }
  /** The route answers 503: unavailable grant authority cannot authorize spend. */
  | { kind: 'unavailable'; reason: string };

const GRANT_AUTHORITY_UNAVAILABLE = 'Sprint access could not be verified. No work was started. Try again when access is available.';

/**
 * Whether this principal is authorized to dispatch against THIS initiative at
 * all — the authorization question, kept distinct from the money brakes. Only
 * `sme` is grant-scoped; see the section note. Pure: the route resolves the
 * role and the grant (resolveActiveGrant) and hands both here.
 */
export function decideGrantScopedDispatch(input: {
  role: string | null | undefined;
  hasActiveGrant: boolean;
  /** Whether the caller holds ANY grant on this initiative, active or not. A
   *  grant on a `planned` (not-yet-started) sprint is not active, but it exists
   *  — so the deny reason must say the grant is there and its sprint has not
   *  started, NOT tell them to request a grant they already hold. Optional so a
   *  caller that has not resolved it (or an older route) falls back to the
   *  no-grant-at-all wording rather than misreporting. */
  hasAnyGrant?: boolean;
  initiativeName?: string | null;
}): DispatchGrantDecision {
  if (input.role !== 'sme') return { kind: 'allow' };
  if (input.hasActiveGrant) return { kind: 'allow' };
  const where = input.initiativeName ? ` on ${input.initiativeName}` : ' here';
  // A grant exists but its sprint isn't active yet: don't send them to ask for
  // a grant they already hold — tell them the sprint hasn't started.
  if (input.hasAnyGrant) {
    return {
      kind: 'deny',
      reason: `you hold a sprint grant${where}, but its sprint has not started yet, so you cannot dispatch against this initiative — wait for the sprint to become active`,
    };
  }
  return {
    kind: 'deny',
    reason: `you hold no active sprint grant${where}, so you cannot dispatch against this initiative — ask the release manager for a grant`,
  };
}

/**
 * Resolve, for the grant-scoped check, whether the caller holds an ACTIVE grant
 * on an initiative: session subject → person → any active grant here. Mirrors
 * loadEnvelope's resolution (active = the grant's sprint is `active`, or the
 * grant is sprint-less and therefore standing). Missing identity returns null;
 * a failed authoritative read returns unavailable. Neither authorizes an SME.
 *
 * `hasAnyGrant` is the second signal decideGrantScopedDispatch needs: whether
 * the caller holds ANY grant here at all (active or not). An SME whose only
 * grant is on a not-yet-active sprint has `hasActiveGrant: false` but
 * `hasAnyGrant: true`, so the deny reason can say the grant exists rather than
 * tell them to request one they already hold.
 */
export async function resolveActiveGrant(
  orgProjectId: string,
  sessionSub: string | undefined,
): Promise<{ hasActiveGrant: boolean; hasAnyGrant: boolean; initiativeName: string | null }
  | { kind: 'unavailable'; reason: string } | null> {
  if (!sessionSub) return null;
  try {
    const user = await getUser(sessionSub);
    const personId = user?.personId;
    if (!personId) return null;
    const grants = await listGrants(orgProjectId);
    const mine = grants.filter((g) => g.granteePersonId === personId);
    const active = mine.some(isActiveGrant);
    return {
      hasActiveGrant: active,
      hasAnyGrant: mine.length > 0,
      initiativeName: grants[0]?.orgProjectName ?? null,
    };
  } catch (err) {
    console.warn(`[bots] could not resolve grant-scoped dispatch for ${orgProjectId}:`, (err as Error).message);
    return { kind: 'unavailable', reason: GRANT_AUTHORITY_UNAVAILABLE };
  }
}

/**
 * The combined grant-scoped verdict a route needs: resolve the caller's grant
 * context on this initiative, then judge it. One call, shared by every
 * dispatch surface (marketplace dispatch-work, promoting a finding into a job)
 * so "may this sme spend here" is answered identically everywhere it is asked
 * — previously inlined in routes/bots.ts alone, which let a second dispatch
 * path (POST /api/work/findings/:id/promote) skip the check entirely.
 */
export async function grantScopedDispatchVerdict(
  orgProjectId: string,
  session: { sub?: string; role?: string } | undefined,
): Promise<DispatchGrantDecision> {
  // Allocators and platform operators are governed by their existing capability
  // and money gates; only an SME spends against an authoritative sprint grant.
  if (session?.role !== 'sme') return { kind: 'allow' };
  const grantCtx = await resolveActiveGrant(orgProjectId, session?.sub);
  if (!grantCtx) return { kind: 'unavailable', reason: GRANT_AUTHORITY_UNAVAILABLE };
  if ('kind' in grantCtx) return grantCtx;
  return decideGrantScopedDispatch({
    role: session?.role,
    hasActiveGrant: grantCtx.hasActiveGrant,
    hasAnyGrant: grantCtx.hasAnyGrant,
    initiativeName: grantCtx.initiativeName,
  });
}

// ─── Dispatch ─────────────────────────────────────────────────────────────────

export type FireResult =
  | { ok: true; run: BotRun }
  | {
    ok: false; reason: string; run?: BotRun;
    /** A money refusal from reserveSpend (DE-34), so the route can answer the
     *  same 409/403/503 shapes the dispatch route does. */
    refusal?: Exclude<ReserveSpendResult, { kind: 'held' }>;
  };

/**
 * Make sure the bot's target repository is checked out in a live workspace.
 *
 * "Live" means both halves: the project knows a session AND the fleet registry
 * knows a box for it — the registry is in-memory, so a middleware restart (or
 * a workspace wipe) leaves session ids that point at nothing. Bots re-clone on
 * demand rather than assume, the same posture Codebases takes.
 */
async function ensureWorkspace(
  project: AgentProject,
  /**
   * Who the computer belongs to and which initiative it is charged to.
   *
   * Without it every dispatch registered an UNATTRIBUTED box — no owner, no
   * initiative — and `lib/devbox-visibility.ts` shows those to org-wide roles
   * only. So an SME dispatched work, the run started, and the computer it ran
   * on was invisible in their own Computer Lab: the fleet's central surface
   * silently omitted the thing the dispatch had just created.
   */
  attribution?: { ownerId?: string | undefined; projectId?: string | undefined },
): Promise<
  { ok: true; sessionId: string; boxId: string } | { ok: false; error: string }
> {
  const existing = project.sessionId ? getBoxBySession(project.sessionId) : null;
  // A codebase's workspace is reused only while nobody is working in it. Two
  // dispatches against one codebase used to land in ONE checkout at once: the
  // second run edited the tree under the first, and commit-per-capture then
  // pinned a mixture of both runs' work to whichever capture came first. A
  // busy workspace (a run in flight, a run waiting on its operator, a microVM
  // still coming up) gets a sibling checkout in a fresh session instead.
  const busy = existing != null && BUSY_BOX_STATUSES.has(existing.status);
  // Nor is a workspace reused once its box lacks the ceiling for one default
  // task plus grace (DE-48 rule 3): the reaper would stop it under the run.
  // Judged by the box's own profile policy; a spent box is left to the reaper
  // and this dispatch gets a fresh session, exactly like a busy one.
  const spent = existing != null && !busy
    && !hasLifeFor(existing, (await lifetimePoliciesFor([existing])).get(existing.id) ?? lifetimePolicy());
  if (project.sessionId && existing && !busy && !spent) return { ok: true, sessionId: project.sessionId, boxId: existing.id };

  const arn = await resolveDevboxArn();
  if (!arn) return { ok: false, error: 'the devbox runtime is not deployed' };

  // Keep the project's session id when it satisfies the runtime's ≥33-char
  // rule — the workspace may still hold the checkout — else mint a fresh one.
  // A busy workspace's id is exactly the one not to keep.
  const sessionId = normalizeRuntimeSessionId(busy || spent ? undefined : project.sessionId);

  // The box is minted BEFORE the clone, as `provisioning`: the clone is what
  // boots the microVM, and a computer that exists in the fleet while it comes
  // up is the honest picture — the lab shows it arriving rather than popping
  // into existence already busy. A failed clone REMOVES it again, which is what
  // keeps the old rule ("register only once the clone succeeded"): no
  // live-looking entry survives for a workspace with no checkout, so the
  // registry check at the top can never trust a failed clone on the next fire.
  // `provisioning` is busy, so a second dispatch arriving mid-clone gets its
  // own workspace rather than this half-made one.
  const minted = !getBoxBySession(sessionId);
  // The box is created under its initiative's devbox profile (DE-40) and
  // keeps that version for life.
  const profile = await profileForInitiative(attribution?.projectId ?? project.orgProjectId ?? null);
  const box = registerBox({
    sessionId,
    ...(attribution?.ownerId ? { ownerId: attribution.ownerId } : {}),
    ...(attribution?.projectId ? { projectId: attribution.projectId } : {}),
    ...(minted ? { status: 'provisioning' as const } : {}),
    profile: profileStamp(profile),
  });
  const unmint = (): void => { if (minted) removeBox(box.id); };

  // The one clone path (DE-45): the git entrypoint with a per-run read token
  // when DEVBOX_GIT_ENTRYPOINT is on, the legacy shell clone otherwise.
  const outcome = await cloneIntoBox({
    client: devboxDataClient(), arn, sessionId, project,
    runRef: `clone:${sessionId}`, callerSub: attribution?.ownerId ?? null,
  });
  if (!outcome.ok) {
    const line = outcome.output.split('\n').find((l) => CLONE_FAILURE.test(l))?.trim()
      ?? outcome.error?.replace(/^clone failed:\s*/, '')
      ?? outcome.output.slice(-200).trim();
    console.warn(`[bots] clone failed for ${project.repoFullName} via ${outcome.via}: ${line} (${outcome.redacted})`);
    unmint();
    return { ok: false, error: `clone failed: ${line}` };
  }

  await markCloned(project.id, sessionId);
  return { ok: true, sessionId, boxId: box.id };
}

/**
 * The model a governed run may use (DE-40), checked BEFORE a workspace is
 * cloned: the codebase's live box keeps the profile it was created under,
 * else the initiative's current one. dispatchGovernedRun repeats the check
 * against the box it actually runs in; this one only spares a clone (and the
 * box it mints) for a run that would be refused anyway.
 */
async function preflightTaskModel(project: AgentProject, initiativeId: string | null, model: string | null): Promise<ModelResolution> {
  const box = project.sessionId ? getBoxBySession(project.sessionId) : null;
  const profile = await profileForBox(box ?? { projectId: initiativeId ?? undefined });
  return resolveTaskModel(profile, model);
}

/**
 * The initiative a bot spends against, for the opt-in allocation brake: an
 * initiative-target bot names it directly (org_project_id); a repo-target bot
 * inherits it from the codebase it maintains (agent_projects.org_project_id).
 * Null when neither resolves — an untargeted or unlinked bot has no allocation
 * to be braked by, which the brake reads as "unbudgeted", never "zero".
 */
export async function resolveBotInitiativeId(bot: Pick<Bot, 'orgProjectId' | 'agentProjectId'>): Promise<string | null> {
  if (bot.orgProjectId) return bot.orgProjectId;
  if (bot.agentProjectId) {
    const project = await getAgentProject(bot.agentProjectId);
    return project?.orgProjectId ?? null;
  }
  return null;
}

/**
 * The pessimistic (p75) projection of this firing's cost, through the SAME
 * forecast selector the marketplace money gates use (selectDispatchForecast) —
 * so the number that brakes a bot fire and the number that brakes a hand
 * dispatch come from one chain. A bot carries no story points, so this is the
 * run-level forecast (scoped to the bot's repo when it has one, else
 * model-wide), falling back to the model's static prior when there is no
 * history yet.
 */
async function botFireForecast(model: string, agentProjectId: string | null): Promise<AllocationForecast> {
  const samples: ForecastSamples = {
    perPointRepo: null,
    perPointModel: null,
    runRepo: agentProjectId ? await runCostSamples(model, agentProjectId) : null,
    runModel: await runCostSamples(model, null),
  };
  const f = selectDispatchForecast(model, null, samples);
  return { costUsdP75: f.estimate.costUsdP75, costUsdP25: f.estimate.costUsdP25, confidence: f.confidence };
}

/**
 * The spend hold for one firing of a bot, whatever the trigger: manual, cron
 * and pr_watch all go through here so none takes a run slot another path
 * cannot see. A scheduled trigger (anything but manual) is judged without
 * confirm flags; an essential bot's scheduled firing spends the maintenance
 * reserve (DE-55).
 */
export async function reserveBotFiring(
  bot: Bot,
  trigger: 'manual' | 'cron' | 'pr_watch',
  dispatchedBy: string | null,
  confirmed?: { allocation?: boolean; envelope?: boolean; userBudget?: boolean },
): Promise<ReserveSpendResult> {
  const scheduled = trigger !== 'manual';
  return reserveSpend({
    initiativeId: await resolveBotInitiativeId(bot), actorId: dispatchedBy, source: 'bot_run',
    forecast: await botFireForecast(bot.model, bot.agentProjectId),
    ...(confirmed ? { confirmed } : {}),
    essential: scheduled && botIsEssential(bot) && !bot.enforceAllocation,
    expiresInMs: dispatchHoldTtlMs(),
  });
}

/** The skipped-run outcome gate tag for a refused hold (shared by cron and pr_watch). */
export function refusalGate(held: Exclude<ReserveSpendResult, { kind: 'held' }>): { gate?: string } {
  return held.kind === 'limited' ? { gate: 'run-limit' } : held.kind === 'paused' ? { gate: 'paused' }
    : 'gate' in held && held.gate ? { gate: held.gate } : {};
}

/** Dispatch one run of a bot. The single entry point for every trigger. */
/**
 * Who a change captured by a bot run answers to (DE-43): the person who
 * pressed run, else — a cron firing nobody pressed — the bot's author, who
 * wrote the standing mission. Never null for a bot with a recorded creator.
 */
export function botChangeRequester(bot: { createdBy?: string | null }, dispatchedBy?: string | null): string | null {
  return dispatchedBy ?? bot.createdBy ?? null;
}

export async function fireBot(botId: string, opts: {
  trigger: 'manual' | 'cron' | 'pr_watch';
  /** One-shot steering, appended to the mission for this run only. */
  instruction?: string;
  /** The session subject that authorized this firing, recorded on the run so a
   *  sprint envelope can be burned down against a person. Absent for cron and
   *  pr_watch: nobody authorized those from inside an envelope, and inventing
   *  an owner for them is exactly what the envelope brake must not do. */
  dispatchedBy?: string | null;
  /** The manual route's confirm flags, for the held allocation/envelope brakes. */
  confirmed?: { allocation?: boolean; envelope?: boolean; userBudget?: boolean };
}): Promise<FireResult> {
  const bot = await getBot(botId);
  if (!bot) return { ok: false, reason: 'no such bot' };

  const decision = decideFire(bot);
  if (decision.kind === 'refuse') return { ok: false, reason: decision.reason };
  if (decision.kind === 'skip' || decision.kind === 'pause') {
    if (decision.kind === 'pause') await setPausedReason(bot.id, decision.reason);
    const run = await createBotRun({
      botId: bot.id, trigger: opts.trigger, status: 'skipped',
      dispatchedBy: opts.dispatchedBy ?? null,
      outcome: { reason: decision.reason },
    });
    return { ok: false, reason: decision.reason, ...(run ? { run } : {}) };
  }

  // The spend hold (DE-34), before any side effect — markBotRan included. The
  // firing's p75 is held under the initiative lock so every other brake sees
  // this money in flight. Every firing is judged now, by the limit it spends:
  //   - a manual firing is a person's dispatch: hard caps, the discretionary
  //     allocation, their envelope and their user budget (confirmable through
  //     the route's flags);
  //   - a scheduled firing of an ESSENTIAL bot (COALESCE(essential, trigger =
  //     'cron'), DE-55) is the maintenance floor: the initiative's hard cap,
  //     then its maintenance reserve, spilling into discretionary money while
  //     the initiative allows it — never an envelope or a user budget;
  //   - a scheduled firing of a non-essential bot, or of a bot that opted into
  //     `enforce_allocation`, is discretionary spend nobody can confirm.
  // A refused scheduled firing records a *skipped* bot_run (never a
  // self-pause) and the next cycle re-evaluates once money frees.
  const scheduled = opts.trigger !== 'manual';
  const held = await reserveBotFiring(bot, opts.trigger, opts.dispatchedBy ?? null, opts.confirmed);
  if (held.kind !== 'held') {
    if (!scheduled) return { ok: false, reason: held.reason, refusal: held };
    // Nobody is there to pass a confirm flag for a scheduled firing, so the
    // refusal is a visible skip, said as one.
    const reason = `${opts.trigger} firing skipped: ${held.reason}`;
    const run = await createBotRun({
      botId: bot.id, trigger: opts.trigger, status: 'skipped',
      dispatchedBy: opts.dispatchedBy ?? null,
      outcome: { reason, ...refusalGate(held) },
    });
    return { ok: false, reason, refusal: held, ...(run ? { run } : {}) };
  }
  const holdId = held.holdId;

  // The global ceiling, after the bot's own brakes: a capped or paused bot
  // reports its own state, not the fleet's. A braked trigger is visible
  // history, same as the run cap.
  const congestion = await checkConcurrency();
  if (congestion.kind === 'refuse') {
    await releaseHold(holdId);
    const run = await createBotRun({
      botId: bot.id, trigger: opts.trigger, status: 'skipped',
      dispatchedBy: opts.dispatchedBy ?? null,
      outcome: { reason: congestion.reason },
    });
    return { ok: false, reason: congestion.reason, ...(run ? { run } : {}) };
  }

  const prompt = renderPrompt(bot.prompt, opts.instruction);

  // last_run_at is recorded BEFORE dispatch, not after: the boot catch-up and
  // a cron firing can interleave, and marking first means the second of the
  // two sees a fresh last_run_at (and today's run count) instead of both
  // firing. A dispatch that then fails still shows a truthful "last fired".
  await markBotRan(bot.id);

  if (bot.agentProjectId) {
    const project = await getAgentProject(bot.agentProjectId);
    if (!project) { await releaseHold(holdId); return { ok: false, reason: 'the bot\'s target codebase no longer exists' }; }

    const allowed = await preflightTaskModel(project, bot.orgProjectId ?? project.orgProjectId ?? null, bot.model);
    if (!allowed.ok) {
      await releaseHold(holdId);
      const run = await createBotRun({
        botId: bot.id, trigger: opts.trigger, status: 'failed',
        dispatchedBy: opts.dispatchedBy ?? null,
        outcome: { error: allowed.error, code: 'MODEL_NOT_ALLOWED', allowedModels: allowed.allowed },
      });
      return { ok: false, reason: allowed.error, ...(run ? { run } : {}) };
    }

    const ws = await ensureWorkspace(project, {
      projectId: bot.orgProjectId ?? project.orgProjectId ?? undefined,
      ownerId: opts.dispatchedBy ?? bot.createdBy ?? undefined,
    });
    if (!ws.ok) {
      await releaseHold(holdId);
      const run = await createBotRun({
        botId: bot.id, trigger: opts.trigger, status: 'failed',
        dispatchedBy: opts.dispatchedBy ?? null,
        outcome: { error: ws.error },
      });
      return { ok: false, reason: ws.error, ...(run ? { run } : {}) };
    }

    const started = await dispatchGovernedRun({
      project, prompt, model: bot.model, sessionId: ws.sessionId,
      // The change this run captures answers to whoever pressed run, else
      // (a cron firing) the bot's author (DE-43). The run row's own
      // dispatched_by stays the person, so a cron run records none.
      ...(opts.dispatchedBy ? { dispatchedBy: opts.dispatchedBy } : {}),
      requestedBy: botChangeRequester(bot, opts.dispatchedBy),
      // The money is held above; the bot_run below is what settles it.
      holdId,
    });
    if (!started.ok) {
      await releaseHold(holdId);
      const run = await createBotRun({
        botId: bot.id, trigger: opts.trigger, status: 'failed',
        dispatchedBy: opts.dispatchedBy ?? null,
        outcome: { error: started.error, sessionId: ws.sessionId, boxId: ws.boxId },
      });
      return { ok: false, reason: started.error, ...(run ? { run } : {}) };
    }

    const run = await createBotRun({
      botId: bot.id, trigger: opts.trigger, runId: started.runId,
      ceiling: botMaxConcurrent(), dispatchedBy: opts.dispatchedBy ?? null,
      outcome: { sessionId: ws.sessionId, boxId: ws.boxId, ...(holdId ? { holdId } : {}) },
    });
    // A ceiling refusal here leaves the governed run live (it started above);
    // the hold stays with it until expiry rather than freeing money a run is
    // spending — the ceiling itself is now atomic (insertBotRun).
    if (!run) return { ok: false, reason: 'could not record the bot run' };
    if (holdId) await bindHoldSource(holdId, 'bot_run', run.id);
    return { ok: true, run };
  }

  // Initiative-target (or untargeted) bot: queue work for the fleet dispatcher
  // rather than a repo-bound governed run. requiresReview rides the payload —
  // the dispatcher parks the artifact at awaiting_review unless it is false.
  // The bot's model rides too, else the dispatcher falls back to its default
  // and the bot's configured model is silently ignored.
  const job = await enqueueJob({
    kind: 'devbox:task', title: bot.name,
    payload: { prompt, requiresReview: bot.requiresReview, botId: bot.id, model: bot.model },
    // Also on the column, not just in the payload: the queue joins bots on it
    // to name the mission behind a scheduled job.
    botId: bot.id,
  });
  if (!job) { await releaseHold(holdId); return { ok: false, reason: 'could not enqueue the job' }; }
  const run = await createBotRun({
    botId: bot.id, trigger: opts.trigger, jobId: job.id, ceiling: botMaxConcurrent(),
    dispatchedBy: opts.dispatchedBy ?? null,
    ...(holdId ? { outcome: { holdId } } : {}),
  });
  if (!run) { await releaseHold(holdId); return { ok: false, reason: 'could not record the bot run' }; }
  // The job dispatcher skips the hold for a bot-owned job (it reads job.botId),
  // so this one hold is the only money held for the firing.
  if (holdId) await bindHoldSource(holdId, 'bot_run', run.id);
  return { ok: true, run };
}

// ─── Marketplace dispatch ─────────────────────────────────────────────────────

export interface DispatchCandidate { id: string; repoFullName: string }

export type DispatchDecision =
  | { kind: 'proceed'; agentProjectId: string }
  | { kind: 'error'; status: number; error: string; options?: DispatchCandidate[] };

/**
 * Whether a work item may be dispatched, and against which codebase. Pure —
 * the refusal matrix in one place, judgeable without a database. Ordering:
 * item-shape refusals (type, status) come before codebase resolution, because
 * "pick a codebase" is a useless answer for an epic or a done item.
 *
 * `callerRole` only steers the no-codebase message's wording: `/admin/projects`
 * (Codebases) is an hr-admin-only page, so telling every other role to "link
 * one in Codebases" sends them at a page that redirects them away. Omitted or
 * `hr-admin` keeps the actionable original; anyone else hears the human
 * remedy instead.
 */
export function decideDispatch(
  item: Pick<WorkItem, 'type' | 'status'>,
  codebases: DispatchCandidate[],
  agentProjectId?: string,
  callerRole?: string | null,
): DispatchDecision {
  if (item.type !== 'story' && item.type !== 'bug') {
    return { kind: 'error', status: 400, error: 'only stories and bugs dispatch — epics roll up, they do not run' };
  }
  // open or in_progress may (re)dispatch; done/cancelled are finished and
  // in_review already has a change awaiting a human — dispatching over it
  // would race the review.
  if (item.status !== 'open' && item.status !== 'in_progress') {
    return { kind: 'error', status: 400, error: `a ${item.status} work item cannot be dispatched` };
  }
  if (codebases.length === 0) {
    const error = callerRole == null || callerRole === 'hr-admin'
      ? 'no codebase delivers this initiative — link one in Codebases'
      : 'no codebase delivers this initiative — ask a program owner to link a codebase in Codebases';
    return { kind: 'error', status: 400, error };
  }
  if (agentProjectId) {
    const chosen = codebases.find((c) => c.id === agentProjectId);
    if (!chosen) {
      return { kind: 'error', status: 400, error: 'that codebase does not deliver this initiative' };
    }
    return { kind: 'proceed', agentProjectId: chosen.id };
  }
  if (codebases.length > 1) {
    return {
      kind: 'error', status: 409,
      error: 'multiple codebases deliver this initiative — pick one',
      options: codebases,
    };
  }
  return { kind: 'proceed', agentProjectId: codebases[0]!.id };
}

/**
 * The work item rendered as a mission: what to do (title, description,
 * labels), which item it serves (so the trail from run back to story survives
 * in the prompt itself), and the standing instruction that governance — not
 * the agent — delivers the result.
 */
export function renderWorkItemPrompt(
  item: Pick<WorkItem, 'id' | 'key' | 'type' | 'title' | 'description' | 'labels' | 'storyPoints'>,
  instruction?: string,
): string {
  const reference = item.key ? `${item.key} [${item.id}]` : item.id;
  const preamble = item.storyPoints != null
    ? `Work item ${reference} (${item.type}, ${item.storyPoints} pts)`
    : `Work item ${reference} (${item.type})`;
  // Title FIRST, identifier under it. `lib/sdlc-pipeline.ts::titleFrom` names a
  // captured change after the prompt's first line, so the other order filled
  // the review queue with rows called "Work item wi-auth-e2-b3 (bug, 2 pts)" —
  // the bookkeeping, never the work. Same for the fleet's `currentTask`, which
  // is the line an operator reads off a computer in the lab.
  const parts = [`${item.title}\n${preamble}`];
  if (item.description) parts.push(item.description);
  if (item.labels.length > 0) parts.push(`Labels: ${item.labels.join(', ')}`);
  if (instruction) parts.push(`For this run specifically: ${instruction}`);
  parts.push(PIPELINE_CONTRACT);
  return parts.join('\n\n');
}

export type DispatchWorkResult =
  | { ok: true; run: BotRun }
  | { ok: false; status: number; error: string; options?: DispatchCandidate[] };

/** The item and the codebase a dispatch resolved to, or the refusal it earned. */
export type WorkItemPreflight =
  | { ok: true; item: WorkItem; agentProjectId: string }
  | { ok: false; status: number; error: string; options?: DispatchCandidate[] };

/**
 * Everything that can refuse a dispatch on SHAPE — before a single question
 * about money is asked.
 *
 * Split out of dispatchWorkItem so the route can run it first. The gates used
 * to run the other way round, and the result was an interrogation nobody
 * should sit through: a `done` work item that also overran its initiative's
 * allocation answered "confirm you want to spend over budget", and only once
 * the operator had confirmed did it answer "a done work item cannot be
 * dispatched". Never ask someone to authorize spending on something that was
 * never dispatchable.
 *
 * Resolving the codebase here is the second reason: the brake can then price
 * against the repo the run will actually use, even when the caller left it to
 * the server to pick.
 *
 * `callerRole` feeds decideDispatch's no-codebase wording. `knownItem` lets a
 * caller that already fetched the item (the route resolves it once, up front,
 * for the grant-scoped authorization check that now runs before this) hand it
 * in rather than pay a second lookup.
 */
export async function preflightWorkItem(
  workItemId: string,
  agentProjectId?: string,
  callerRole?: string | null,
  knownItem?: WorkItem,
): Promise<WorkItemPreflight> {
  const item = knownItem ?? await getWorkItem(workItemId);
  if (!item) return { ok: false, status: 404, error: 'no such work item' };

  const codebases = (await listAgentProjects())
    .filter((p) => p.orgProjectId != null && p.orgProjectId === item.projectId)
    .map((p) => ({ id: p.id, repoFullName: p.repoFullName }));
  const decision = decideDispatch(item, codebases, agentProjectId, callerRole);
  if (decision.kind === 'error') {
    return {
      ok: false, status: decision.status, error: decision.error,
      ...(decision.options ? { options: decision.options } : {}),
    };
  }
  return { ok: true, item, agentProjectId: decision.agentProjectId };
}

/**
 * Authorize a story or bug into a governed run — the marketplace's dispatch.
 *
 * No bot exists here: the work item is the mission and the bot_run rides with
 * bot_id NULL. The codebase is resolved from the initiative the item belongs
 * to (agent_projects.org_project_id); one match dispatches, several demand a
 * choice (409 + options), none is a setup error the operator must fix in
 * Codebases. The estimate the operator authorized against is echoed onto the
 * bot_run outcome so estimate-vs-actual calibration has both halves.
 */
export async function dispatchWorkItem(input: {
  workItemId: string;
  model: string;
  agentProjectId?: string;
  instruction?: string;
  actor?: string;
  /** The estimate shown at authorize time, echoed onto the bot_run outcome. */
  estimate?: Record<string, unknown>;
  /** A preflight the caller already ran (routes do, so shape refusals land
   *  before the budget gates). Omitted → run it here, so a direct caller still
   *  gets every refusal. */
  preflight?: Extract<WorkItemPreflight, { ok: true }>;
  /** The spend hold the route took (DE-34), or null when none was written.
   *  Bound to the bot_run once it exists; released on every failure below. */
  holdId?: string | null;
  /** The operator's per-run cap from the request (DE-35): persisted on the
   *  bot_run outcome so the reconcile's overRunBudget flag can judge it. */
  budgetPerRunUsd?: number | null;
}): Promise<DispatchWorkResult> {
  const holdId = input.holdId ?? null;
  const fail = async (result: Extract<DispatchWorkResult, { ok: false }>): Promise<DispatchWorkResult> => {
    await releaseHold(holdId);
    return result;
  };
  const pre = input.preflight ?? await preflightWorkItem(input.workItemId, input.agentProjectId);
  if (!pre.ok) {
    return fail({
      ok: false, status: pre.status, error: pre.error,
      ...(pre.options ? { options: pre.options } : {}),
    });
  }
  const item = pre.item;

  // The global ceiling, before any workspace side effect: a refused dispatch
  // leaves the work item exactly as it was — no run row, no status flip — so
  // the operator retries when a slot frees up.
  const congestion = await checkConcurrency();
  if (congestion.kind === 'refuse') {
    return fail({ ok: false, status: 429, error: congestion.reason });
  }

  const project = await getAgentProject(pre.agentProjectId);
  if (!project) return fail({ ok: false, status: 404, error: 'the chosen codebase no longer exists' });

  // Claim the work item BEFORE any dispatch side effect, atomically: only an
  // 'open' item flips to in_progress, and no returned row means another
  // dispatch got there first — the read-then-dispatch race two interleaved
  // authorizations used to win together. (A failed run hands the item back to
  // 'open' via reconcile, so retries re-claim cleanly.)
  //
  // Through updateWorkItem (expectStatus is its own compare-and-swap guard),
  // not a raw `exec()`, so this works in mock mode too — a raw exec() here
  // always hit real Aurora regardless of config.mock.aurora and 500'd every
  // dispatch that reached this far in dev:mock (org-leader.md defect #3's
  // deeper half, past the codebase-400 fix).
  const claimedItem = await updateWorkItem(item.id, { status: 'in_progress', expectStatus: 'open' });
  if (!claimedItem) {
    return fail({ ok: false, status: 409, error: 'this work item is already being worked' });
  }
  // Every revert also gives the held money back: a claim lost, a workspace
  // 503, a ceiling null — nothing after the hold and before the run is live
  // may leave a `held` row behind.
  const revertClaim = async (): Promise<void> => {
    await releaseHold(holdId);
    await updateWorkItem(item.id, { status: 'open', expectStatus: 'in_progress' }).catch((err: unknown) =>
      console.warn(`[bots] could not revert claim on ${item.id}:`, (err as Error).message));
  };

  const prompt = renderWorkItemPrompt(item, input.instruction);

  // The shallow simulation is for having NO DEVBOX RUNTIME, which is a
  // different question from whether Aurora is mocked — and asking the wrong
  // one cost the whole governed beat offline. `dev:mock` resolves a mock
  // runtime ARN and `mock/devbox-shell.ts` answers it (that is the entire
  // reason those exist), so a marketplace dispatch there CAN check out a
  // workspace, capture a real diff and reach the review gate — exactly as a
  // repo-target bot already did through the same fake microVM. Branching on
  // `config.mock.aurora` skipped all of it and handed back a run that had
  // changed nothing, so offline the marketplace was the one dispatch path
  // that never exercised governance.
  //
  // Deliberately AFTER the claim: the compare-and-swap above is the only
  // thing stopping two dispatches working one item, and it must hold in both
  // worlds.
  //
  // Also whenever the request runs inside a scoped mock world: the real path
  // below mints a computer in the fleet registry, which no scope forks, and
  // computers are ephemeral — a walk must neither create nor depend on one.
  if (currentMockScope() !== undefined || !await resolveDevboxArn()) {
    return simulateMarketplaceDispatch({
      item, project, prompt, model: input.model, revertClaim, holdId,
      ...(input.budgetPerRunUsd != null ? { budgetPerRunUsd: input.budgetPerRunUsd } : {}),
      ...(input.actor ? { actor: input.actor } : {}),
      ...(input.estimate ? { estimate: input.estimate } : {}),
    });
  }

  const allowed = await preflightTaskModel(project, item.projectId, input.model);
  if (!allowed.ok) { await revertClaim(); return { ok: false, status: 400, error: allowed.error }; }

  const ws = await ensureWorkspace(project, {
    projectId: item.projectId, ...(input.actor ? { ownerId: input.actor } : {}),
  });
  if (!ws.ok) { await revertClaim(); return { ok: false, status: 503, error: ws.error }; }

  // The work item rides the dispatch rather than being stitched on afterwards.
  // It used to be a raw `UPDATE agent_project_runs SET work_item_id` here,
  // guarded by `!config.mock.aurora` — so the binding existed only against
  // real Aurora, and every offline capture came back detached from the issue
  // that asked for it. startRun writes the column now, in both worlds.
  const started = await dispatchGovernedRun({
    project, prompt, model: input.model, sessionId: ws.sessionId,
    workItemId: item.id,
    ...(input.actor ? { dispatchedBy: input.actor } : {}),
    attribution: { projectId: item.projectId, ...(input.actor ? { ownerId: input.actor } : {}) },
    // The route held the money; the bot_run below settles it.
    holdId,
  });
  if (!started.ok) {
    await revertClaim();
    // An unlisted model (DE-40) is the request's fault, not the runtime's.
    return { ok: false, status: started.code === 'MODEL_NOT_ALLOWED' ? 400 : 503, error: started.error };
  }

  const run = await createBotRun({
    botId: null, trigger: 'marketplace', runId: started.runId, workItemId: item.id,
    ceiling: botMaxConcurrent(),
    // The marketplace's actor IS the dispatcher — the envelope brake burns down
    // against exactly this subject, so the two must be the same string.
    dispatchedBy: input.actor ?? null,
    outcome: {
      sessionId: ws.sessionId, boxId: ws.boxId,
      ...(started.briefId ? { brief_id: started.briefId } : {}),
      ...(input.actor ? { actor: input.actor } : {}),
      ...(input.estimate ? { estimate: input.estimate } : {}),
      ...(holdId ? { holdId } : {}),
      ...(input.budgetPerRunUsd != null ? { budgetPerRunUsd: input.budgetPerRunUsd } : {}),
    },
  });
  if (!run) {
    // The governed run is live; the item goes back but the hold stays with
    // the money being spent until it expires (see fireBot).
    await updateWorkItem(item.id, { status: 'open', expectStatus: 'in_progress' }).catch(() => undefined);
    return { ok: false, status: 503, error: 'could not record the marketplace run' };
  }
  if (holdId) await bindHoldSource(holdId, 'bot_run', run.id);
  return { ok: true, run };
}

// ─── The offline dispatch (config.mock.aurora) ────────────────────────────────
//
// What this is for. Every gate above already ran correctly in `dev:mock` —
// grant scope, codebase preflight, per-run cap, allocation, envelope, each
// refusing with its own named gate and confirm flag. And then the journey
// died: `ensureWorkspace` needs a deployed devbox runtime to clone into, so a
// dispatch that had passed every one of them answered
// `503 the devbox runtime is not deployed`. The money gates were demonstrable
// offline and their OUTCOME was not — nobody had ever audited what a
// successful dispatch produces, because offline nothing could succeed.
//
// What it does NOT do is loosen anything. It is entered after the last gate
// and after the work item has been claimed, so every refusal still fires in
// exactly the order and with exactly the wording it did before; the only thing
// that changes is what happens once they have all passed.
//
// ── Why the queue, and not a fake governed run ───────────────────────────────
// A governed run is not one row: it is an `agent_project_runs` row, a live
// devbox session executing a prompt, a working-tree capture, a change request,
// the review gates, and a commit. Faking that chain would mean inventing a
// captured diff and a change request nobody wrote — a fabrication an operator
// could mistake for governance that happened.
//
// So the simulated dispatch takes the OTHER dispatch shape this codebase
// already has: `fireBot`'s initiative-target path, which enqueues an
// `agent_jobs` row and records a bot_run bound to it by `job_id` (both columns
// exist on `bot_runs`, and reconcileBotRuns' job-backed arm settles exactly
// this shape). Nothing here is a new concept; it is the queue path, driven by
// hand because no worker will pick the job up offline.

/**
 * What a simulated run reports back when it finishes.
 *
 * The same figures `lib/mock-bot-runner.ts`'s `playDispatchedRun` returns for
 * a simulated *queue* job, so `dev:mock` quotes one price for a fake run
 * rather than two — a second, slightly different number is how the Bots page
 * and the Work page come to disagree about what the same simulation cost.
 */
const SIMULATED_RESULT = { costUsd: 0.0341, turns: 6, toolCalls: 5 } as const;

/**
 * How long a simulated dispatch spends in each state before moving to the
 * next. Three steps — claimed, running, finished — so a page polling the queue
 * watches the job move instead of finding it already terminal; the audit that
 * asked for this had the same complaint about `compactNow`, and this is that
 * fix's shape. 0 runs the whole progression synchronously before the route
 * answers, which is the test seam (`__setMockDispatchStepMs` below).
 */
let mockDispatchStepMs = 2_000;
export function __setMockDispatchStepMs(ms: number): void { mockDispatchStepMs = ms; }

/**
 * The pace at or above which a simulated dispatch also NARRATES its run into
 * the box's tail, rather than only emitting the job_started/job_finished
 * bookends. Below it the caller has asked for speed and gets the bookends.
 *
 * Sits under the 2s default (so dev narrates) and above every pace the tests
 * pick (so they do not wait ~15s for prose they never assert on).
 */
const NARRATE_ABOVE_MS = 1_000;

/** Sleep between simulated states. Unref'd: a pending step must never be the
 *  reason a process stays alive. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Dispatch a work item with no runtime behind it: enqueue the job, record the
 * run, then walk the pair through queued → claimed → running → done.
 *
 * Returns as soon as the run exists (202, like the real path — a dispatch is
 * accepted, not awaited), with the progression continuing in the background,
 * unless `mockDispatchStepMs` is 0.
 */
async function simulateMarketplaceDispatch(input: {
  item: WorkItem;
  project: AgentProject;
  prompt: string;
  model: string;
  actor?: string;
  estimate?: Record<string, unknown>;
  revertClaim: () => Promise<void>;
  /** The route's spend hold, bound to the simulated bot_run (DE-34). */
  holdId: string | null;
  budgetPerRunUsd?: number;
}): Promise<DispatchWorkResult> {
  const { item, project } = input;

  // The half of ensureWorkspace that does not need the runtime: a session id
  // the runtime's ≥33-char rule would accept, and a fleet box registered
  // against it, reusing the project's existing box when it has one. So the
  // job's box_id/session_id below are real registry values rather than
  // placeholders, and an operator tailing that box sees the same
  // job_started/job_finished bookends lib/job-dispatcher.ts emits.
  //
  // The box is registered ATTRIBUTED — owner and initiative both. Without them
  // it lands in lib/devbox-visibility.ts's third shape, "unattributed", which
  // that module deliberately shows to org-wide roles only. The effect was that
  // an SME dispatched a work item, got a 202 naming a boxId, and then could not
  // see that box in Computer Lab: the fleet list is visibility-scoped, so the
  // one computer working on her own dispatch was the one computer hidden from
  // her, while hr-admin saw it fine. Both fields are honest here — the box IS
  // this actor's, working this initiative's item — so this is the attribution
  // the rule was written to read, not an exemption from it.
  const sessionId = normalizeRuntimeSessionId(project.sessionId);
  //
  // Not inside a request-scoped mock world. The fleet is one in-memory
  // registry no scope forks, so a box registered by a scoped dispatch would
  // outlive the scope and show up in every other viewer's Computer Lab.
  // Computers are ephemeral and a scoped walk must neither create nor depend
  // on one (decision 2026-10-16), so the scoped run names the id the box
  // WOULD have, registers nothing, and its appendEvent calls no-op on the
  // missing box. Outside a scope (the demo, tests, a person's own dev:mock)
  // this is unchanged.
  const scoped = currentMockScope() !== undefined;
  const box = scoped
    ? { id: getBoxBySession(sessionId)?.id ?? sessionId.slice(-8) }
    : getBoxBySession(sessionId) ?? registerBox({
      sessionId,
      projectId: item.projectId,
      ...(input.actor ? { ownerId: input.actor } : {}),
    });
  await markCloned(project.id, sessionId);

  const job = await enqueueJob({
    kind: 'devbox:task',
    title: item.title,
    // fireBot's payload, minus botId — there is no standing mission behind a
    // marketplace dispatch. requiresReview is false because nothing is
    // captured to review: see the completion below.
    payload: { prompt: input.prompt, requiresReview: false, model: input.model,
      workItemId: item.id, workItemTitle: item.title,
      initiativeId: item.projectId, initiativeName: item.projectName },
    ...(input.actor ? { createdBy: input.actor } : {}),
  });
  if (!job) {
    await input.revertClaim();
    return { ok: false, status: 503, error: 'could not enqueue the job' };
  }
  // The box is bound here (registered above, claimed below), so this is the
  // moment the session brief freezes — the same lib/run-brief.ts step the
  // job dispatcher takes, so the run's Brief tab has bytes the moment the
  // dispatch answers.
  const { freezeJobBrief } = await import('./run-brief.js');
  const frozen = await freezeJobBrief({ ...job, createdBy: input.actor ?? job.createdBy }, 'devbox');

  const run = await createBotRun({
    botId: null, trigger: 'marketplace', jobId: job.id, workItemId: item.id,
    ceiling: botMaxConcurrent(),
    // The marketplace's actor IS the dispatcher — same string the envelope
    // brake burns down against, taken from the session and never the body.
    dispatchedBy: input.actor ?? null,
    outcome: {
      sessionId, boxId: box.id,
      ...(input.actor ? { actor: input.actor } : {}),
      ...(input.estimate ? { estimate: input.estimate } : {}),
      ...(frozen ? { brief_id: frozen.brief.id, brief_sha: frozen.brief.sha256 } : {}),
      ...(input.holdId ? { holdId: input.holdId } : {}),
      ...(input.budgetPerRunUsd != null ? { budgetPerRunUsd: input.budgetPerRunUsd } : {}),
      // Said on the row, not only in this file. Every surface that renders a
      // run outcome can then tell a simulated dispatch from a real one, which
      // matters most for the money: this run's cost is a fixture, not a bill.
      simulated: true,
    },
  });
  if (!run) {
    // The concurrency ceiling refused the row (createBotRun's null). Take the
    // queued job back out with it — a job nothing will ever run is worse than
    // no job, and the real path has no equivalent orphan because it never
    // enqueues one. revertClaim releases the hold too.
    await cancelJob(job.id);
    await input.revertClaim();
    return { ok: false, status: 503, error: 'could not record the marketplace run' };
  }
  if (input.holdId) await bindHoldSource(input.holdId, 'bot_run', run.id);

  const startedMs = Date.now();
  let claimToken: string | undefined;
  const progression = [
    async () => {
      const claim = await claimJob(job.id, box.id, sessionId);
      if (!claim) throw new Error('Simulated job claim is no longer available');
      claimToken = claim.claimToken;
    },
    async () => {
      if (!await markRunning(job.id, claimToken)) throw new Error('Simulated job lost its claim');
      appendEvent(box.id, {
        type: 'job_started', jobId: job.id, title: job.title, kind: job.kind,
        ts: new Date().toISOString(),
      });
      // `task_started` is what actually moves the box: devbox-fleet.ts's
      // appendEvent derives `status = 'running'` and `currentTask` from THIS
      // event type and no other (`job_started` only contributes the model).
      // Emitting the pair is what the ambient mock runner's `play()` does, and
      // omitting it is why a dispatched box sat at `idle` with no task showing
      // while its tail was streaming — the lab's own status column disagreed
      // with the run happening inside it. The prompt rides along because
      // `currentTask` is read off it; appendEvent truncates.
      appendEvent(box.id, {
        type: 'task_started', prompt: input.prompt, ts: new Date().toISOString(),
      });
      // Then narrate it, in the dialect lib/job-dispatcher.ts already uses for
      // a queue job offline — one fake-run vocabulary, not two.
      //
      // Only when the progression is paced for someone to WATCH. narration is
      // ~15s of wall clock, which is the point when a human is looking at the
      // tail and ruinous otherwise: at the `0` seam (states settled
      // synchronously before the route answers) it blew the 5s jest timeout in
      // every suite that dispatches, and at the deliberately-short paces a test
      // picks to observe three quick hops — `15`, `400` — it overran the poll
      // deadline those tests wait on, so the job never reached `done`.
      //
      // Keying off the pace rather than adding a second seam is deliberate:
      // "how long may each state take" already encodes whether a person is
      // watching, so one knob keeps saying one thing. Tests that shorten it get
      // the bookends, which is what their assertions read.
      //
      // Without this the box emitted job_started immediately followed by
      // job_finished, so "watch the computer work" was two log lines and a
      // status that was already terminal. The tail pane is the whole point of
      // opening the lab after a dispatch; a bookend pair renders as a run that
      // said nothing rather than a run anyone can follow. playDispatchedRun's
      // steps are generic on purpose (it narrates picking the work up and
      // landing it, not the contents of a prompt it cannot read), and its
      // returned figures are SIMULATED_RESULT's, so settleSimulatedRun below
      // still quotes the same price for the same fake run.
      if (!scoped && mockDispatchStepMs >= NARRATE_ABOVE_MS) {
        await playDispatchedRun({
          title: item.title,
          prompt: input.prompt,
          onEvent: (ev) => appendEvent(box.id, ev),
        });
      }
    },
    async () => { await settleSimulatedRun({ claimToken: claimToken!, jobId: job.id, runId: run.id, boxId: box.id, item, startedMs }); },
  ];

  // A scoped dispatch is claimed and running, synchronously, and stays there:
  // no timer outlives the request, no narration targets a box, and the item
  // does not flip back to open under a walk that is reading it.
  if (scoped) {
    for (const step of progression.slice(0, 2)) await step();
    return { ok: true, run };
  }

  const walk = async (): Promise<void> => {
    for (const step of progression) {
      if (mockDispatchStepMs > 0) await pause(mockDispatchStepMs);
      await step();
    }
  };

  if (mockDispatchStepMs <= 0) {
    await walk();
  } else {
    void walk().catch((err: unknown) =>
      console.warn(`[bots] simulated dispatch of ${item.id} stalled:`, (err as Error).message));
  }
  return { ok: true, run };
}

/**
 * Finish a simulated run: the job, the bot_run, and the work item, settled in
 * the order reconcileBotRuns settles them (work item first, run row last — the
 * `status = 'running'` filter is what would re-select an unsettled row, so
 * finalizing first and then failing the settle is what strands an item).
 *
 * The work item goes back to **open**, not to done or in_review. That is not a
 * shortcut: it is reconcile's own third branch, "done but nothing captured".
 * A simulated run checks out no repository and captures no diff, so there is
 * no change request for `in_review` to point at and nothing anyone delivered
 * — and a mock that marked the item done would be claiming work the platform
 * did not do. Back to open also makes the journey repeatable: the next
 * dispatch re-claims cleanly instead of 409ing on an item nothing will ever
 * move again.
 */
async function settleSimulatedRun(input: {
  claimToken: string; jobId: string; runId: string; boxId: string; item: WorkItem; startedMs: number;
}): Promise<void> {
  const durationMs = Date.now() - input.startedMs;
  const summary =
    `Simulated run for ${input.item.id}: no devbox runtime is deployed, so nothing was ` +
    'checked out and no diff was captured.';
  // What the run hands back (docs/learning-loop-design.md §1): a fixture keyed by the work
  // item's labels (mock/run-report-fixtures.ts) — one of them a run that stops failed.
  const { simulatedRunFixture, simulatedFinalMessage, givenFromBrief } = await import('../mock/run-report-fixtures.js');
  // The runbooks this run's frozen brief offered (lane D stores the offer), so the fixture can say what it did with each.
  let given: import('../mock/run-report-fixtures.js').GivenRunbook[] = [];
  try {
    const { runbookStore } = await import('./runbooks/store-select.js');
    const { offeredFromBrief } = await import('./run-reports/record.js');
    const brief = await runbookStore().getBrief(input.jobId);
    given = givenFromBrief(brief as Parameters<typeof givenFromBrief>[0], offeredFromBrief(brief).map((r) => r.id));
  } catch { given = []; }
  const fx = simulatedRunFixture(input.item, given);
  const failed = fx.outcome === 'failed';

  // job-dispatcher.ts's own result shape, minus `transcript` — there is no
  // transcript, and an empty one would read as a run that said nothing rather
  // than a run that was never streamed.
  const committed = await completeJob(input.jobId, {
    claimToken: input.claimToken, status: failed ? 'failed' : 'done',
    ...(failed ? { error: fx.summary } : {}),
    result: {
      summary, durationMs,
      costUsd: SIMULATED_RESULT.costUsd,
      turns: SIMULATED_RESULT.turns,
      toolCalls: SIMULATED_RESULT.toolCalls,
    },
  });
  if (!committed) return;
  appendEvent(input.boxId, {
    type: 'job_finished', jobId: input.jobId, ok: !failed, ts: new Date().toISOString(),
  });
  // The run report, through the one function every executor's end goes through.
  const { recordRunEnd } = await import('./run-reports/record.js');
  const report = await recordRunEnd({
    runRef: input.jobId, executor: 'mock', outcome: failed ? 'failed' : 'done', failureCode: fx.failureCode,
    billedUsd: SIMULATED_RESULT.costUsd, simulated: true,
    worker: { block: simulatedFinalMessage(fx), skillsLoaded: fx.skillsLoaded },
  });
  // Lane C: the debrief, when the report earned one. The mock's turn is the hand-written folder
  // (mock/debrief-fixtures.ts), filed through the same code a real worker's post goes through and
  // marked as demo data all the way to the runbook version. A run with no fixture answers "none".
  if (report?.debrief?.state === 'requested') {
    const { settleDebrief } = await import('./runbooks/debrief-file.js');
    const { LOGOUT_SHIM_COOKIE_ANSWER, logoutShimCookieFolder } = await import('../mock/debrief-fixtures.js');
    const teaches = fx.key === 'teaches';
    await settleDebrief({
      runRef: input.jobId, simulated: true, costUsd: 0,
      answer: teaches ? LOGOUT_SHIM_COOKIE_ANSWER : { kind: 'none', reason: 'The simulated run has no hand-written runbook to keep.' },
      ...(teaches ? { folder: logoutShimCookieFolder() } : {}),
    }).catch((err: unknown) => console.warn(`[bots] simulated debrief of ${input.jobId} failed:`, (err as Error).message));
  }

  await updateWorkItem(input.item.id, { status: 'open' });
  await addWorkItemComment(
    input.item.id,
    failed
      ? 'Marketplace run stopped before changing anything — the run was simulated, because no devbox runtime is deployed.'
      : 'Marketplace run completed without a captured change — the run was simulated, ' +
        'because no devbox runtime is deployed.',
    { isSystem: true },
  );

  await finalizeBotRun(input.runId, {
    status: failed ? 'failed' : 'done',
    costUsd: SIMULATED_RESULT.costUsd,
    // The provider column's third value earns its place here: this run's cost is
    // a plausible fiction (SIMULATED_RESULT), and without a marker saying so it
    // merges into the same rollup as money that really left the account.
    modelProvider: 'simulated',
    outcome: { filesChanged: 0, summary },
  });
}

// ─── Reconciliation ───────────────────────────────────────────────────────────

/** The DE-35 cutoff block off a JSONB column (object, or text from the Data API), or null. */
function parseCutoff(v: unknown): { reason: 'budget'; ceilingUsd: number; meteredUsd: number; holdIds: string[] } | null {
  let o: unknown = v;
  if (typeof v === 'string' && v.trim().startsWith('{')) {
    try { o = JSON.parse(v); } catch { return null; }
  }
  if (!o || typeof o !== 'object') return null;
  const c = o as Record<string, unknown>;
  if (c['reason'] !== 'budget') return null;
  return {
    reason: 'budget',
    ceilingUsd: Number(c['ceilingUsd'] ?? 0) || 0,
    meteredUsd: Number(c['meteredUsd'] ?? 0) || 0,
    holdIds: Array.isArray(c['holdIds']) ? (c['holdIds'] as unknown[]).map(String) : [],
  };
}

/**
 * Settle finished governed runs — the run-backed arm of reconcileBotRuns, fed
 * either by the SQL join or, offline, by mockRunBackedSettlements in the same
 * row shape. Returns how many bot_runs it settled.
 */
async function settleRunBacked(runBacked: Record<string, unknown>[]): Promise<number> {
  let settled = 0;
  for (const row of runBacked) {
    // Per-row: one bad row (deleted work item, transient Data API error) must
    // not strand every other finished run at 'running'.
    try {
      const done = toStr(row['run_status']) === 'done';
      const costUsd = row['cost_usd'] == null ? null : Number(row['cost_usd']);
      const cutoff = parseCutoff(row['cutoff']);

      // Settle the bound work item FIRST, finalize the bot_run LAST: the
      // br.status='running' filter is what re-selects this row next tick, so
      // finalizing first and then failing the settle would strand the item in
      // in_progress with nothing left to retry it.
      const workItemId = row['work_item_id'] ? toStr(row['work_item_id']) : null;
      if (workItemId) {
        if (done && row['change_id']) {
          await updateWorkItem(workItemId, {
            status: 'in_review',
            ...(row['pr_url'] ? { prUrl: toStr(row['pr_url']), prStatus: 'open' as const } : {}),
          });
        } else if (!done) {
          await updateWorkItem(workItemId, { status: 'open' });
          // A run its spend ceiling stopped says so in the hold's own words (DE-35).
          const why = row['run_error'] ? toStr(row['run_error']) : 'the run failed without a recorded error';
          await addWorkItemComment(
            workItemId,
            cutoff ? `Marketplace run ${cutoffMessage(cutoff)}.` : `Marketplace run failed: ${why}`,
            { isSystem: true },
          );
        } else {
          // Done but nothing captured: the agent committed no change. Back to
          // open with a comment, else the item is stuck in_progress forever.
          await updateWorkItem(workItemId, { status: 'open' });
          await addWorkItemComment(workItemId, 'Marketplace run completed without a captured change.', { isSystem: true });
        }
      }

      // The per-run budget is a soft cap: exceeding it flags the run for the
      // Outcomes tab rather than clawing anything back — the money is spent.
      const budget = row['budget_per_run_usd'] == null ? null : Number(row['budget_per_run_usd']);
      const overRunBudget = budget != null && costUsd != null && costUsd > budget;

      await finalizeBotRun(toStr(row['id']), {
        status: done ? 'done' : 'failed',
        costUsd,
        outcome: {
          ...(row['change_id'] ? { changeId: toStr(row['change_id']) } : {}),
          ...(row['pr_url'] ? { prUrl: toStr(row['pr_url']) } : {}),
          ...(row['files_changed'] == null ? {} : { filesChanged: Number(row['files_changed']) }),
          ...(overRunBudget ? { overRunBudget: true } : {}),
          ...(cutoff ? { cutoff } : {}),
        },
      });
      settled++;
    } catch (err) {
      console.warn(`[bots] reconcile failed for bot_run ${toStr(row['id'])}:`, (err as Error).message);
    }
  }
  return settled;
}

/**
 * Settle running bot_runs whose underlying run or job has finished.
 *
 * The dispatch paths are fire-and-forget (a governed run finishes on its own;
 * a queue job is the dispatcher's), so nothing calls back into the bot layer
 * when they end. This poll closes the loop: terminal status and cost flow back
 * onto the bot_run, plus — for governed runs — the change request and PR it
 * produced, so the bot's Outcomes tab links into the review queue.
 */
/** A governed run that has been 'running' this long is dead, not slow. Real
 *  devbox runs finish in a minute or two, and the devbox box reaper caps a box
 *  at 60 min — so 30 min is comfortably past any live run and safely under the
 *  box ceiling. Env-tunable for a lab that wants a tighter or looser leash. */
const STALE_RUN_MINUTES = parseInt(process.env['BOT_STALE_RUN_MINUTES'] ?? '30', 10);

/** How long a governed run's spend hold stays open: the stale ceiling plus grace (DE-34). */
export function dispatchHoldTtlMs(): number {
  return STALE_RUN_MINUTES * 60_000 + HOLD_GRACE_MS;
}

export async function reconcileBotRuns(): Promise<{ settled: number }> {
  // Spend holds past their deadline are closed first (DE-34): a run that
  // never settled must not keep its money held forever. A late ledger write
  // still lands — money spent is spent — it simply no longer double-counts.
  try {
    const expired = await expireHolds();
    if (expired > 0) console.log(`[bots] expired ${expired} spend hold(s)`);
  } catch (err) {
    console.warn('[bots] hold expiry failed:', (err as Error).message);
  }
  // Offline, only the governed-run arm has anything to settle: the simulated
  // dispatch settles its own job-backed row (settleSimulatedRun), and no
  // in-process run outlives a reset. Its rows come from the fixtures in the
  // SQL's own shape, so the settle loop below is the one the real path runs.
  if (config.mock.aurora) return { settled: await settleRunBacked(await mockRunBackedSettlements()) };
  let settled = 0;

  // Stale-run reaper — the arm that was missing. A run-backed bot_run only
  // settles once its agent_project_run reaches done/failed; if that run itself
  // hangs (a devbox that never called back — the catch-up-on-boot pass did
  // exactly this, leaving three runs 'running' for 90 minutes), nothing below
  // could ever settle it, and each one held a slot of the global concurrency
  // ceiling until every dispatch 429'd. Fail the hung agent_project_run first,
  // so the run-backed arm below settles its bot_run in this same pass.
  await exec(
    `UPDATE agent_project_runs
        SET status = 'failed', error = 'run exceeded the ${STALE_RUN_MINUTES}-minute ceiling — reaped as stale',
            finished_at = NOW()
      WHERE status = 'running'
        AND started_at < NOW() - INTERVAL '${STALE_RUN_MINUTES} minutes'`,
  );

  // Governed runs. The lateral takes the newest change request for the run —
  // a re-review appends reviews, not changes, so one run has at most one.
  // The bot's per-run budget joins in so the soft cap can be judged against
  // the actual cost the moment it is known.
  // The marketplace's request-supplied per-run cap rides the bot_run outcome
  // (no bot row carries one), so overRunBudget can fire for those runs too;
  // the run's DE-35 cutoff joins when the column exists.
  const withCutoff = await hasColumns('agent_project_runs', ['cutoff']).catch(() => false);
  const runBacked = await exec(
    `SELECT br.id, br.work_item_id, r.status AS run_status, r.cost_usd::float8 AS cost_usd,
            r.files_changed, r.error AS run_error, cr.change_id, cr.pr_url,
            ${withCutoff ? 'r.cutoff::text AS cutoff,' : ''}
            COALESCE(b.budget_per_run_usd::float8, (br.outcome->>'budgetPerRunUsd')::float8) AS budget_per_run_usd
       FROM bot_runs br
       JOIN agent_project_runs r ON r.id = br.run_id
       LEFT JOIN bots b ON b.id = br.bot_id
       LEFT JOIN LATERAL (
         SELECT c.id AS change_id, c.pr_url
           FROM agent_change_requests c
          WHERE c.run_id = br.run_id
          ORDER BY c.created_at DESC LIMIT 1
       ) cr ON TRUE
      WHERE br.status = 'running' AND br.run_id IS NOT NULL
        AND r.status IN ('done','failed')`,
  );
  settled += await settleRunBacked(runBacked);

  // Queue jobs. awaiting_review counts as done for the bot — the work is
  // finished; what remains is the human decision, which lives on the Work
  // surface. cancelled is terminal too, else the bot_run runs forever.
  // `result->>'provider'` rides along because the executor is the only thing
  // that knows what served the run, and by the time reconcile sees the row the
  // executor is gone. A pull-side worker writes it into the job result; the
  // in-process dispatcher does not, so a cloud job leaves it NULL rather than
  // claiming a provenance nobody recorded.
  const jobBacked = await exec(
    `SELECT br.id, j.status AS job_status, (j.result->>'costUsd')::float8 AS cost_usd,
            j.result->>'provider' AS provider, (j.result->'cutoff')::text AS cutoff,
            COALESCE(b.budget_per_run_usd::float8, (br.outcome->>'budgetPerRunUsd')::float8) AS budget_per_run_usd
       FROM bot_runs br
       JOIN agent_jobs j ON j.id = br.job_id
       LEFT JOIN bots b ON b.id = br.bot_id
      WHERE br.status = 'running' AND br.job_id IS NOT NULL
        AND j.status IN ('done','awaiting_review','failed','cancelled')`,
  );
  for (const row of jobBacked) {
    try {
      const jobStatus = toStr(row['job_status']);
      const costUsd = row['cost_usd'] == null ? null : Number(row['cost_usd']);
      const provider = asModelProvider(row['provider']);
      const budget = row['budget_per_run_usd'] == null ? null : Number(row['budget_per_run_usd']);
      // A local run's cost is a confident 0, so this comparison is `0 > budget`
      // — false for every non-negative budget, which is right: no money left the
      // account, so no per-run cap was exceeded. The flag would otherwise fire
      // on a bot whose budget is 0 and mark a free run as over its cap.
      const overRunBudget = budget != null && costUsd != null && costUsd > budget;
      await finalizeBotRun(toStr(row['id']), {
        status: jobStatus === 'done' || jobStatus === 'awaiting_review' ? 'done' : 'failed',
        costUsd,
        ...(provider ? { modelProvider: provider } : {}),
        outcome: {
          ...(jobStatus === 'awaiting_review' ? { awaitingReview: true } : {}),
          ...(overRunBudget ? { overRunBudget: true } : {}),
          ...(parseCutoff(row['cutoff']) ? { cutoff: parseCutoff(row['cutoff']) } : {}),
        },
      });
      settled++;
    } catch (err) {
      console.warn(`[bots] reconcile failed for bot_run ${toStr(row['id'])}:`, (err as Error).message);
    }
  }

  // Vanished linkage: a bot_run still 'running' whose run_id AND job_id are
  // both NULL can never be settled by the arms above — the linked row was
  // deleted (ON DELETE SET NULL) out from under it. Fail it, else it eats a
  // concurrency slot until the 24h count window ages it out.
  const vanished = await exec(
    `UPDATE bot_runs
        SET status = 'failed', finished_at = NOW(),
            outcome = COALESCE(outcome, '{}'::jsonb) || '{"reason":"linked run vanished"}'::jsonb
      WHERE status = 'running' AND run_id IS NULL AND job_id IS NULL
      RETURNING id`,
  );
  settled += vanished.length;

  return { settled };
}

// ─── Boot sweep ───────────────────────────────────────────────────────────────

/** When this process started — the boot sweep's cutoff. A run 'running' from
 *  before this instant belongs to a previous process and cannot still exist:
 *  governed runs execute in-process and do not survive a restart. */
const PROCESS_START_ISO = new Date().toISOString();

/**
 * Fail agent_project_runs left 'running' by a previous process. Called once
 * from the scheduler's init path; the regular reconcile arms then settle the
 * bot_runs (and work items) linked to the newly-failed runs.
 */
export async function sweepOrphanedRuns(): Promise<{ failed: number }> {
  if (config.mock.aurora) return { failed: 0 };
  const rows = await exec(
    `UPDATE agent_project_runs
        SET status = 'failed', error = 'middleware restarted mid-run', finished_at = NOW()
      WHERE status = 'running' AND started_at < :boot::timestamptz
      RETURNING id`,
    [s('boot', PROCESS_START_ISO)],
  );
  if (rows.length > 0) {
    console.log(`[bots] boot sweep failed ${rows.length} run(s) orphaned by a restart`);
  }
  // Holds whose owner row is already terminal can never settle through it.
  try {
    const expired = await expireHoldsWithTerminalOwners();
    if (expired > 0) console.log(`[bots] boot sweep expired ${expired} spend hold(s) with terminal owners`);
  } catch (err) {
    console.warn('[bots] boot hold sweep failed:', (err as Error).message);
  }
  return { failed: rows.length };
}

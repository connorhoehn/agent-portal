import { Router } from 'express';
import { randomUUID } from 'crypto';
import { asyncHandler } from '../lib/async-handler.js';
import { normalizeRuntimeSessionId, scopedRuntimeSessionId } from '../lib/runtime-session.js';
import { agentStreamMiddleware, type AgentStream } from '@connorhoehn/realtime-modules/agent-streaming';
import type { Request as ExpressRequest } from 'express';
import { agentcore } from '../providers/index.js';
import { detectIntervention, recordInvocation, snippet } from '../lib/invocations.js';
import { listEvents, recordTurn, type StoredToolCall } from '../providers/memory.js';
import { parseTranscriptSubject } from '../lib/transcript-subject.js';
import { memoryActor } from '../lib/memory-actor.js';
import { maybeGenerateTitle } from '../lib/session-titles.js';
import { requireAction, requireTenant, isAllowed, resolveSession } from '../lib/authz.js';
import { agentServesSession, agentTenant } from '../lib/agent-tenant.js';
import { annotateToolResult } from '../lib/answer-sources.js';
import { degradedFields } from '../lib/upstream.js';
import { parseSearchSelection, numberSearchRecords, searchContextMessage } from '../lib/search-context.js';
import { openAgentRun, recordAgentRunEvent, closeAgentRun } from '../lib/agent-runs-live.js';
import { parsePresentationContext, resolvePresentationContext, presentationQuestionMessage, type PresentationQuestionContext } from '../lib/presentation-context.js';
import { AppError, ValidationError } from '../lib/async-handler.js';
import { matchIntent, localAnswersEnabled } from '../lib/local-answers/match.js';
import { parseAnswerScope, parseAnswerStance, scopeContextLine, type AnswerScope, type AnswerStance } from '../lib/local-answers/scope.js';
import type { LocalAnswer } from '../lib/local-answers/intents.js';
import { rateLimit } from '../lib/rate-limit.js';
import type { Session } from '../lib/session.js';
import { INVOKE_BODY_KEYS } from '../lib/agent-invoke-auth.js';

export const agentsRouter = Router();

/**
 * The fleet listing.
 *
 * THE SHAPE CHANGED, AND THAT IS THE FIX. This answered a BARE ARRAY, so an
 * empty fleet and a control-plane call that failed were the same three bytes
 * on the wire — `[]` — with nowhere to put a marker saying which. The provider
 * has carried the distinction since `listRuntimesResult` (lib/upstream.ts), and
 * this was the last caller still reading the lossy view; it was left that way
 * on purpose, because converting it under a bare array would have turned a
 * loud `500` into a silent `200 []` — the exact bug being removed.
 *
 * `{ agents, degraded?, error? }` is the same vocabulary routes/cost.ts and
 * routes/environments.ts already put on the wire: `degraded` and `error` appear
 * ONLY when the listing failed, so a healthy response is the old array under
 * one key and nothing else. A failure is now a 200 that says so, rather than
 * either a lie or a 500 — the page still renders, and it can tell the reader
 * the fleet could not be read.
 *
 * BREAKING for the five portal readers (AgentFlowPage, InvokePage,
 * InvocationsPage, SummaryPage, PromptOpsHomePage), which each `await
 * res.json()` as an array. That is a handover, not an oversight — see the
 * report accompanying this change.
 */
// The control plane lists every runtime in the account; a tenant's fleet is
// the runtimes that serve it (ledger P-18, audit WB-18), the same rule
// requireAgentTenant applies to an invocation below.
agentsRouter.get('/', requireTenant('orgiq'), asyncHandler(async (req, res) => {
  const listing = await agentcore.listRuntimesResult();
  const session = resolveSession(req);
  res.json({ agents: listing.items.filter((r: { id: string; name?: string }) => agentServesSession([r.id, r.name], session)), ...degradedFields(listing) });
}));

// GET /api/agents/runs/:runId/charge — what one of the caller's own answers was charged (P-15, AG-15):
// the agent_invoke ledger row keyed by the run id the invoke answered in X-AGUI-Run-Id. `charge` is
// null for an answer that was free, not booked yet, or not the caller's.
agentsRouter.get('/runs/:runId/charge', asyncHandler(async (req, res) => {
  const session = resolveSession(req);
  const runId = String(req.params['runId'] ?? '');
  res.set('Cache-Control', 'no-store');
  if (!session || !/^[A-Za-z0-9._:-]{1,128}$/.test(runId)) { res.json({ charge: null }); return; }
  const { chargeOf } = await import('../providers/spend-ledger.js');
  const charge = await chargeOf('agent_invoke', runId, session.sub);
  res.json({ charge: charge && charge.usd > 0 ? charge : null });
}));

agentsRouter.get('/:agentId/metrics', requireTenant('orgiq'), asyncHandler(async (req, res) => {
  const agentId = String(req.params['agentId'] ?? '');
  if (!agentServesSession(agentId, resolveSession(req))) { res.status(404).json({ error: 'Agent not found' }); return; }
  const metrics = await agentcore.getRuntimeMetrics(agentId);
  if (!metrics) { res.status(404).json({ error: 'Agent not found' }); return; }
  res.json(metrics);
}));

/**
 * Normalise the OrgIQ sessionId from the request body:
 *   - AgentCore Runtime requires ≥33 chars.
 *   - Auto-allocate a UUID if the caller sends nothing or a short ID.
 *
 * MEMOIZED on the request object: this is called twice per invoke (once by
 * agentStreamMiddleware to stamp RUN_STARTED.sessionId, once by the handler
 * for the runtime call + Memory recording). Without memoization a client that
 * sent no sessionId got a DIFFERENT random id in each place — it resumed the
 * RUN_STARTED id while the transcript was recorded under the handler's id,
 * so restoring a fresh conversation always found 0 events.
 */
/**
 * The human display name to record on a live invocation, given the agent id
 * from the URL.
 *
 * The recent-activity ring (lib/invocations.ts) merges live traffic recorded
 * here with the dev:mock tail (mock/invocations.ts) for the SAME agent id.
 * The tail carries a human display name ("Supervisor"); this call used to
 * record `agentName: agentId` ("orgiq-supervisor") — a raw id repeated, not a
 * name — so anything that groups or dedupes invocations by display name saw
 * two agents instead of one for the same fleet member (org-leader.md defect
 * #16). `agentcore.getRuntime` resolves the same registry in both mock mode
 * (mockAgents) and real mode (the AgentCore runtime's own name), falling back
 * to the id only when the runtime is unknown or the lookup throws.
 */
export async function resolveAgentName(agentId: string): Promise<string> {
  try {
    const rt = await agentcore.getRuntime(agentId);
    return rt?.name || agentId;
  } catch {
    return agentId;
  }
}

/**
 * The AG-UI run id for this invoke — minted HERE, never taken from the body.
 *
 * The library's default honours a client-sent `body.runId`, and since P1 the
 * run id is the key a trace (and so a feedback label) joins on — a
 * caller-chosen id could collide with, or deliberately claim, someone else's
 * run. So the server mints it, memoized on the request like the session id,
 * and sends it to the agent (`runId` in the payload → RunAgentInput.run_id →
 * the trace bundle's `runId`).
 *
 * It is also set as the `X-AGUI-Run-Id` response header, before the SSE
 * stream opens: the portal's stream hook does not surface RUN_STARTED.runId,
 * and the Ask page needs it to attach a LabelFeedback control to the answer.
 */
export const AGUI_RUN_ID_HEADER = 'X-AGUI-Run-Id';
function deriveRunId(req: ExpressRequest): string {
  const r = req as ExpressRequest & { _aguiRunId?: string };
  if (!r._aguiRunId) {
    r._aguiRunId = randomUUID();
    if (r.res && !r.res.headersSent) r.res.setHeader(AGUI_RUN_ID_HEADER, r._aguiRunId);
  }
  return r._aguiRunId;
}

function deriveSessionId(req: { body?: Record<string, unknown> }): string {
  const r = req as { body?: { sessionId?: string }; _canonicalSessionId?: string };
  if (!r._canonicalSessionId) {
    r._canonicalSessionId = normalizeRuntimeSessionId(r.body?.sessionId);
  }
  return r._canonicalSessionId;
}

// AG-UI streaming route — adopts @connorhoehn/realtime-modules/agent-streaming
// for SSE framing, heartbeat (~25s), RUN_STARTED / RUN_FINISHED / RUN_ERROR
// lifecycle, and dev-mode AG-UI taxonomy validation. OrgIQ business logic
// (selection enrichment, AgentCore invoke, intervention detection, Memory
// recording, session-title generation) stays in this handler.
//
// sessionId is now emitted on RUN_STARTED directly via the library's
// deriveSessionId option — no more CUSTOM `session` workaround.
// Tool results are emitted via standard TOOL_CALL_RESULT events — no more
// CUSTOM `tool_call_result` workaround.
// Agents are tenant-scoped: the assessment scorer/drafter serve assessment
// sessions only, and the orgiq specialists (search, scoring, advisor,
// ingestion, graph-builder) serve orgiq sessions only. The supervisor is
// tenant-aware (it builds a per-(tenant, role) Agent) so any tenant may
// invoke it, and the cross-tenant admin role passes every guard. This runs
// BEFORE the SSE stream opens so the caller gets a plain 403, not a
// mid-stream error event.
function requireAgentTenant(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction): void {
  const agentId = String(req.params['agentId'] ?? '');
  const session = resolveSession(req);
  const required = agentTenant(agentId);
  if (session && required && session.tenant !== required && session.role !== 'admin') {
    res.status(403).json({ error: 'Forbidden', requiredTenant: required, agentId });
    return;
  }
  next();
}

// Write/pipeline agents mutate durable state: graph-builder runs the merge_*
// Aurora upserts, ingestion runs sync_knowledge_base, and scoring runs
// compute_expertise_scores (UPDATE people SET ...). Search's Cedar capability
// is enough to READ through the fleet, but DIRECT invocation of a write agent
// bypasses the supervisor's role guardrail — so it additionally requires the
// data-plane ManageIngest capability. Read agents (supervisor/search/advisor)
// keep their existing Search + tenant gating, authorized by requireAgentTenant.
//
// The devbox runtime is gated the same way on RunDevboxTask (DE-42; it was
// ManageDevbox, held by the same roles): it runs Claude
// Code in a microVM — compute that bills and a shell that can push to repos —
// which is why /api/devbox/* already requires ManageDevbox. The portal's agent
// picker hides it from roles without the capability, but a hidden control is
// not a gate: until 2026-10-01 any signed-in role could POST here directly.
//
// The id is matched on the normalized form because the runtime cache registers
// several spellings (graph-builder / orgiq-graph-builder / orgiq_graph_builder,
// devbox / orgiq-devbox / orgiq_devbox), mirroring how agentTenant() normalizes.
const WRITE_AGENT_RE = /(graph[-_]builder|ingestion|scoring)/;
const DEVBOX_AGENT_RE = /(^|[-_])devbox($|[-_])/;

interface AgentCapabilityGate {
  action: string; message: string;
  /** Resource attributes for a conditioned action (DE-42). */
  attrs?: Record<string, boolean>;
}

/** The capability a DIRECT invoke of `agentId` needs beyond Search, or null. */
export function agentCapabilityGate(agentId: string): AgentCapabilityGate | null {
  const id = agentId.toLowerCase();
  if (WRITE_AGENT_RE.test(id)) {
    return { action: 'ManageIngest', message: 'this agent performs data writes; you need the ManageIngest capability to invoke it directly' };
  }
  if (DEVBOX_AGENT_RE.test(id)) {
    // DE-42: running Claude Code is RunDevboxTask, split out of ManageDevbox
    // (held by the same roles). A direct invoke starts a session the caller
    // owns, so it is asked as `ownsBox`, which the sme permit accepts.
    return {
      action: 'RunDevboxTask', attrs: { ownsBox: true },
      message: 'this agent runs a devbox (Claude Code in a microVM); you need the RunDevboxTask capability to invoke it directly',
    };
  }
  return null;
}

// Runs AFTER requireAgentTenant and BEFORE the SSE stream opens, so a blocked
// caller gets a plain 403 instead of a mid-stream error event.
async function requireAgentCapability(
  req: import('express').Request,
  res: import('express').Response,
  next: import('express').NextFunction,
): Promise<void> {
  const agentId = String(req.params['agentId'] ?? '');
  const gate = agentCapabilityGate(agentId);
  if (!gate) { next(); return; }
  const session = resolveSession(req);
  if (!session) {
    // requireAction('Search') runs first and 401s an anonymous caller, so this
    // is belt-and-suspenders for a gated agent reached without a session.
    res.status(401).json({ error: 'Unauthenticated' });
    return;
  }
  try {
    if (await isAllowed(session, gate.action, gate.attrs)) { next(); return; }
    res.status(403).json({ error: 'Forbidden', action: gate.action, agentId, message: gate.message });
  } catch {
    // Authorization infrastructure failure (AVP unreachable/throttled) — 503,
    // matching requireAction's distinction between a DENY and an outage.
    res.status(503).json({ error: 'authorization unavailable', action: gate.action });
  }
}

const presentationContexts = new WeakMap<ExpressRequest, PresentationQuestionContext>();
const askScopes = new WeakMap<ExpressRequest, { scope: AnswerScope | null; stance: AnswerStance | null }>();

/**
 * May this invoke be answered by the local data assistant (lib/local-answers)?
 * Only a plain question to a READ agent (supervisor / search / advisor) from an
 * orgiq session: never a write or devbox agent (those need their own
 * capability and do work, not lookups), never an assessment agent, never a
 * presentation question or a structured payload (a document command), and
 * never with LOCAL_ANSWERS=false.
 */
export function localAnswerEligible(agentId: string, session: { tenant: string } | null | undefined, opts: { presentation: boolean; structured: boolean }): boolean {
  return localAnswersEnabled() && !opts.presentation && !opts.structured && !!session && session.tenant === 'orgiq'
    && agentTenant(agentId) !== 'assessment' && agentCapabilityGate(agentId) === null;
}

/**
 * Per-user brake on POST /:agentId/invoke (work item 16): every invoke may
 * start a paid runtime call, and the 8,000 character cap bounds one request,
 * not how many arrive. Keyed by the session subject, so users behind one
 * proxy do not share a window. AGENT_INVOKE_RATE_PER_MIN overrides the 30.
 */
export function agentInvokeRatePerMin(): number {
  const n = Number((process.env['AGENT_INVOKE_RATE_PER_MIN'] ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : 30;
}
const invokeLimit = rateLimit('agent-invoke', agentInvokeRatePerMin(), 60_000, (req) => {
  const sub = resolveSession(req)?.sub;
  return sub ? `user:${sub}` : null;
});

/**
 * The initiative an invoke is charged to: the composer's initiative scope, or
 * a work item's initiative, and only when the caller is on it — naming an
 * initiative must never let someone spend another team's allocation. Anything
 * else is unattributed (charged to the caller's user budget alone).
 */
async function invokeInitiative(session: Session, scope: AnswerScope | null): Promise<string | null> {
  if (!scope || scope.kind === 'initiatives') return null;
  let initiativeId: string | null = scope.kind === 'initiative' ? scope.id : null;
  if (scope.kind === 'work') {
    const { getWorkItem } = await import('../providers/work-items.js');
    initiativeId = (await getWorkItem(scope.id).catch(() => null))?.projectId ?? null;
  }
  if (!initiativeId) return null;
  const { stewardsInitiative } = await import('../lib/initiative-scope.js');
  return await stewardsInitiative(session, initiativeId) ? initiativeId : null;
}

/** Relayed event types that carry no answer by themselves: a run made only of these said nothing. */
const KNOWN_RELAY_EVENTS = new Set(['RUN_STARTED', 'RUN_FINISHED', 'RUN_ERROR', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END',
  'TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END', 'TOOL_CALL_RESULT', 'STEP_STARTED', 'STEP_FINISHED']);
interface InvokeHold { holdId: string | null; initiativeId: string | null; actorId: string | null; sourceId: string }
const preAnswers = new WeakMap<ExpressRequest, StreamedAnswer>();
const invokeHolds = new WeakMap<ExpressRequest, InvokeHold>();

agentsRouter.post('/:agentId/invoke', invokeLimit, requireAction('Search'), requireAgentTenant, requireAgentCapability, asyncHandler(async (req, res, next) => {
  parseSearchSelection(req.body?.selection);
  // The composer's context chip and the advise-only stance, as typed fields —
  // validated here so a malformed one is a 400, not a mid-stream error.
  const scope = parseAnswerScope(req.body?.scope);
  askScopes.set(req, { scope, stance: parseAnswerStance(req.body?.stance) });
  const presentation = parsePresentationContext(req.body?.presentationContext);
  if (presentation) {
    if (String(req.params['agentId'] ?? '') !== 'orgiq-supervisor') throw new AppError(403, 'Presentation questions require the Work supervisor');
    if (typeof req.body?.message !== 'string' || !req.body.message.trim() || req.body.message.length > 8_000) {
      throw new ValidationError('Presentation question must contain 1 to 8,000 characters');
    }
    presentationContexts.set(req, await resolvePresentationContext(presentation, resolveSession(req)));
  }
  const agentId = String(req.params['agentId'] ?? '');
  const principal = resolveSession(req);
  const question = typeof req.body?.message === 'string' ? req.body.message : '';

  // The local data assistant answers FIRST: a question about the program's own
  // rows (budgets, blocked work, owners, sprints) is computed from the same
  // providers the pages read, with no agent runtime involved. Then the search
  // projection's answers (lib/search-index/answers.ts): experts by skill, team
  // members, collaborators, who decided, open decisions, my open work, an
  // initiative's people, what changed on it — computed from the index and
  // cited, never a model's guess. Both are decided HERE, before the stream
  // opens, because neither spends model money: only a question that falls
  // through to the agent is held against a budget below.
  const structured = !!agentStructuredInput(req.body?.payload);
  const eligible = !!principal && localAnswerEligible(agentId, principal, { presentation: !!presentation, structured });
  if (principal && eligible) {
    let answer: StreamedAnswer | null = null;
    if (matchIntent(question, scope, true)) {
      const { answerLocally } = await import('../lib/local-answers/index.js');
      answer = await answerLocally({ question, scope, session: principal });
    }
    if (!answer) {
      // An index that cannot be read is no answer: the question goes to the agent.
      answer = await import('../lib/search-index/answers.js')
        .then(({ answerFromIndex, mayAnswerFromIndex }) => mayAnswerFromIndex(question) ? answerFromIndex({ question, session: principal }) : null)
        .catch(() => null);
    }
    if (answer) { preAnswers.set(req, answer); next(); return; }
  }

  // The agent path spends money: judge and hold it before the stream opens,
  // so a refusal is the plain JSON every other spend path answers
  // (lib/spend-refusal.ts), never a mid-stream error. The run id minted here
  // is the ledger key the row written after the call settles the hold with.
  // Charged to the scoped initiative when the caller is on it, else to the
  // caller (SPEND_HOLDS_UNATTRIBUTED=actor); a call with neither is refused.
  {
    const { holdAgentInvoke } = await import('../lib/agent-invoke-spend.js');
    const initiativeId = principal ? await invokeInitiative(principal, scope) : null;
    const actorId = principal?.sub ?? null;
    const sourceId = deriveRunId(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const held = await holdAgentInvoke({
      actorId, initiativeId, sourceId,
      confirmed: {
        allocation: body['confirmOverAllocation'] === true,
        envelope: body['confirmOverEnvelope'] === true,
        userBudget: body['confirmOverUserBudget'] === true,
      },
    });
    if (held.kind !== 'held') {
      const { spendRefusalResponse } = await import('../lib/spend-refusal.js');
      const out = spendRefusalResponse(held);
      if (out.headers) res.set(out.headers);
      res.status(out.status).json(out.body);
      return;
    }
    invokeHolds.set(req, { holdId: held.holdId, initiativeId: held.initiativeId, actorId, sourceId });
  }
  next();
}), agentStreamMiddleware(async (req: ExpressRequest, stream: AgentStream, signal: AbortSignal) => {
  const agentId = String(req.params['agentId'] ?? '');
  const { message, sessionId, selection, payload: rawPayload, subject: rawSubject } = req.body as {
    message?: string;
    sessionId?: string;
    selection?: unknown;
    payload?: unknown;
    subject?: unknown;
  };
  // What the asking page is about (`initiative:<id>`): files the transcript so the
  // page reopens its last session for this person (CO-4). A label, never a grant.
  const subject = parseTranscriptSubject(rawSubject);
  // Structured input for the agent (2026-09-29): the assessment drafter reads
  // `mode` and `document` at the top of its payload, which `message` cannot
  // carry to the fleet. A plain object only, bounded, and never the keys the
  // route owns (message, sessionId, userId, auth, history) — those stay ours.
  const presentation = presentationContexts.get(req);
  const structuredInput = { ...agentStructuredInput(rawPayload), ...(presentation ? { presentationQuestion: presentation } : {}) };
  const rawUserMessage = message ?? '';
  const canonicalSessionId = deriveSessionId(req);

  // Only server-resolved records enter context. Existing runtime capabilities
  // still determine what this agent may execute; selection grants no authority.
  // A presentation reference is the evidence scope. Its initiative supplies
  // access, not a second unrelated context read or replacement answer.
  const refs = presentation ? [] : parseSearchSelection(selection);
  const principal = resolveSession(req);
  // The transcript belongs to the signed-in user, never a body-supplied actor
  // (that read another user's history into this model call). No session, no
  // transcript: nothing is read or recorded.
  const actorId = memoryActor(principal);
  const { scope, stance } = askScopes.get(req) ?? { scope: null, stance: null };

  // A local or index answer was found before the stream opened (no model call, no hold).
  const preAnswer = preAnswers.get(req);
  if (preAnswer) {
    await streamLocalAnswer(stream, preAnswer, { question: rawUserMessage, scope, stance, sessionId: canonicalSessionId, actorId, subject });
    return;
  }
  const hold = invokeHolds.get(req);
  let invoked = false;
  let usage: import('../lib/agent-invoke-spend.js').InvokeUsage | null = null;
  let recorded = false;
  try {
    const { resolveSearchContext } = refs.length ? await import('../providers/search.js') : { resolveSearchContext: null };
    const context = refs.length && principal && resolveSearchContext
      ? await resolveSearchContext(principal, refs) : { records: [], edges: [] };
    const contextRecords = numberSearchRecords(context.records);
    // The scope and stance reach an LLM as prose — rebuilt here from the typed
    // fields, never typed into the user's question by the client.
    const scopeLine = scopeContextLine(scope, stance);
    const userMessage = presentation ? presentationQuestionMessage(rawUserMessage, presentation)
      : searchContextMessage(scopeLine ? `${rawUserMessage}\n\n${scopeLine}` : rawUserMessage, contextRecords, context.edges);

    const startedAt = new Date();
    const agentName = await resolveAgentName(agentId);

    // Fetch conversation history for multi-turn context.
    const events = actorId ? await listEvents(canonicalSessionId, actorId) : [];
    const history = events
      .filter(e => e.role === 'USER' || e.role === 'ASSISTANT')
      .slice(-20)
      .map(e => ({ role: e.role.toLowerCase(), content: e.text }));

    const invokePayload = {
      message: userMessage,
      sessionId: canonicalSessionId,
      // The microVM is the signed-in user's own for this conversation (row 13 of
      // docs/deploy-hardening-goal-2026-10-27.md), never chosen by the client.
      runtimeSessionId: scopedRuntimeSessionId(actorId, canonicalSessionId),
      // The run the portal is watching — the agent's RUN_STARTED and its trace
      // bundle carry it back (pipelines P1).
      runId: stream.runId,
      history,
      ...(Object.keys(structuredInput).length ? { structuredInput } : {}),
      ...(req.session ? {
        userId: req.session.sub,
        auth: {
          sub: req.session.sub,
          role: req.session.role,
          tenant: req.session.tenant,
          ...(req.session.act ? { actor: req.session.act.sub } : {}),
        },
      } : {}),
    };

    // AG-UI streaming path: pipe events directly from the agent runtime.
    // The agent yields AG-UI events as SSE; we parse and forward each one.
    // ag-ui-protocol serialization drift: older SDK builds emitted camelCase
    // (messageId), 2026-08+ builds emit snake_case (message_id). Read both.
    const field = (ev: Record<string, unknown>, ...keys: string[]): string | undefined => {
      for (const k of keys) {
        const v = ev[k];
        if (typeof v === 'string' && v) return v;
      }
      return undefined;
    };

    // The agentStreamMiddleware already emitted RUN_STARTED, so we skip that
    // from the agent's stream and forward everything else.
    let fullText = '';
    let hasError = false;
    // Output other than text (a custom event, a state snapshot, a raw event) counts as an answer.
    let produced = false;
    // TOOL_CALL_RESULT carries no tool name, only the id — so remember what each
    // id was. The portal builds an answer's citations from these results, and
    // only a retrieval result is worth annotating with document titles.
    const toolNameById = new Map<string, string>();
    // The same tool calls, accumulated for PERSISTENCE. Source chips and the
    // tool-summary line are derived from a turn's tool calls, so a transcript
    // stored as text alone reopens with the identical answer and no evidence
    // behind it. These ride along on the Memory event (capped in
    // lib/turn-tool-calls) and restore into the shape the live stream produces.
    const turnToolCalls = new Map<string, StoredToolCall>();
    // The Run exists from RUN_STARTED (status running), before the agent's
    // bundle arrives — lib/agent-runs-live.ts; the projection shows it until a
    // trace with this run id replaces it.
    openAgentRun({
      runId: stream.runId,
      threadId: canonicalSessionId,
      agentId,
      agentName,
      userId: req.session?.sub ?? null,
      tenant: req.session?.tenant ?? null,
      prompt: rawUserMessage || null,
      startedAt: startedAt.toISOString(),
    });
    if (contextRecords.length > 0) {
      const id = randomUUID();
      const result = JSON.stringify({ records: contextRecords, edges: context.edges });
      const args = JSON.stringify({ records: refs });
      stream.toolCallStart(id, 'search_context');
      stream.toolCallArgs(id, args);
      stream.toolCallEnd(id);
      stream.toolCallResult(randomUUID(), id, result);
      turnToolCalls.set(id, { id, name: 'search_context', args, result });
    }
    if (presentation) {
      const id = randomUUID();
      const { content, ...reference } = presentation;
      const args = JSON.stringify({ deckId: reference.deckId, revisionId: reference.revisionId, scope: reference.scope, slideId: reference.slideId });
      const result = JSON.stringify({ ...reference, slideTitles: content.slides.map(slide => slide.title) });
      stream.toolCallStart(id, 'presentation_context');
      stream.toolCallArgs(id, args);
      stream.toolCallEnd(id);
      stream.toolCallResult(randomUUID(), id, result);
      turnToolCalls.set(id, { id, name: 'presentation_context', args, result });
    }

    try {
      for await (const event of agentcore.invokeAgentStreaming(agentId, invokePayload)) {
        // The invoke started once the runtime answered with an event; a refusal before any event (no
        // runtime for the id, nothing to answer) billed nothing, so its hold is given back (P-15, AU-9).
        invoked = true;
        if (signal.aborted || stream.closed) break;
        const ev = event as { type?: string; [k: string]: unknown };
        if (!ev.type) continue;
        recordAgentRunEvent(stream.runId, ev);

        switch (ev.type) {
          case 'RUN_STARTED':
            // Already emitted by agentStreamMiddleware — skip.
            break;
          case 'RUN_FINISHED':
            // We'll emit our own RUN_FINISHED after bookkeeping. The agent's
            // own carries the turn's token usage when it reports one.
            usage = (await import('../lib/agent-invoke-spend.js')).usageFromEvent(ev) ?? usage;
            break;
          case 'RUN_ERROR':
            hasError = true;
            throw new Error((ev as { message?: string }).message || 'Agent run error');
          case 'TEXT_MESSAGE_START':
            stream.textMessageStart(
              field(ev as Record<string, unknown>, 'messageId', 'message_id') ?? randomUUID(),
              ((ev as { role?: string }).role as 'assistant') ?? 'assistant',
            );
            break;
          case 'TEXT_MESSAGE_CONTENT': {
            const delta = (ev as { delta?: string }).delta ?? '';
            const msgId = field(ev as Record<string, unknown>, 'messageId', 'message_id') ?? '';
            fullText += delta;
            stream.textMessageContent(msgId, delta);
            break;
          }
          case 'TEXT_MESSAGE_END':
            stream.textMessageEnd(field(ev as Record<string, unknown>, 'messageId', 'message_id') ?? '');
            break;
          case 'TOOL_CALL_START': {
            const id = field(ev as Record<string, unknown>, 'toolCallId', 'tool_call_id') ?? randomUUID();
            const name = field(ev as Record<string, unknown>, 'toolCallName', 'tool_call_name') ?? 'unknown';
            toolNameById.set(id, name);
            turnToolCalls.set(id, { id, name, args: '' });
            stream.toolCallStart(id, name);
            break;
          }
          case 'TOOL_CALL_ARGS': {
            const id = field(ev as Record<string, unknown>, 'toolCallId', 'tool_call_id') ?? '';
            const delta = (ev as { delta?: string }).delta ?? '';
            const rec = turnToolCalls.get(id);
            if (rec) rec.args = (rec.args ?? '') + delta;
            stream.toolCallArgs(id, delta);
            break;
          }
          case 'TOOL_CALL_END':
            stream.toolCallEnd(field(ev as Record<string, unknown>, 'toolCallId', 'tool_call_id') ?? '');
            break;
          case 'TOOL_CALL_RESULT': {
            const id = field(ev as Record<string, unknown>, 'toolCallId', 'tool_call_id') ?? '';
            // Retrieval results reach the portal carrying only s3:// keys. Resolve
            // documents.title here (the browser can't) so a citation chip reads as
            // a document name instead of a filename or a bare UUID. No-op — and no
            // query — when the result names no documents.
            const annotated = await annotateToolResult(
              toolNameById.get(id) ?? '',
              (ev as { content?: unknown }).content,
            );
            // Persist the SAME (annotated) value the browser receives, converted
            // exactly as useAgentStream converts it — `String(content ?? '')` —
            // so a restored chip is derived from byte-identical input.
            const rec = turnToolCalls.get(id);
            if (rec) rec.result = String(annotated ?? '');
            stream.toolCallResult(
              field(ev as Record<string, unknown>, 'messageId', 'message_id') ?? '',
              id,
              annotated,
            );
            break;
          }
          case 'STEP_STARTED':
            stream.stepStarted(field(ev as Record<string, unknown>, 'stepName', 'step_name') ?? 'working');
            break;
          case 'STEP_FINISHED':
            stream.stepFinished(field(ev as Record<string, unknown>, 'stepName', 'step_name') ?? 'working');
            break;
          case 'STATE_SNAPSHOT':
            stream.stateSnapshot((ev as { snapshot?: unknown }).snapshot);
            break;
          case 'CUSTOM':
            stream.custom(
              (ev as { name?: string }).name ?? '',
              (ev as { value?: unknown }).value,
            );
            break;
          default:
            // Forward unknown event types as raw.
            stream.raw(ev);
        }
        if (ev.type === 'CUSTOM' || ev.type === 'STATE_SNAPSHOT' || !KNOWN_RELAY_EVENTS.has(ev.type)) produced = true;
      }
      // A run that ends without a word of answer, and nothing else to show, is never a silent
      // success: the person is told, and the run fails (agent answer, 2026-12-02). A run the
      // person stopped or left ends quietly; there is no one to tell.
      if (!fullText && !produced && !signal.aborted && !stream.closed) {
        throw new Error('The agent finished without writing an answer. Nothing was saved; try again.');
      }
    } catch (err) {
      const errMsg = (err as Error).message || 'invoke failed';
      closeAgentRun(stream.runId, 'failed', errMsg);
      recordInvocation({
        id: stream.runId,
        agentId,
        agentName,
        startedAt: startedAt.toISOString(),
        durationMs: Date.now() - startedAt.getTime(),
        promptSnippet: snippet(userMessage),
        responseSnippet: snippet(fullText),
        guardrailIntervened: false,
        error: errMsg,
        userId: principal?.sub ?? null,
        tenant: principal ? String(principal.tenant) : null,
      });
      // Durability: if part of the answer already streamed, persist the turn
      // anyway — otherwise a mid-stream error (or tab close) silently drops the
      // whole exchange from Memory and the conversation can't be resumed.
      if (fullText && actorId) {
        void recordTurn({
          sessionId: canonicalSessionId,
          actorId,
          userMessage: rawUserMessage,
          assistantMessage: fullText,
          toolCalls: Array.from(turnToolCalls.values()),
          subject,
          runId: stream.runId,
        });
      }
      throw new Error(errMsg);
    }

    // Record successful invocation.
    //
    // This always feeds the in-memory activity ring. Whether it ALSO writes an
    // observability.invocation_traces row is decided by
    // `shouldWriteMiddlewareTrace()` in lib/invocations.ts — normally it does
    // not, because the agent emits its own, richer bundle for this same run
    // (model, tokens, tool calls, parent link) and the two writers key on
    // different invocation ids, so nothing would dedupe them. Do not add a
    // direct `traceSink.enqueue` here; that is exactly the double-write that
    // doubled every cost figure and split each agent into two topology nodes.
    const intervened = await detectIntervention(fullText);
    recordInvocation({
      id: stream.runId,
      agentId,
      agentName,
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      promptSnippet: snippet(userMessage),
      responseSnippet: snippet(fullText),
      guardrailIntervened: intervened,
      userId: principal?.sub ?? null,
      tenant: principal ? String(principal.tenant) : null,
    });

    // Persist turn + title generation (fire-and-forget).
    if (fullText && actorId) {
      void recordTurn({
        sessionId: canonicalSessionId,
        actorId,
        userMessage: rawUserMessage,
        assistantMessage: fullText,
        toolCalls: Array.from(turnToolCalls.values()),
        subject,
        runId: stream.runId,
      });
      maybeGenerateTitle(canonicalSessionId, rawUserMessage);
    }

    // Book the turn before the run finishes, so the answer can say what it was charged (P-15, AG-15):
    // a CUSTOM `charge` event with the booked figure, sent only when there was one.
    if (hold && invoked) {
      recorded = true;
      const charge = await (await import('../lib/agent-invoke-spend.js')).recordAgentInvoke({
        sourceId: hold.sourceId, actorId: hold.actorId, initiativeId: hold.initiativeId,
        feature: `chat:${agentId}`, usage,
      });
      if (charge?.costUsd != null && charge.costUsd > 0) stream.custom('charge', { usd: charge.costUsd, basis: charge.costBasis });
    }

    closeAgentRun(stream.runId, 'completed');
    stream.runFinished();
  } finally {
    // One ledger row per invoke that reached the runtime, priced from the
    // final event's usage when it carries one; a hold whose invoke never
    // started (an error before the call) is given back instead.
    if (hold && !recorded) {
      const spend = await import('../lib/agent-invoke-spend.js');
      if (invoked) {
        await spend.recordAgentInvoke({
          sourceId: hold.sourceId, actorId: hold.actorId, initiativeId: hold.initiativeId,
          feature: `chat:${agentId}`, usage,
        });
      } else {
        await spend.releaseAgentInvokeHold(hold.holdId);
      }
    }
  }
}, {
  deriveSessionId: (req: ExpressRequest) => deriveSessionId(req),
  deriveRunId,
}));

/**
 * Stream a local answer in the AG-UI shape the Answer tab already renders: a
 * STEP around the read, a `local_answer` tool call carrying the intent and the
 * rows the figures came from, a `search_context` tool call carrying the cited
 * records (the Answer's evidence list and Connections), then the prose. The
 * turn is recorded to Memory like an agent turn so the conversation resumes
 * with its evidence; no agent run or invocation is recorded, because no agent
 * ran.
 */
/** A local answer or an index answer (lib/search-index/answers.ts): the same stream shape. */
type StreamedAnswer = Omit<LocalAnswer, 'intent' | 'records'> & { intent: string; records: ReadonlyArray<{ type: string; id: string }> };
async function streamLocalAnswer(stream: AgentStream, local: StreamedAnswer, ctx: {
  question: string; scope: AnswerScope | null; stance: AnswerStance | null; sessionId: string; actorId: string | null; subject?: string | null;
}): Promise<void> {
  const step = `local data: ${local.intent}`;
  stream.stepStarted(step);
  const toolCalls: StoredToolCall[] = [];
  const call = (name: string, args: string, result: string) => {
    const id = randomUUID();
    stream.toolCallStart(id, name);
    stream.toolCallArgs(id, args);
    stream.toolCallEnd(id);
    stream.toolCallResult(randomUUID(), id, result);
    toolCalls.push({ id, name, args, result });
  };
  call('local_answer', JSON.stringify({ intent: local.intent, scope: ctx.scope, stance: ctx.stance }),
    JSON.stringify({ intent: local.intent, sources: local.sources, rows: local.rows, ...(local.action ? { action: local.action } : {}) }));
  if (local.records.length) call('search_context', JSON.stringify({ records: local.records.map(r => ({ type: r.type, id: r.id })) }),
    JSON.stringify({ records: local.records, edges: local.edges }));
  stream.stepFinished(step);
  const messageId = randomUUID();
  stream.textMessageStart(messageId, 'assistant');
  for (const part of local.text.split(/(?<=\n\n)/)) stream.textMessageContent(messageId, part);
  stream.textMessageEnd(messageId);
  if (ctx.actorId) void recordTurn({
    sessionId: ctx.sessionId,
    actorId: ctx.actorId,
    userMessage: ctx.question,
    assistantMessage: local.text,
    toolCalls,
    subject: ctx.subject ?? null,
    runId: stream.runId,
  });
  maybeGenerateTitle(ctx.sessionId, ctx.question);
  stream.runFinished();
}

// Every key the invoke body builder owns (identity, trace join, prompt, history,
// the nested `input`) plus the ones this route derives server-side. Caller
// input never carries any of them: a `tenant` or `auth` posted here used to
// reach the agents beside the signed block.
const RESERVED_INVOKE_KEYS: ReadonlySet<string> = new Set([...INVOKE_BODY_KEYS, 'presentationQuestion', 'presentationContext', 'scope', 'stance', 'subject']);
const MAX_STRUCTURED_INPUT_BYTES = 64 * 1024;
/**
 * The invoke body's optional `payload` as the runtime's structured input: a
 * plain object of at most 64 KiB with the route-owned keys removed; anything
 * else (a string, an array, too large) is ignored rather than rejected, so an
 * old client keeps working.
 */
export function agentStructuredInput(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>).filter(([k]) => !RESERVED_INVOKE_KEYS.has(k));
  if (entries.length === 0) return undefined;
  const out = Object.fromEntries(entries);
  try { if (JSON.stringify(out).length > MAX_STRUCTURED_INPUT_BYTES) return undefined; } catch { return undefined; }
  return out;
}
